/**
 * Clinical looks, all computed from the body itself:
 *  x-ray   every closed mesh adds its path length times its attenuation (cm^-1 at about 60 keV); film shows the logarithm
 *  angio   subtraction angiography: only the lumens, filled by a contrast bolus that leaves the heart, runs out the arteries and returns by the veins
 *  ct/mri  the section plane again, as tissue density (Hounsfield, soft-tissue window) or T1 signal at scanner resolution
 *  thermal skin temperature from core, blood flow and distance from the trunk, in a camera's false colours
 */
import * as THREE from 'three/webgpu';
import { Fn, attribute, cameraPosition, dot, exp, float, fract, int, ivec2, max, min, mix, normalize, positionGeometry, positionView, positionWorld, screenCoordinate, screenUV, select, sin, smoothstep, texture, uniform, uv, varying, vec2, vec3, vec4, abs, uniformArray } from '../tsl';
import { frontFacing, modelViewProjection, normalWorld } from 'three/tsl';
import { TISSUES, type Ctx, type TissueId } from '../../core/contracts';
import { G } from '../shared';
import { StructureTable, TI, n3, tableAt } from './lib';
import type { Sections } from './section';

const u = (v: any) => uniform(v) as any, SOFT = 0.205;
/** linear attenuation, cm^-1 at 60 keV. Fat, muscle, cortical bone, blood and brain: NIST tables of mass attenuation (ICRU-44) times density; lung at 0.26 g/cm3. The rest is estimated between them. */
const MU: Partial<Record<TissueId, number>> = { fat: 0.187, muscle: 0.215, bone_cortical: 0.60, bone_cancellous: 0.30, marrow: 0.20, tooth: 0.85, lung: 0.055, cartilage: 0.235, ligament: 0.22, tendon: 0.22, artery: 0.216, vein: 0.216, capillary: 0.216, liver: 0.2115, brain_grey: 0.213, brain_white: 0.211, myocardium: 0.216, airway: 0.22, fascia: 0.215 };
/** what fills the hollow of a shell, relative to soft tissue */
const LUMEN: Partial<Record<TissueId, number>> = { airway: -SOFT, large_bowel: -0.13, small_bowel: -0.02 };
/** Hounsfield units after contrast, typical textbook magnitudes, not measured from this body */
const HU: Partial<Record<TissueId, number>> = { skin: 40, fat: -100, fascia: 40, muscle: 56, tendon: 95, ligament: 85, cartilage: 115, bone_cortical: 1250, bone_cancellous: 260, marrow: -30, tooth: 2000, artery: 170, vein: 130, capillary: 165, lymph: 35, nerve: 30, brain_grey: 38, brain_white: 29, meninges: 60, csf: 8, myocardium: 95, valve: 70, lung: -790, airway: 20, liver: 92, gallbladder: 12, pancreas: 78, spleen: 104, kidney_cortex: 150, kidney_medulla: 105, stomach: 40, small_bowel: 62, large_bowel: 45, oesophagus: 45, mucosa: 45, bladder: 25, gland: 55, thyroid: 130, adrenal: 55, gonad: 35, prostate: 45 };
/** relative T1-weighted signal, set by eye against typical scans: fat bright, water dark, white matter over grey */
const T1: Partial<Record<TissueId, number>> = { skin: 0.5, fat: 0.93, fascia: 0.16, muscle: 0.33, tendon: 0.07, ligament: 0.09, cartilage: 0.40, bone_cortical: 0.05, bone_cancellous: 0.60, marrow: 0.80, tooth: 0.02, artery: 0.07, vein: 0.12, capillary: 0.09, lymph: 0.36, nerve: 0.42, brain_grey: 0.45, brain_white: 0.66, meninges: 0.22, csf: 0.13, myocardium: 0.36, valve: 0.2, lung: 0.055, airway: 0.18, liver: 0.47, gallbladder: 0.25, pancreas: 0.52, spleen: 0.31, kidney_cortex: 0.45, kidney_medulla: 0.33, stomach: 0.36, small_bowel: 0.38, large_bowel: 0.34, oesophagus: 0.35, mucosa: 0.38, bladder: 0.3, gland: 0.4, thyroid: 0.44, adrenal: 0.4, gonad: 0.36, prostate: 0.35, sclera: 0.15, vitreous: 0.14, lens: 0.3 };
/** per tissue: [attenuation of the wall, of the lumen, CT value, T1 signal] */
function lookTexture() { const d = new Float32Array(TISSUES.length * 4); TISSUES.forEach((t, i) => d.set([(MU[t] ?? SOFT + 0.008) - SOFT, LUMEN[t] ?? 0, HU[t] ?? 45, T1[t] ?? 0.38], i * 4)); const x = new THREE.DataTexture(d, TISSUES.length, 1, THREE.RGBAFormat, THREE.FloatType); x.needsUpdate = true; return x; }
const rt = (w: number, h: number, type: THREE.TextureDataType, f: THREE.MagnificationTextureFilter = THREE.LinearFilter) => { const r = new THREE.RenderTarget(w, h, { type, depthBuffer: false, minFilter: f as any, magFilter: f }); r.texture.generateMipmaps = false; return r; };
const HOLLOW = new Set<string>(['artery', 'vein', 'airway', 'large_bowel', 'small_bowel', 'oesophagus']);

export class Looks {
  look = 'none'; amount = 0; private x: any; private tex = texture(lookTexture() as any); private phase = u(0); private kv = u(0.5); private mode = u(0); private mid = u(2);
  constructor(private ctx: Ctx, private table: StructureTable, private sections: () => Sections | null) {
    ctx.onCmd('preset', (p) => { if (p.name.startsWith('look:')) this.set(p.name.slice(5)); }); ctx.onCmd('xray', (c) => { this.amount = c.amount; }); ctx.onCmd('reset', () => { this.set('none'); this.amount = 0; });
    void ctx.need('render').then((r: any) => {
      const view = (on: () => boolean, render: (r: THREE.WebGPURenderer, t: THREE.RenderTarget) => void) => ({ scene: ctx.scene, camera: ctx.camera, mode: 'replace', raw: true, enabled: () => !!table.tex && on(), render });
      const safe = (f: (r: THREE.WebGPURenderer, t: THREE.RenderTarget) => void) => (rr: THREE.WebGPURenderer, t: THREE.RenderTarget) => { try { f(rr, t); } catch (e: any) { console.error('[tissue] look failed', e); ctx.emit('error', { module: 'tissue', message: `look ${this.look}: ${e?.message ?? e}` }); this.look = 'none'; this.amount = 0; } };
      r.addPass('tissue/rays', view(() => this.look === 'xray' || this.look === 'angio' || this.amount > 0.02, safe((rr, t) => this.rays(rr, t))));
      r.addPass('tissue/scan', view(() => (this.look === 'ct' || this.look === 'mri') && !!this.sections()?.active, safe((rr, t) => this.scan(rr, t))));
      r.addPass('tissue/thermal', view(() => this.look === 'thermal', safe((rr, t) => this.thermal(rr, t))));
    });
  }
  set(l: string) {
    this.look = l; const s = this.sections(); if (s) s.imaging = l === 'ct' || l === 'mri';
    if ((l === 'ct' || l === 'mri') && s && !s.active) this.ctx.cmd(l === 'mri' ? { type: 'section', plane: 'sagittal', offset: 0.002 } : { type: 'section', plane: 'axial', offset: 1.1 });       // a scan is a slice: choose one if there is none
  }
  private clean(r: THREE.WebGPURenderer, f: () => void) { const cc = r.getClearColor(new THREE.Color() as any).clone(), ca = r.getClearAlpha(), ac = r.autoClear, m = r.getMRT(), sh = r.shadowMap.enabled; r.setClearColor(0, 0); r.autoClear = true; r.setMRT(null); r.shadowMap.enabled = false; try { f(); } finally { r.setClearColor(cc, ca); r.autoClear = ac; r.setMRT(m); r.shadowMap.enabled = sh; } }

  /* ------------------------------------------------------------ x-ray and angiography */
  private raySet() {
    const scene = new THREE.Scene(), A = this.ctx.services.anatomy, env = this.make(true, A?.byKey('skin')?.id ?? 0), body = this.make(false, 0), have = new Set<unknown>(), all: { m: THREE.SkinnedMesh; xray: boolean; angio: boolean }[] = [];
    const add = (src: THREE.BufferGeometry, sk: THREE.Skeleton, m: THREE.Material, inner: THREE.BufferAttribute, xray: boolean, angio: boolean) => {
      const g = new THREE.BufferGeometry(); for (const k of ['position', 'skinIndex', 'skinWeight', '_structureid']) { const a = src.getAttribute(k); if (a) g.setAttribute(k, a); } g.setIndex(src.index); g.setAttribute('inner', inner);
      const t = new THREE.SkinnedMesh(g, m); t.bind(sk, new THREE.Matrix4()); t.frustumCulled = false; scene.add(t); all.push({ m: t, xray, angio });
    };
    const sync = () => {
      let sk: THREE.Skeleton | null = null; this.ctx.scene.traverse((o: any) => { if (o.isSkinnedMesh && o.userData.envelope) { sk = o.skeleton; if (!have.has('skin')) { have.add('skin'); add(o.geometry, o.skeleton, env, this.pockets(o.geometry), true, true); } } });
      // the published chunks hold every structure, shown or hidden: an x-ray does not care what the layers panel says
      if (sk && A) for (const { chunk, geometry } of A.chunks) { const t = chunk.tissueClass, x = Math.abs((MU[t] ?? SOFT) - SOFT) > 0.005 || !!LUMEN[t], v = t === 'artery' || t === 'vein' || t === 'capillary'; if (have.has(chunk.file) || !(x || v) || /^(skin|hair|nail)$/.test(t)) continue; have.add(chunk.file); add(geometry, sk, body, HOLLOW.has(t) ? this.innerFaces(geometry) : new THREE.BufferAttribute(new Uint8Array(geometry.attributes.position.count * 4), 4, true), x, v); }
      const an = this.look === 'angio'; for (const q of all) q.m.visible = an ? q.angio : q.xray;
    };
    return { scene, sync };
  }
  /** The outer skin runs on into mouth, nose and eye sockets. Their linings are left out of the sum, or the head would be hollow there: flood the air from outside on a 5 mm grid; skin that faces unreached space is lining. */
  private pockets(g: THREE.BufferGeometry) {
    const P = g.attributes.position.array as Float32Array, N = g.attributes.normal.array as Float32Array, I = g.index!, n = P.length / 3, h = 0.0045, lo = [-0.12, 1.42, -0.13], D = [54, 78, 60], G0 = new Uint8Array(D[0] * D[1] * D[2]), at = (x: number, y: number, z: number) => { const a = Math.floor((x - lo[0]) / h), b = Math.floor((y - lo[1]) / h), c = Math.floor((z - lo[2]) / h); return a < 0 || b < 0 || c < 0 || a >= D[0] || b >= D[1] || c >= D[2] ? -1 : a + D[0] * (b + D[1] * c); };
    for (let t = 0; t < I.count; t += 3) { const [a, b, c] = [I.getX(t), I.getX(t + 1), I.getX(t + 2)]; if (P[3 * a + 1] < 1.41) continue; for (let i = 0; i <= 3; i++) for (let j = 0; j <= 3 - i; j++) { const u = i / 3, v = j / 3, w = 1 - u - v, k = at(P[3 * a] * u + P[3 * b] * v + P[3 * c] * w, P[3 * a + 1] * u + P[3 * b + 1] * v + P[3 * c + 1] * w, P[3 * a + 2] * u + P[3 * b + 2] * v + P[3 * c + 2] * w); if (k >= 0) G0[k] = 1; } }
    const q: number[] = []; for (let x = 0; x < D[0]; x++) for (let y = 0; y < D[1]; y++) for (const z of [0, D[2] - 1]) { const k = x + D[0] * (y + D[1] * z); if (!G0[k] && y > 12) { G0[k] = 2; q.push(k); } }
    while (q.length) { const k = q.pop()!, x = k % D[0], y = Math.floor(k / D[0]) % D[1], z = Math.floor(k / D[0] / D[1]); for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const X = x + a, Y = y + b, Z = z + c; if (X < 0 || Y < 6 || Z < 0 || X >= D[0] || Y >= D[1] || Z >= D[2]) continue; const m = X + D[0] * (Y + D[1] * Z); if (!G0[m]) { G0[m] = 2; q.push(m); } } }
    const out = new Uint8Array(n * 4); for (let i = 0; i < n; i++) { const y = P[3 * i + 1]; if (y < 1.47 || P[3 * i + 2] < -0.04 || Math.abs(P[3 * i]) > 0.06) continue; let free = false; for (const s of [0.006, 0.010, 0.014]) { const k = at(P[3 * i] + N[3 * i] * s, y + N[3 * i + 1] * s, P[3 * i + 2] + N[3 * i + 2] * s); if (k < 0 || G0[k] === 2) free = true; } if (!free) out[4 * i] = 255; }
    return new THREE.BufferAttribute(out, 4, true);
  }
  /** On a tube with a real wall the inner surface is concave. That tells lumen from outside without any extra data. */
  private innerFaces(g: THREE.BufferGeometry) {
    const P = g.attributes.position, N = g.attributes.normal, I = g.index!, n = P.count, s = new Float32Array(n), out = new Uint8Array(n * 4);
    const id = (i: number) => i; const p = (a: any, i: number, k: number) => a.getComponent(i, k), par = new Int32Array(n).map((_, i) => i), find = (i: number): number => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { pos[3 * i + k] = p(P, i, k); nor[3 * i + k] = p(N, i, k); }
    for (let i = 0; i < I.count; i += 3) for (let k = 0; k < 3; k++) { const a = I.getX(i + k), b = I.getX(i + (k + 1) % 3); let c = 0, l = 0, w = 0; for (let q = 0; q < 3; q++) { const d = pos[3 * b + q] - pos[3 * a + q]; c += (nor[3 * b + q] - nor[3 * a + q]) * d; l += d * d; w += nor[3 * a + q] * nor[3 * b + q]; } if (w > 0.2) { c /= Math.sqrt(l) + 1e-6; s[a] += c; s[b] += c; par[find(a)] = find(b); } }
    const sum = new Float32Array(n); for (let i = 0; i < n; i++) sum[find(id(i))] += s[i];                     // smooth patches vote together; the sharp rim keeps inside and outside apart
    for (let i = 0; i < n; i++) { const patch = sum[find(i)], v = Math.abs(patch) > 6 ? patch : s[i]; out[i * 4] = v < 0 ? 255 : 0; } return new THREE.BufferAttribute(out, 4, true);
  }
  private make(env: boolean, skinId: number) {
    const m = new THREE.NodeMaterial(); m.side = THREE.DoubleSide; m.depthTest = m.depthWrite = false; m.blending = THREE.CustomBlending; m.blendSrc = THREE.OneFactor as any; m.blendDst = THREE.OneFactor; m.blendEquation = THREE.AddEquation; (m as any).forceSinglePass = true; m.name = 'tissue rays';
    const id = env ? int(skinId) : int(float(attribute('_structureid', 'float')).add(0.5)), t2 = tableAt(id, 2), t3 = tableAt(id, 3), v = this.tex.load(ivec2(int(t3.x.add(0.5)), 0)), shell = select(dot(t2.xyz, t2.xyz).greaterThan(2), float(1), float(0));
    const isA = t3.x.equal(TI.artery).or(t3.x.equal(TI.capillary)), isV = t3.x.equal(TI.vein), mid = tableAt(id, 0).xyz.add(tableAt(id, 1).xyz).mul(0.5);
    (m as any).vertexNode = env ? modelViewProjection : select(t3.w.greaterThan(2.5).and(t3.w.lessThan(4.5)).and(t3.x.equal(TI.fascia)), vec4(0, 0, -2, 1), modelViewProjection);
    const D = varying(env ? vec4(0, 0, 0, 0) : vec4(v.x, v.y, shell, select(isA, float(1), select(isV, float(2), float(0)))), 'vMu') as any, inner = varying((attribute('inner', 'vec4') as any).x, 'vInner') as any, p = varying(positionGeometry, 'vRayP') as any; void mid;
    const s = select(frontFacing, float(-1), float(1)).mul(positionView.length().sub(this.mid)).mul(100).toVar(), isIn = inner.greaterThan(0.5).and(D.z.greaterThan(0.5));       // centimetres, + leaving, - entering
    const mu = env ? float(SOFT) : select(isIn, D.x.sub(D.y), D.x);
    // contrast bolus: front runs out from the aortic root, then comes back through the veins
    const dist = p.sub(vec3(0.005, 1.33, 0.02)).length(), ph = this.phase, wave = (a: any, b: any) => smoothstep(0, 0.5, ph.sub(a)).mul(smoothstep(0, 1.4, ph.sub(b)).oneMinus());
    const cA = wave(dist.mul(1.9).add(0.2), dist.mul(0.9).add(5.0)), cV = wave(float(5.2).add(max(float(0), float(1.1).sub(dist)).mul(1.3)), float(9.4)), iod = select(D.w.greaterThan(1.5), cV.mul(0.55), select(D.w.greaterThan(0.5), cA, float(0)));
    const lum = env ? float(0) : select(D.z.greaterThan(0.5), select(isIn, float(-1), float(0)), float(1));
    const on = env ? select(inner.greaterThan(0.5), float(0), float(1)) : float(1);
    (m as any).fragmentNode = vec4(s.mul(mu).mul(on), s.mul(lum).mul(iod), env ? s.mul(on) : float(0), 1); return m;
  }
  private rays(r: THREE.WebGPURenderer, target: THREE.RenderTarget) {
    const w = Math.round(target.width * 0.7), h = Math.round(target.height * 0.7); this.x ??= {}; const X = this.x;
    if (!X.set) { X.set = this.raySet(); X.qm = new THREE.QuadMesh(undefined as any); }
    if (X.w !== w || X.h !== h) { X.acc?.dispose(); X.low?.forEach((q: any) => q.dispose()); X.acc = rt(w, h, THREE.HalfFloatType); X.low = [4, 16, 32].map((k) => rt(Math.max(4, Math.ceil(w / k)), Math.max(4, Math.ceil(h / k)), THREE.HalfFloatType)); X.w = w; X.h = h; X.M = null; }
    if (!X.M) {
      const q = (n: any, name: string) => { const m = new THREE.NodeMaterial(); m.fragmentNode = n; m.depthTest = m.depthWrite = false; m.name = name; return m; }, A = texture(X.acc.texture), L = X.low.map((l: any) => texture(l.texture)), S = vec2(w, h);
      const first = q(Fn(() => { const s = vec4(0).toVar(), c = uv().mul(S); for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) s.addAssign(A.load(ivec2(c.add(vec2(x - 1.5, y - 1.5)).clamp(vec2(0), S.sub(1)))).max(0)); return s.div(16); })(), 'rays down');
      const down = (src: any, tw: number, th: number, k: number) => q(Fn(() => { const s = vec4(0).toVar(); let n = 0; for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) { const g = Math.exp(-(x * x + y * y) / 4); n += g; s.addAssign(src.sample(uv().add(vec2(x * k / tw, y * k / th))).mul(g)); } return s.div(n); })(), 'rays blur');
      const film = q(Fn(() => {
        const a = A.sample(uv()).toVar(), at = (x: number, y: number) => A.sample(uv().add(vec2(x / w, y / h))).y, v5 = [a.y, at(1.6, 0), at(-1.6, 0), at(0, 1.6), at(0, -1.6)];
        // median of five: the open rims of vessel branches leave single wrong pixels
        const lo = (p: any, q: any) => min(p, q), hi = (p: any, q: any) => max(p, q), f1 = hi(lo(v5[0], v5[1]), lo(v5[2], v5[3])), f2 = lo(hi(v5[0], v5[1]), hi(v5[2], v5[3])), dye = hi(lo(v5[4], f1), lo(hi(v5[4], f1), f2)).max(0).toVar();
        const fine = a.x.max(0), wide = mix(L[1].sample(uv()).x, L[2].sample(uv()).x, 0.6), thick = a.z.max(0);
        const g = fract(sin(dot(screenCoordinate.xy.add(G.frame.mod(61)), vec2(12.9898, 78.233))).mul(43758.5453)).add(fract(sin(dot(screenCoordinate.xy.add(G.frame.mod(47)), vec2(39.346, 11.135))).mul(24634.6345))).sub(1);
        // digital radiograph: soft tissue compressed (more so with a harder beam), detail kept
        const bone = fine.sub(thick.mul(SOFT * 0.92)), soft = fine.mul(1), v0 = mix(soft, bone.max(0).mul(2.6), this.kv.mul(0.85)), base = mix(wide, wide.sub(L[2].sample(uv()).z.mul(SOFT * 0.92)).max(0).mul(2.6), this.kv.mul(0.85));
        const y = base.mul(0.095).add(v0.sub(base).mul(0.215)).add(v0.mul(0.045)).sub(0.03), noise = g.mul(0.016).mul(exp(fine.mul(0.10)).min(2.2)), lift = smoothstep(0.02, 0.9, thick).mul(0.035);
        const xr = smoothstep(-0.06, 1.10, y.add(noise).add(lift)).pow(1.05).mul(vec3(0.965, 0.99, 1.0));
        const ghost = v0.sub(base).mul(0.05), dsa = float(0.80).sub(exp(dye.mul(-1.7)).oneMinus().mul(0.74)).sub(ghost.clamp(-0.05, 0.07).mul(thick.greaterThan(0.1).select(1, 0))).add(g.mul(0.010));
        const val = select(this.mode.greaterThan(0.5), vec3(dsa), vec3(xr)).clamp(0, 1); return vec4(val.pow(vec3(2.2)), 1);
      })(), 'rays film');
      X.M = [first, down(L[0], X.low[0].width, X.low[0].height, 2), down(L[1], X.low[1].width, X.low[1].height, 1), film];
    }
    X.set.sync(); this.mid.value = this.ctx.camera.position.distanceTo(new THREE.Vector3(0, Math.max(0.1, Math.min(1.7, this.ctx.camera.position.y)), 0)); this.mode.value = this.look === 'angio' ? 1 : 0; this.kv.value = this.amount > 0.02 ? Math.min(1, this.amount) : 0.3; this.phase.value = (performance.now() / 1000) % 11;
    this.clean(r, () => { r.setRenderTarget(X.acc); r.render(X.set.scene, this.ctx.camera); [X.low[0], X.low[1], X.low[2], target].forEach((t, i) => { r.setRenderTarget(t); X.qm.material = X.M[i]; X.qm.render(r); }); });
  }

  /* ------------------------------------------------------------ CT and MRI of the section plane */
  private s: any;
  private scan(r: THREE.WebGPURenderer, target: THREE.RenderTarget) {
    const S = this.sections()!; if (!S.ready) return;
    if (!this.s) {
      const U = S.C as any, TX = (S as any).TX, m = new THREE.NodeMaterial(); m.side = THREE.DoubleSide; m.name = 'tissue scan'; const P = positionWorld, uvp = vec2(dot(P, U.ua), dot(P, U.va)), t01 = uvp.sub(U.win.xy).div(U.win.zw), tx = vec2(t01.x, t01.y.oneMinus()).mul(U.size), mpp = U.win.z.div(U.size), vox = max(float(0.00085), mpp).div(mpp);
      (m as any).fragmentNode = Fn(() => {
        const cell = tx.div(vox), at0 = tx, acc = vec2(0).toVar(), w = float(0).toVar();
        for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {      // point spread of the scanner
          const q = at0.add(vec2(x, y).mul(vox.mul(0.62))), i = TX.fin.load(ivec2(q.clamp(vec2(0), vec2(U.size.sub(1))))), id = int(i.x.add(0.5)), v = this.tex.load(ivec2(int(tableAt(id, 3).x.add(0.5)), 0)), code = (n: number) => i.w.greaterThan(n - 0.5).and(i.w.lessThan(n + 0.5));
          const fill = i.w.greaterThan(1.5).and(i.w.lessThan(2.5)), g = Math.exp(-(x * x + y * y) * 0.7), blood = code(3).or(code(4));
          const ct = select(i.x.lessThan(0.5).or(code(7)).or(tableAt(id, 3).w.equal(11)), float(-1000), select(fill, float(-100), select(blood, float(165), select(code(5), float(8), select(code(6), float(-60), select(code(8), float(6), select(tableAt(id, 3).w.equal(9), float(190), v.z))))))), t1 = select(i.x.lessThan(0.5).or(code(7)).or(tableAt(id, 3).w.equal(11)), float(0), select(fill, float(0.93), select(blood, float(0.08), select(code(5), float(0.13), select(code(6), float(0.24), select(code(8), float(0.22), v.w))))));
          acc.addAssign(vec2(ct.clamp(-1000, 1400), t1).mul(g)); w.addAssign(g);
        }
        const v = acc.div(w), nz = fract(sin(dot(cell.floor().add(U.d.mul(977)), vec2(12.9898, 78.233))).mul(43758.5453)).add(fract(sin(dot(cell.floor().add(U.d.mul(531)), vec2(26.651, 61.17))).mul(15731.743))).sub(1);
        const tex = n3(P, 14).r.sub(0.5).mul(0.7).add(n3(P, 45).r.sub(0.5).mul(0.6)), coil = exp(uvp.sub(U.win.xy.add(U.win.zw.mul(0.5))).length().pow(2).mul(-0.55));
        const ctv = v.x.add(tex.mul(26)).add(nz.mul(13)).sub(-135).div(350).clamp(0, 1), mr = vec2(v.y.mul(tex.mul(0.30).add(1)).mul(coil.mul(0.3).add(0.76)).add(nz.mul(0.016)), nz.mul(0.022)).length();
        return vec4(vec3(select(this.mode.greaterThan(2.5), mr, ctv)).clamp(0, 1).pow(vec3(2.2)), 1);
      })();
      const scene = new THREE.Scene(), q = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m); q.matrixAutoUpdate = false; q.frustumCulled = false; scene.add(q); this.s = { scene, q };
    }
    this.mode.value = this.look === 'mri' ? 3 : 2; this.s.q.matrix.copy(S.quad.matrix); this.s.q.matrixWorldNeedsUpdate = true;
    this.clean(r, () => { r.setRenderTarget(target); r.render(this.s.scene, this.ctx.camera); });
  }

  /* ------------------------------------------------------------ thermal camera */
  private th: any;
  private thermal(r: THREE.WebGPURenderer, target: THREE.RenderTarget) {
    if (!this.th) { const scene = new THREE.Scene(); this.th = { scene, have: new Set(), rt: null, mats: [this.warm(0), this.warm(1)] }; }
    this.ctx.scene.traverse((o: any) => { if (!o.isSkinnedMesh || this.th.have.has(o)) return; const skin = !!o.userData.envelope, cloth = /shorts/.test(o.name); if (!skin && !cloth) return; this.th.have.add(o); const t = new THREE.SkinnedMesh(o.geometry, this.th.mats[cloth ? 1 : 0]); t.bind(o.skeleton, new THREE.Matrix4()); t.frustumCulled = false; t.onBeforeRender = () => { t.geometry = o.geometry; }; this.th.scene.add(t); });
    const w = target.width, h = target.height; if (!this.th.rt || this.th.rt.width !== w || this.th.rt.height !== h) { this.th.rt?.dispose(); this.th.rt = new THREE.RenderTarget(w, h, { depthBuffer: true, type: THREE.HalfFloatType }); this.th.src = texture(this.th.rt.texture); const m = new THREE.NodeMaterial(); m.depthTest = m.depthWrite = false; m.name = 'thermal';
      m.fragmentNode = Fn(() => { const s = float(0).toVar(), px = vec2(1 / w, 1 / h).mul(h / 480); let n = 0; for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) { const g = Math.exp(-(x * x + y * y) * 0.5); n += g; const c = this.th.src.sample(uv().add(px.mul(vec2(x, y)))); s.addAssign(select(c.y.greaterThan(0.5), c.x, float(22.4).add(uv().y.mul(0.9))).mul(g)); }
        const nz = fract(sin(dot(screenCoordinate.xy.div(h / 480).floor().add(G.frame.mod(59)), vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5).mul(0.12); return vec4(iron(s.div(n).add(nz).sub(22).div(14.5).clamp(0, 1)).pow(vec3(2.2)), 1); })(); this.th.qm = new THREE.QuadMesh(m); }
    this.clean(r, () => { r.setRenderTarget(this.th.rt); r.render(this.th.scene, this.ctx.camera); r.setRenderTarget(target); this.th.qm.render(r); });
  }
  /** degrees Celsius at the surface */
  private warm(cloth: number) {
    const m = new THREE.NodeMaterial(); m.side = THREE.DoubleSide; m.name = 'tissue thermal'; const p = varying(positionGeometry, 'vTh') as any, x = abs(p.x), y = p.y, z = p.z, flow = G.skinFlow.clamp(0, 1), g = (cx: number, cy: number, cz: number, s: number) => exp(vec3(x.sub(cx), y.sub(cy), z.sub(cz)).length().div(s).pow(2).negate());
    const arm = smoothstep(0.155, 0.215, x).mul(smoothstep(1.46, 1.40, y)), down = smoothstep(1.42, 0.74, y), leg = smoothstep(0.84, 0.05, y).mul(arm.oneMinus());
    let T: any = float(33.9).sub(arm.mul(down.mul(mix(float(4.6), float(1.6), flow)).add(0.5))).sub(leg.mul(mix(float(4.4), float(1.8), flow))).sub(smoothstep(0.80, 0.70, y).mul(arm).mul(1.2));
    T = T.add(g(0.02, 1.43, 0.03, 0.05).mul(0.8)).add(g(0.15, 1.33, 0.0, 0.05).mul(0.9)).add(g(0.05, 0.87, 0.05, 0.06).mul(0.7)).add(smoothstep(0.03, 0.0, x).mul(smoothstep(-0.04, -0.09, z)).mul(smoothstep(0.95, 1.1, y)).mul(smoothstep(1.5, 1.4, y)).mul(0.6));
    T = T.add(smoothstep(1.47, 1.52, y).mul(0.5)).add(g(0.012, 1.59, 0.085, 0.012).mul(1.2)).sub(g(0.0, 1.565, 0.115, 0.018).mul(2.0)).sub(g(0.078, 1.575, -0.01, 0.025).mul(1.3)).sub(smoothstep(1.635, 1.665, y.add(smoothstep(0.05, -0.05, z).mul(0.07))).mul(2.9));
    const vein = n3(p.add(n3(p, 6).xyz.mul(0.03)), 3.3).r, net = smoothstep(0.045, 0.0, abs(vein.sub(0.5))); T = T.add(n3(p, 2.2).r.sub(0.5).mul(1.1)).add(net.mul(0.55)).add(G.skinTemp.sub(33.5).mul(0.9)).sub(G.sweat.mul(0.8)).sub(cloth ? 1.9 : 0);
    const cosv = abs(dot(normalize(normalWorld), normalize(cameraPosition.sub(positionWorld)))); T = mix(T, float(24), cosv.oneMinus().pow(4).mul(0.35)); (m as any).fragmentNode = vec4(T, 1, 0, 1); return m;
  }
}
/** The classic iron scale, input 0..1, output display values */
const iron = (t: any) => { const s: [number, [number, number, number]][] = [[0, [0.01, 0.0, 0.06]], [0.15, [0.11, 0.0, 0.36]], [0.33, [0.45, 0.0, 0.60]], [0.5, [0.78, 0.13, 0.46]], [0.65, [0.94, 0.38, 0.13]], [0.8, [1.0, 0.65, 0.0]], [0.92, [1.0, 0.88, 0.35]], [1, [1, 1, 0.94]]]; let c: any = vec3(...s[0][1]); for (let i = 1; i < s.length; i++) c = mix(c, vec3(...s[i][1]), smoothstep(s[i - 1][0], s[i][0], t)); return c; };
void min; void screenUV; void uniformArray;
