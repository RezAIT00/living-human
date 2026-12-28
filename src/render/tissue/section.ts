/**
 * Section planes with gap-free caps.
 *  1. Every closed mesh is drawn once, straight along the plane normal, into a plane-space map: +1 for back faces, -1 for front faces, weighted
 *     by rank and rank squared. What is left in a texel is exactly the set of structures that contain that point of the plane.
 *  2. The innermost one wins. Whatever lies inside the skin and is claimed by nobody is fat.
 *  3. Jump flooding gives each texel its distance to its own edge and to the outside: bone shells, vessel walls, grey matter, dermis.
 *  4. One quad on the plane shades it with the photographs of real tissue.
 */
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, attribute, cameraViewMatrix, cross, dFdx, dFdy, dot, float, floor, fract, int, ivec2, max, min, mix, normalize, positionWorld, select, sin, smoothstep, sqrt, texture, uniform, uv, vec2, vec3, vec4, abs, clamp } from '../tsl';
import { Break, array, frontFacing, fwidth, mat4, modelViewProjection, outputStruct, round, transformDirection } from 'three/tsl';
import type { Ctx } from '../../core/contracts';
import { BodyMaterial, G, pixelNoise, structureNodes } from '../shared';
import { LI, T, TI, TILE, StructureTable, W, blooded, flatten, pick, idOfRank, lum, n3, rugae, smooth2, tableAt, visible, STOMACH } from './lib';
import { BONES, BONE_ROW, capTexture } from './capspec';
import { overlayColor } from './overlay';
import { PhotoPlane } from './photo';
import { standIn, type Warm } from './warm';
import { foodIn, stomachContents, updateFood } from './food';
import { LITE } from './surfaces';

const u = (v: any) => uniform(v) as any;
/** The identity maps hold structure numbers up to 4096 in half floats, which are exact only to 2048 either way of zero: they are stored less 2048. */
const SHIFT = 2048, shifted = (t: any) => ({ load: (p: any) => t.load(p).add(vec4(SHIFT, 0, 0, 0)), get value() { return t.value; }, set value(v: any) { t.value = v; } });
const mkRT = (n: number, o: any) => { const r = new THREE.RenderTarget(n, n, { depthBuffer: false, format: THREE.RGBAFormat, type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, ...o }); return r; };
const B4 = [32, 1024, 32768];

const OPEN = new Set(['airway', 'mucosa', 'stomach', 'large_bowel', 'bladder', 'gallbladder']), OPEN_HEAD = new Set([...OPEN, 'bone_cortical', 'tooth', 'cartilage']);
interface Out { id: THREE.RenderTarget; dist: THREE.RenderTarget }
interface Maps { N: number; parity: THREE.RenderTarget; a: THREE.RenderTarget; jfa: [THREE.RenderTarget, THREE.RenderTarget]; out: [Out, Out] }
export class Sections {
  active = false; dirty = true; photo = false; imaging = false; get ready() { return !!this.front && this.quad.visible; }
  n = new THREE.Vector3(0, 1, 0); d = 1.3; private uAxis = new THREE.Vector3(); private vAxis = new THREE.Vector3();
  quad: THREE.Mesh;
  U = { n: u(new THREE.Vector3(0, 1, 0)), d: u(0), ua: u(new THREE.Vector3(1, 0, 0)), va: u(new THREE.Vector3(0, 0, 1)), win: u(new THREE.Vector4(-0.5, -0.5, 1, 1)), size: u(2048), mid: u(1600), count: u(1), posed: u(0), step: u(1), skinId: u(0), roots: u(new THREE.Vector2()), small: u(0), full: u(0), gut: u(0), nose: u(0), level: STOMACH.level, vp: u(new THREE.Matrix4()), vq: u(new THREE.Matrix4()), eaten: STOMACH.eaten, armL: u(new THREE.Vector4(9, 9, 0, 0)), armR: u(new THREE.Vector4(9, 9, 0, 0)), envOn: u(1), skinOff: u(0), photo: u(0) };
  /** What the finished map on screen was made with. The passes work with U; when a map is complete its numbers move here. */
  C = { ...this.U, n: u(new THREE.Vector3(0, 1, 0)), d: u(0), ua: u(new THREE.Vector3(1, 0, 0)), va: u(new THREE.Vector3(0, 0, 1)), win: u(new THREE.Vector4(-0.5, -0.5, 1, 1)), size: u(2048) };
  /** Two sets of targets: a quick one while the plane or the camera moves (all passes in one frame), a fine one built over several frames when only breath and pulse move. */
  private sets: Partial<Record<'fast' | 'fine', Maps>> = {}; private front: Out | null = null; private job: Generator<number> | null = null; private lastT = 0; budget = 5; private mats = false;
  static FAST = 1024; static FINE = 2048;
  private scene = new THREE.Scene(); private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 4); private qm = new THREE.QuadMesh(undefined as any);
  private whole: THREE.BufferGeometry | null = null; private TX: any = {}; private M: Record<string, THREE.NodeMaterial> = {}; private capTex = texture(capTexture() as any); private twins: { src: THREE.SkinnedMesh; twin: THREE.SkinnedMesh; env: boolean }[] = [];
  private lastBones?: Float32Array;
  /** A theatre lamp that comes on over the cut face. It exists from the start, dark, because adding a light later would recompile every material. */
  lamp = new THREE.DirectionalLight(0xfff4e6, 0);
  picture: PhotoPlane;
  constructor(private ctx: Ctx, private table: StructureTable) {
    this.picture = new PhotoPlane(ctx);
    this.lamp.name = 'tissue/lamp'; ctx.scene.add(this.lamp, this.lamp.target);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), undefined as any); this.quad.name = 'tissue/cap'; this.quad.visible = false; this.quad.frustumCulled = false; this.quad.castShadow = false; this.quad.receiveShadow = true;      // the skin round the cut casts the shadow; the face itself would need its long mask shader once more for that
  }

  /** the shader of the cut face, built before the first section is asked for */
  async warm(w: Warm) { while (!this.table.tex) await new Promise((f) => setTimeout(f, 200)); void this.rehearse(w); if (!this.mats) { this.mats = true; this.build(); this.ctx.scene.add(this.quad); } this.lastT = performance.now(); const f = this.sets.fast, rr = this.ctx.renderer as any; if (f && rr.initRenderTarget) for (const t of [f.parity, f.a, ...f.jfa, ...f.out.flatMap((o) => [o.id, o.dist])]) rr.initRenderTarget(t); const q = this.quad;
    // the passes that make the map, so the first cut does not stop the picture either
    if (f) { this.sync(); const qm = this.qm as any; for (const [k, m] of Object.entries(this.M)) if (k !== 'par' && k !== 'env') { qm.material = m; let own: any; qm.render({ render: () => { own = m.vertexNode; } }); m.vertexNode = own;      // three swaps this in for every full-screen draw; keeping it makes both shaders the same
      void w.add({ name: m.name, target: k === 'dist' ? f.out[0].dist : /^(seed|flood)/.test(k) ? f.jfa[0] : f.a, make: () => new THREE.QuadMesh(m), camera: qm.camera }, LITE.on ? 0 : 1e9); }
      const seen = new Set<string>(); for (const t of this.twins) { const key = (t.env ? 'e' : 'p') + Object.keys(t.src.geometry.attributes).sort().join(); if (seen.has(key)) continue; seen.add(key); void w.add({ name: 'tissue cap parity', target: f.parity, camera: this.cam, scene: this.scene, make: () => { const s = new THREE.SkinnedMesh(standIn(t.src.geometry), t.env ? this.M.env : this.M.par); s.bind(t.src.skeleton, t.src.bindMatrix); s.frustumCulled = false; s.updateMatrixWorld(); return s; } }, LITE.on ? 0 : 1e9); } }
    return w.add({ name: 'tissue cap', make: () => { const m = new THREE.Mesh(q.geometry, q.material); m.receiveShadow = q.receiveShadow; m.castShadow = q.castShadow; m.frustumCulled = false; m.updateMatrixWorld(); return m; } }, LITE.on ? 0 : 6); }
  /* ----------------------------------------------------------------- set-up on first use */
  private maps(k: 'fast' | 'fine'): Maps {
    const tier = !(this.ctx.renderer as any).backend?.isWebGPUBackend ? 'low' : this.ctx.services.render?.quality ?? 'high',      // the WebGL2 fallback works through the same passes several times slower
      N = k === 'fast' ? (tier === 'low' ? 768 : Sections.FAST) : tier === 'low' ? 1024 : tier === 'medium' ? 1536 : Sections.FINE, have = this.sets[k]; if (have?.N === N) return have;
    if (have) this.release(k);
    const half = { type: THREE.HalfFloatType }, out = () => ({ id: mkRT(N, half), dist: mkRT(N, { ...half, format: THREE.RGFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }) });
    const m: Maps = { N, parity: mkRT(N, { count: 2 }), a: mkRT(N, half), jfa: [mkRT(N, half), mkRT(N, half)], out: [out(), out()] }; m.parity.textures[0].name = 'p0'; m.parity.textures[1].name = 'p1'; return (this.sets[k] = m);
  }
  /** gives the video memory back: about 85 MB for the quick set, 335 MB for the fine one */
  private release(k: 'fast' | 'fine') { const m = this.sets[k]; if (!m) return; for (const t of [m.parity, m.a, ...m.jfa, ...m.out.flatMap((o) => [o.id, o.dist])]) t.dispose(); if (m.out.includes(this.front!)) this.front = null; this.job = null; delete this.sets[k]; }
  private build() {
    const m0 = this.maps('fast');
    this.TX = { p0: texture(m0.parity.textures[0]), p1: texture(m0.parity.textures[1]), id: shifted(texture(m0.a.texture)), j: texture(m0.jfa[0].texture), seed: texture(m0.jfa[0].texture), fin: shifted(texture(m0.out[0].id.texture)), dist: texture(m0.out[0].dist.texture) };
    const { U, TX } = this;
    /* parity */
    const scene = this.ctx.scene; const par = (env: boolean) => {
      const m = new THREE.NodeMaterial(); m.side = THREE.DoubleSide; m.depthTest = m.depthWrite = false; m.blending = THREE.CustomBlending; m.blendSrc = THREE.OneFactor as any; m.blendDst = THREE.OneFactor; m.blendEquation = THREE.AddEquation; (m as any).forceSinglePass = true; m.name = 'tissue parity';
      const id = env ? U.skinId : int(float(attribute('_structureid', 'float')).add(0.5));
      const t0 = tableAt(id, 0).toVarying('vT0'), t1 = tableAt(id, 1).toVarying('vT1');
      const V = (() => {
        const a = tableAt(id, 0), b = tableAt(id, 1), c = a.xyz.add(b.xyz).mul(0.5), e = b.xyz.sub(a.xyz).mul(0.5);
        // the plane as the structure's main bone sees it; long structures that several bones move get a wide margin
        const bo = int(tableAt(id, 3).y.add(0.5)), B = (i: number) => this.bone(i, bo).xyz, nr = B(0).mul(U.n.x).add(B(1).mul(U.n.y)).add(B(2).mul(U.n.z)), pr = nr.mul(U.d).add(B(3)), r = dot(abs(nr), e).add(U.posed.mul(max(e.length().sub(0.10), float(0)).mul(0.6).add(0.02))).add(0.002), crossing = abs(dot(nr, c.sub(pr))).lessThan(r);
        const seen = env ? U.envOn.greaterThan(0.5) : structureNodes(id).opacity.greaterThan(0.01);
        return select(crossing.and(seen).and(a.w.greaterThan(-0.5)), modelViewProjection, vec4(0, 0, -2, 1));
      })();
      (m as any).vertexNode = V;
      // the outer skin follows opus-skin's own skinning, so the cut edge meets it in any pose
      if (env) (m as any).setupPosition = function (b: any) { const h = scene.userData.skinHook?.(); h?.before(); const r = THREE.NodeMaterial.prototype.setupPosition.call(this, b); h?.after(b); return r; };
      const s = select(frontFacing, float(-1), float(1)), cls = env ? float(0) : round(t0.w), k = env ? float(0) : round(t1.w).sub(U.mid);
      const c1 = cls.greaterThan(0.5).and(cls.lessThan(1.5)), c2 = cls.greaterThan(1.5).and(cls.lessThan(2.5)), c3 = cls.greaterThan(2.5), one = (b: any) => select(b, float(1), float(0));
      const wgt = select(cls.lessThan(0.5), float(1), select(c1, float(B4[0]), select(c2, float(B4[1]), float(B4[2]))));
      (m as any).fragmentNode = outputStruct(vec4(k.mul(one(c1)), k.mul(k).mul(one(c1)), k.mul(one(c2)), k.mul(k).mul(one(c2))).mul(s), vec4(float(0), wgt, k.mul(one(c3)), k.mul(k).mul(one(c3))).mul(s));
      return m;
    };
    this.M.par = par(false); this.M.env = par(true);
    const quadMat = (n: any, name: string) => { const m = new THREE.NodeMaterial(); m.fragmentNode = n; m.depthTest = m.depthWrite = false; m.name = name; return m; };
    const idMat = (n: any, name: string) => quadMat(vec4(n).sub(vec4(SHIFT, 0, 0, 0)), name);
    const px = () => ivec2(uv().mul(U.size));
    /* resolve: who is here? */
    this.M.resolve = idMat(Fn(() => {
      const a = TX.p0.load(px()), b = TX.p1.load(px()), q = round(b.y).add(8 * (1 + 32 + 1024 + 32768)).max(0).toVar();
      // four counts share one number. Where a thin sheet is folded over, its count is -1; without the 8 added to each it would borrow from its neighbour and the body itself would vanish there
      const digit = (d: number) => floor(q.div(d)).mod(32).sub(8).max(0), nA = digit(1), nB = digit(32), nC = digit(1024), nD = digit(32768);
      // one structure: its rank is the sum. Two: the larger root. More: only trusted when they are all the same.
      const solve = (S: any, Q: any, n: any) => { const D = Q.mul(2).sub(S.mul(S)).max(0); return select(n.lessThan(1.5), S, select(n.lessThan(2.5), S.add(sqrt(D)).mul(0.5), S.div(n).add(sqrt(Q.div(n).sub(S.div(n).pow(2)).max(0)).mul(1.2)))); };
      const unsure = (S: any, Q: any, n: any) => n.greaterThan(2.5).and(Q.div(n.max(1)).sub(S.div(n.max(1)).pow(2)).greaterThan(0.05));
      const ok = (r: any) => r.greaterThan(0.5).and(r.lessThan(U.count));
      const rD = round(solve(b.z, b.w, nD).add(U.mid)), rC = round(solve(a.z, a.w, nC).add(U.mid)), rB = round(solve(a.x, a.y, nB).add(U.mid));
      const r = select(nD.greaterThan(0.5).and(nD.lessThan(9)).and(ok(rD)), rD, select(nC.greaterThan(0.5).and(nC.lessThan(9)).and(ok(rC)), rC, select(nB.greaterThan(0.5).and(nB.lessThan(9)).and(ok(rB)), rB, float(0))));
      const inside = nA.greaterThan(0.5).and(nA.lessThan(9));
      const useD = nD.greaterThan(0.5).and(nD.lessThan(9)).and(ok(rD)), useC = nC.greaterThan(0.5).and(nC.lessThan(9)).and(ok(rC)), mixed = select(useD, unsure(b.z, b.w, nD), select(useC, unsure(a.z, a.w, nC), unsure(a.x, a.y, nB)));
      // with the skin on, a muscle that bulges a little through it ends at the skin (the head keeps its open mouth, nose and eyes)
      const who = round(idOfRank(r)).toVar(), mine = r.greaterThan(0.5).and(U.envOn.lessThan(0.5).or(inside).or(tableAt(int(who.add(0.5)), 0).y.greaterThan(1.42)));
      const known = mine.and(mixed.not()).and(who.greaterThan(0.5)), id = select(known, who, select(inside.or(mine), U.skinId, float(0)));
      return vec4(id, select(inside, float(1), float(0)), nB.add(nC).add(nD), select(known, float(1), select(mine, float(9), float(2))));
    })(), 'tissue cap resolve');
    /* flood: xy nearest edge between structures, zw nearest edge of the body, both as texel - 1024 */
    const NONE = 5000;
    this.M.seed = quadMat(Fn(() => {
      const p = px(), c = TX.id.load(p), at = vec2(p).add(0.5).sub(1024), mx = int(U.size).sub(1), e = vec2(NONE).toVar(), o = vec2(NONE).toVar();
      const any = (v: any) => select(v.x.greaterThan(0.5).or(v.y.greaterThan(0.5)), float(1), float(0));
      // blood that runs on into the next vessel, or bowel content into the next loop, meets no wall there, whichever of the two each side was named after
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const q = TX.id.load(p.add(ivec2(x, y)).clamp(ivec2(0), ivec2(mx, mx))); const sacs = q.x.sub(c.x).abs().lessThan(0.5).and(min(q.w, c.w).lessThan(1.5)).and(max(q.w, c.w).greaterThan(7.5)).and(max(q.w, c.w).lessThan(8.5)); If(q.w.sub(c.w).abs().greaterThan(0.5).and(sacs.not()).or(q.x.sub(c.x).abs().greaterThan(0.5).and(c.w.lessThan(2.5).or(c.w.greaterThan(8.5)))), () => { e.assign(at.add(vec2(x * 0.5, y * 0.5))); }); If(any(q).sub(any(c)).abs().greaterThan(0.5), () => { o.assign(at.add(vec2(x * 0.5, y * 0.5))); }); }
      return vec4(e, o);
    })(), 'tissue cap seeds');
    this.M.flood = quadMat(Fn(() => {
      const p = px(), at = vec2(p).add(0.5).sub(1024), mx = int(U.size).sub(1), best = TX.j.load(p).toVar(), d1 = best.xy.sub(at).length().toVar(), d2 = best.zw.sub(at).length().toVar();
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) { if (!x && !y) continue; const q = p.add(ivec2(x, y).mul(int(U.step))), v = TX.j.load(q.clamp(ivec2(0), ivec2(mx, mx))).toVar(); const a = v.xy.sub(at).length(), b = v.zw.sub(at).length(); If(a.lessThan(d1), () => { d1.assign(a); best.xy.assign(v.xy); }); If(b.lessThan(d2), () => { d2.assign(b); best.zw.assign(v.zw); }); }
      return best;
    })(), 'tissue cap flood');
    /* Unclaimed space. First: is it a lumen? Eight rays in the plane, traced on the distance map, ask what stands around. Codes in w: 3 arterial blood, 4 venous blood, 5 cerebrospinal fluid, 6 gut, 7 air, 8 urine or bile */
    const edge = (q: any) => TX.j.load(q).xy.sub(vec2(q).add(0.5).sub(1024)).length(), group = (id: any) => this.capTex.load(ivec2(6, int(tableAt(id, 3).x.add(0.5)))).y;
    this.M.lumen = idMat(Fn(() => {
      const p = px(), c = TX.id.load(p).toVar(), mx = U.size.sub(1), n = vec4(0).toVar(), m = vec4(0).toVar(), ves = float(0).toVar(), any8 = float(0).toVar(), tot = float(0).toVar(), vid = float(0).toVar(), out = float(0).toVar(), gone = float(0).toVar(), who = float(0).toVar(), air = float(0).toVar(), gul = float(0).toVar(), lining = float(0).toVar(), pools = float(0).toVar(), cords = float(0).toVar(); const hits: any[] = [];
      const inside = c.x.greaterThan(0.5).toVar(), body = float(0).toVar();
      const lung = c.w.lessThan(1.5).and(c.x.greaterThan(0.5)).and(int(tableAt(int(c.x.add(0.5)), 3).x.add(0.5)).equal(int(TI.lung))).toVar(), near = edge(p).mul(U.win.z.div(U.size)).toVar();
      // where a muscle or the fat was modelled straight through a vessel, it would fill the channel. Seen from there, the wall of one artery or vein stands all round, whatever else lies between
      const own = int(tableAt(int(c.x.add(0.5)), 3).x.add(0.5)).toVar(), ownKind = tableAt(int(c.x.add(0.5)), 3).w.toVar(), roof = own.equal(int(TI.myocardium)).and(ownKind.fract().greaterThan(0.1)).and(ownKind.fract().lessThan(0.3)).toVar(), soft = select(c.w.lessThan(1.5).and(c.x.greaterThan(0.5)).and(own.equal(int(TI.muscle)).or(own.equal(int(TI.fat))).or(roof)).and(near.lessThan(0.0055)), float(1), float(0)).toVar(), reach = float(0.0105).div(U.win.z.div(U.size)).toVar();
      const pool = c.w.lessThan(1.5).and(c.x.greaterThan(0.5)).and(own.equal(int(TI.capillary))).and(tableAt(int(c.x.add(0.5)), 3).w.greaterThan(0.5)).and(tableAt(int(c.x.add(0.5)), 3).w.lessThan(2.5)).toVar();
      // the same point as the resting head sees it
      const f = vec2(p).add(0.5).div(U.size), P = U.n.mul(U.d).add(U.ua.mul(U.win.x.add(f.x.mul(U.win.z)))).add(U.va.mul(U.win.y.add(f.y.oneMinus().mul(U.win.w)))), hb = int(tableAt(int(U.nose), 3).y.add(0.5)), B = (i: number) => this.bone(i, hb).xyz, q = B(0).mul(P.x).add(B(1).mul(P.y)).add(B(2).mul(P.z)).add(B(3)).toVar(), ax = q.x.abs();
      const head = U.nose.greaterThan(0.5).and(q.y.greaterThan(1.455)).and(q.y.lessThan(1.66)).and(ax.lessThan(0.085)).and(q.z.greaterThan(-0.09)).and(q.z.lessThan(0.115)).toVar();
      const gLo = tableAt(int(U.gut), 0).xyz, gHi = tableAt(int(U.gut), 1).xyz, firmOrgan = (t: any) => t.equal(int(TI.liver)).or(t.equal(int(TI.spleen))), swell = U.full.greaterThan(0.5).and(P.sub(gLo.add(gHi).mul(0.5)).div(gHi.sub(gLo).mul(0.65).add(0.015)).length().lessThan(1)).toVar(), pushed = swell.and(c.w.lessThan(1.5)).and(c.x.greaterThan(0.5)).and(firmOrgan(own)).toVar();
      If(c.w.greaterThan(1.5).and(c.w.lessThan(8.5)).and(inside.or(head)).and(near.lessThan(0.075)).or(lung.and(near.lessThan(0.009))).or(soft.greaterThan(0.5)).or(pool).or(pushed), () => {
        const ray = (dir: any, least: any) => {
          const at = vec2(p).add(0.5).toVar();
          const hid = float(0).toVar(), hk = float(0).toVar();      // what this ray met, and its kind: 1 airway, 2 vessel
          If(soft.lessThan(0.5).or(ves.greaterThanEqual(least)), () => { Loop(28, () => {
            at.addAssign(dir.mul(edge(ivec2(at)).sub(0.7).max(0.95)));
            If(soft.greaterThan(0.5).and(at.sub(vec2(p)).length().greaterThan(reach)), () => { Break(); });
            If(at.x.lessThan(0).or(at.y.lessThan(0)).or(at.x.greaterThan(mx)).or(at.y.greaterThan(mx)), () => { out.addAssign(1); gone.addAssign(1); Break(); });
            const h = TX.id.load(ivec2(at)).toVar();
            If(h.x.lessThan(0.5).and(inside), () => { Break(); });
            const root = tableAt(int(h.x.add(0.5)), 3).w.fract(), rk = tableAt(int(h.x.add(0.5)), 3).w; If(rk.lessThan(2.5).and(rk.greaterThan(0.5)).and(root.greaterThan(0.35)).and(root.lessThan(0.45)), () => { h.x.assign(select(rk.lessThan(1.5), U.roots.x, U.roots.y)); });      // a valve is a piece of the tube it closes
            If(h.x.greaterThan(0.5).and(inside.not()), () => { body.addAssign(1); Break(); });
            const hr = tableAt(int(h.x.add(0.5)), 3).toVar(), kd = hr.w, ti = int(hr.x.add(0.5));
            const flesh = ti.equal(int(TI.muscle)).or(ti.equal(int(TI.fat))).or(lung.and(ti.equal(int(TI.lung)))), close = at.sub(vec2(p)).length().lessThan(reach);
            If(select(soft.greaterThan(0.5), ti.equal(int(TI.artery)).or(ti.equal(int(TI.vein))).and(kd.greaterThan(0.5)).and(kd.lessThan(2.5)), flesh.and(close).not().and(swell.and(firmOrgan(ti)).not())).and(h.w.lessThan(1.5)).and(h.x.sub(c.x).abs().greaterThan(0.5)).and(kd.lessThan(2.5).or(kd.greaterThan(4.5))), () => {      // through membranes the look goes on
              tot.addAssign(1); hid.assign(h.x); If(int(hr.x.add(0.5)).equal(int(TI.oesophagus)), () => { gul.addAssign(1); });
              const g = select(kd.equal(10), float(2), select(kd.equal(12), float(5), select(int(hr.x.add(0.5)).equal(int(TI.capillary)).and(kd.greaterThan(0.5)).and(kd.lessThan(2.5)), float(1), group(int(h.x.add(0.5)))))).toVar();      // the blood in a chamber of the heart counts as its wall
              If(g.equal(1), () => { n.x.addAssign(1); m.x.addAssign(select(kd.greaterThan(1.5), float(1), select(kd.greaterThan(0.5), float(-1), float(0)))); who.assign(h.x); hk.assign(4); If(ti.equal(int(TI.capillary)), () => { pools.addAssign(1); }); })
                .ElseIf(g.equal(2), () => { n.y.addAssign(1); If(lining.lessThan(0.5), () => { who.assign(h.x); }); If(kd.equal(10), () => { lining.addAssign(1); }); hk.assign(3); }).ElseIf(g.equal(3), () => { n.z.addAssign(1); }).ElseIf(g.equal(4), () => { n.w.addAssign(1); }).ElseIf(g.equal(5), () => { m.y.addAssign(1); hk.assign(1); air.assign(h.x); If(lung.not(), () => { hid.assign(-5); }); /* windpipe wall and its cartilages are one tube */ }).ElseIf(g.equal(6), () => { m.z.addAssign(1); who.assign(h.x); }).ElseIf(g.equal(7), () => {
                  const ax = tableAt(int(h.x.add(0.5)), 2).xyz, shell = dot(ax, ax).greaterThan(2);
                  If(shell, () => { hk.assign(2); any8.addAssign(1); m.w.addAssign(select(kd.greaterThan(1.5), float(1), float(-1))); If(vid.lessThan(0.5).or(vid.equal(h.x)), () => { vid.assign(h.x); ves.addAssign(1); }); }).ElseIf(kd.greaterThan(0.5).and(kd.lessThan(2.5)), () => { cords.addAssign(1); });
                  out.addAssign(1);
                });
              Break();
            });
          }); });
          return [hid, hk];
        };
        // WebGL2: one loop with a table instead of eight copies, for the Windows shader compiler took 30 seconds over those. It would copy a loop of 8 by itself (46 s). A count it cannot know keeps it from that (1 s)
        if (LITE.on) { const H = (array('vec2', 8) as any).toVar(); Loop({ start: int(0), end: int(this.rays), type: 'int', condition: '<', name: 'ray' }, ({ ray: n }: any) => { const a = float(n).add(0.31).mul(Math.PI / 4).toVar(), [hid, hk] = ray(vec2(a.cos(), a.sin()).toVar(), float(n).mul(0.5).sub(1)); H.element(n).assign(vec2(hid, hk)); }); for (let k = 0; k < 8; k++) hits.push([H.element(int(k)).x, H.element(int(k)).y]); }
        else for (let k = 0; k < 8; k++) { const a = (k + 0.31) * Math.PI / 4; hits.push(ray(vec2(Math.cos(a), Math.sin(a)), k * 0.5 - 1)); }
        // two rays in opposite directions that meet the same tube: it was cut lengthwise
        const pairs = (kind: number) => [0, 1, 2, 3].reduce((t: any, k) => t.add(select(hits[k][1].equal(kind).and(hits[k + 4][1].equal(kind)).and(hits[k][0].equal(hits[k + 4][0])), float(1), float(0))), float(0)), pa = pairs(1).toVar(), pv = pairs(2).toVar(), pg = pairs(3).toVar(), ph = pairs(4).toVar();
        const most = float(0).toVar(), loop = float(0).toVar(); for (const [a, kind] of hits) { const same = hits.reduce((s: any, [b]) => s.add(select(b.equal(a), float(1), float(0))), float(0)); If(kind.equal(3).and(same.greaterThan(most)), () => { most.assign(same); loop.assign(a); }); }
        // inside a bowel nothing but bowel wall is in sight, and the blood round a point is of one kind: between the aorta and the vena cava walls stand on all sides too
        const allGut = n.y.greaterThanEqual(max(float(3), float(6).sub(gone))).and(n.y.greaterThanEqual(tot.sub(1)).or(lining.greaterThan(0.5)).or(near.greaterThan(0.005))).toVar(), oneBlood = abs(m.w.add(m.x)).greaterThanEqual(any8.add(n.x).sub(2.5)).toVar();
        const need = (k: number) => max(float(3), float(k).sub(out)), code = (id: any, w: any) => c.assign(vec4(id, c.y, c.z, w));
        If(inside.not().and(body.greaterThan(6.5)).and(out.lessThan(0.5)), () => { c.assign(vec4(U.skinId, 1, 0, 2)); });      // the skin's own mouth pocket reaches far into the throat: what lies in it is body
        // a tube cut lengthwise: some rays run off along it, but nearly all that hit anything hit its wall
        const ring = (n: any) => n.greaterThanEqual(5).and(n.greaterThanEqual(tot.sub(1)));
        If(soft.greaterThan(0.5), () => { const veinKind = tableAt(int(vid.add(0.5)), 3).w; If(select(roof, ves.greaterThanEqual(4).and(pv.greaterThan(1.5)).and(veinKind.greaterThan(1.5).equal(ownKind.greaterThan(1.5))), ves.greaterThanEqual(7).or(pv.greaterThan(2.5).and(ves.greaterThanEqual(6)))), () => {      // fat in the fork of two veins sees their walls on almost every side, but not on all
          code(vid, select(tableAt(int(vid.add(0.5)), 3).w.greaterThan(1.5), float(4), float(3))); }); })
          .ElseIf(pool, () => { If(ves.greaterThanEqual(7).or(ves.greaterThanEqual(4).and(pv.greaterThan(0.5))), () => { code(vid, select(tableAt(int(vid.add(0.5)), 3).w.greaterThan(1.5), float(4), float(3))); }); })
          .ElseIf(pushed, () => { If(lining.greaterThan(0.5).and(n.y.greaterThanEqual(6)), () => { code(who, 6); }); })
          .ElseIf(lung, () => { If(m.y.greaterThanEqual(7), () => { code(air, 7); }).ElseIf(ves.greaterThanEqual(7).or(any8.greaterThanEqual(7.5).and(oneBlood)).or(any8.greaterThanEqual(4).and(pv.greaterThan(0.5)).and(any8.add(cords).greaterThanEqual(7.5)).and(oneBlood)), () => { code(vid, select(tableAt(int(vid.add(0.5)), 3).w.greaterThan(1.5), float(4), float(3))); }); })
          .ElseIf(ves.greaterThanEqual(6).or(ring(ves)).or(pv.greaterThan(1.5).and(ves.greaterThan(3.5))), () => { code(vid, select(tableAt(int(vid.add(0.5)), 3).w.greaterThan(1.5), float(4), float(3))); })
          .ElseIf(any8.greaterThan(1.5).and(oneBlood).and(pv.greaterThan(0.5).or(ph.greaterThan(0.5).and(pools.greaterThan(0.5)))).and(any8.add(n.x).greaterThanEqual(7).or(ring(any8.add(n.x)))), () => { code(vid, select(m.w.add(m.x).greaterThan(0), float(4), float(3))); })      // where vessels join each other or the heart
          .ElseIf(n.x.greaterThanEqual(need(6)).and(n.x.sub(abs(m.x)).lessThan(3.5)).and(pools.greaterThan(0.5).or(ph.greaterThan(2.5))), () => { code(who, select(m.x.greaterThan(0), float(4), float(3))); })
              .ElseIf(lining.greaterThan(3.5).or(lining.greaterThan(2.5).and(pg.greaterThan(0.5))), () => { code(who, 6); })
          .ElseIf(allGut.or(ring(n.y)).and(pg.greaterThan(1.5).or(int(tableAt(int(who.add(0.5)), 3).x.add(0.5)).notEqual(int(TI.oesophagus)))), () => { code(select(lining.greaterThan(0.5).or(loop.lessThan(0.5)), who, loop), 6); }).ElseIf(m.y.greaterThanEqual(need(7)).and(pa.greaterThan(0.5)).or(ring(m.y)).or(pa.greaterThan(1.5)).or(m.y.greaterThan(3.5).and(m.y.add(gul).greaterThanEqual(max(float(5), tot.sub(1))))), () => { code(air, 7); }).ElseIf(m.z.greaterThanEqual(need(7)), () => { code(who, 8); })
          .ElseIf(n.z.greaterThan(0.5).and(n.z.add(n.w).greaterThanEqual(max(float(2), float(6).sub(out)))), () => { code(c.x, 5); });
      });
      If(c.w.greaterThan(6.5).and(c.w.lessThan(7.5)).and(tableAt(int(c.x.add(0.5)), 3).w.greaterThan(14.5)).and(tableAt(int(c.x.add(0.5)), 3).w.lessThan(15.5)), () => { c.x.assign(U.skinId); });
      // nose and throat are open spaces the atlas has no walls for on every side: whatever is unclaimed there holds air
      If(c.w.greaterThan(1.5).and(c.w.lessThan(2.5)).and(head).and(c.x.greaterThan(0.5)), () => {
        const nose = ax.lessThan(0.0135).and(q.y.greaterThan(1.5535)).and(q.y.lessThan(1.599)).and(q.z.greaterThan(0.012)).and(q.z.lessThan(float(0.0955).sub(q.y.sub(1.574).max(0).mul(0.645)))), throat = ax.lessThan(select(q.y.greaterThan(1.478), float(0.017), float(0.011))).and(q.y.greaterThan(1.462)).and(q.y.lessThan(1.5535)).and(q.z.greaterThan(0.0125)).and(q.z.lessThan(0.027)), mouth = ax.lessThan(0.021).and(q.y.greaterThan(1.533)).and(q.y.lessThan(1.553)).and(q.z.greaterThan(0.026)).and(q.z.lessThan(0.082));
        If(nose.or(throat).or(mouth), () => { c.assign(vec4(U.skinId, c.y, c.z, 7)); });
      });
      return c;
    })(), 'tissue cap lumen');
    /* Judged from eight rays, neighbours in the same space may come to different answers near a threshold. They vote: eight feelers walk up to `U.step` texels through the open space, never through a wall, and the commonest answer wins. */
    this.M.clean = idMat(Fn(() => {
      const p = px(), c = TX.id.load(p).toVar(), mx = int(U.size).sub(1), free = (w: any) => w.greaterThan(1.5).and(w.lessThan(8.5));
      If(free(c.w), () => {
        const N = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
          const a = (k + 0.31) * Math.PI / 4, dir = vec2(Math.cos(a), Math.sin(a)), at = vec2(p).add(0.5).toVar(), left = float(U.step).toVar(), end = c.toVar();
          Loop(6, () => { const go = min(left, edge(ivec2(at)).sub(0.7).max(1)), q = at.add(dir.mul(go)).toVar(), h = TX.id.load(ivec2(q).clamp(ivec2(0), ivec2(mx, mx))).toVar(); If(left.lessThan(0.5).or(free(h.w).not()), () => { Break(); }); at.assign(q); left.subAssign(go); end.assign(h); });
          return end;
        });
        const count = (a: any) => N.reduce((s: any, b) => s.add(select(a.w.sub(b.w).abs().lessThan(0.5), float(1), float(0))), select(a.w.greaterThan(2.5).and(a.w.lessThan(4.5)).or(a.w.greaterThan(6.5)), float(1.2), float(0))), best = count(c).add(0.5).toVar(), own = c.toVar();
        for (const q of N) { const k = count(q).toVar(); If(k.greaterThan(best), () => { best.assign(k); own.assign(q); }); }
        c.assign(own);
        // a channel found through fat or muscle ends where fewer rays agree: there single points of it lie strewn in the flesh. A point with flesh round most of it is flesh
        If(c.w.greaterThan(2.5).and(c.w.lessThan(4.5)), () => {
          const F = [[2, 0], [-2, 0], [0, 2], [0, -2], [1, 2], [-1, -2], [2, -1], [-2, 1], [4, 1], [-4, -1], [1, -4], [-1, 4], [3, 3], [-3, -3], [3, -3], [-3, 3]].map(([x, y]) => TX.id.load(p.add(ivec2(x, y)).clamp(ivec2(0), ivec2(mx, mx))).toVar()), fleshy = float(0).toVar(), any = vec4(0).toVar();
          for (const q of F) If(q.w.lessThan(1.5).and(q.x.greaterThan(0.5)), () => { const t = int(tableAt(int(q.x.add(0.5)), 3).x.add(0.5)); If(t.equal(int(TI.fat)).or(t.equal(int(TI.muscle))), () => { fleshy.addAssign(1); any.assign(q); }); });
          If(fleshy.greaterThan(8.5), () => { c.assign(any); });
        });
      }).ElseIf(c.w.lessThan(1.5).and(c.x.greaterThan(0.5)).and(int(tableAt(int(c.x.add(0.5)), 3).x.add(0.5)).equal(int(TI.lung)).or(int(tableAt(int(c.x.add(0.5)), 3).x.add(0.5)).equal(int(TI.muscle))).or(int(tableAt(int(c.x.add(0.5)), 3).x.add(0.5)).equal(int(TI.fat)))), () => {      // holes in a vessel or bronchus that runs through lung or flesh
        const N = ([[1, 0], [-1, 0], [0, 1], [0, -1], [2, 2], [-2, 2], [2, -2], [-2, -2]] as const).map(([x, y]) => TX.id.load(p.add(ivec2(x, y)).clamp(ivec2(0), ivec2(mx, mx))).toVar()), k = N.reduce((s: any, b) => s.add(select(b.w.greaterThan(2.5).and(b.w.lessThan(7.5)), float(1), float(0))), float(0));
        If(k.greaterThan(3.5), () => { for (const q of N) If(q.w.greaterThan(2.5).and(q.w.lessThan(7.5)), () => { c.assign(q); }); });
      }).ElseIf(c.w.lessThan(1.5).and(c.x.greaterThan(0.5)).and(group(c.x).equal(2)), () => {
        const N = ([[2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const).map(([x, y]) => TX.id.load(p.add(ivec2(x, y)).clamp(ivec2(0), ivec2(mx, mx))).toVar()), count = (a: any) => N.reduce((s: any, b) => s.add(select(a.x.sub(b.x).abs().lessThan(0.5).and(b.w.lessThan(1.5)), float(1), float(0))), float(0)), best = count(c).add(0.5).toVar(), own = c.toVar();
        for (const q of N) { const k = count(q).toVar(); If(q.w.lessThan(1.5).and(q.x.greaterThan(0.5)).and(k.greaterThan(best)), () => { If(group(q.x).equal(2), () => { best.assign(k); own.assign(q); }); }); }
        c.assign(own);
      });
      return c;
    })(), 'tissue cap clean');
    /* Then: living organs are packed tight, lung on ribs, liver on diaphragm. What the atlas leaves empty goes to the nearest organ that would fill it, up to its reach and never through another structure. The rest is loose fat. */
    const open = (w: any) => w.greaterThan(1.5).and(w.lessThan(2.5)).or(w.greaterThan(8.5)), lost = (w: any) => w.greaterThan(8.5);
    this.M.seedFill = quadMat(Fn(() => {
      const p = px(), c = TX.id.load(p), at = vec2(p).add(0.5).sub(1024), mx = int(U.size).sub(1), e = vec4(NONE, NONE, 0, 0).toVar();
      If(open(c.w), () => { for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const q = TX.id.load(p.add(ivec2(x, y)).clamp(ivec2(0), ivec2(mx, mx))).toVar(); If(q.x.greaterThan(0.5).and(q.w.lessThan(1.5)), () => { If(this.capTex.load(ivec2(6, int(tableAt(int(q.x.add(0.5)), 3).x.add(0.5)))).x.greaterThan(0).or(lost(c.w)), () => { e.assign(vec4(at.add(vec2(x * 0.5, y * 0.5)), q.x, 0)); }); }); } });
      return e;
    })(), 'tissue cap fill seeds');
    this.M.floodFill = quadMat(Fn(() => {
      const p = px(), at = vec2(p).add(0.5).sub(1024), mx = int(U.size).sub(1), best = TX.j.load(p).toVar(), d1 = best.xy.sub(at).length().toVar();
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) { if (!x && !y) continue; const v = TX.j.load(p.add(ivec2(x, y).mul(int(U.step))).clamp(ivec2(0), ivec2(mx, mx))).toVar(), a = v.xy.sub(at).length(); If(a.lessThan(d1), () => { d1.assign(a); best.assign(v); }); }
      return best;
    })(), 'tissue cap fill flood');
    this.M.fill = idMat(Fn(() => {
      const p = px(), c = TX.id.load(p).toVar(), at = vec2(p).add(0.5).sub(1024), v = TX.j.load(p);
      If(open(c.w).and(v.z.greaterThan(0.5)).and(c.x.greaterThan(0.5)), () => {
        const to = v.xy.sub(at), reach = select(lost(c.w), float(0.02), this.capTex.load(ivec2(6, int(tableAt(int(v.z.add(0.5)), 3).x.add(0.5)))).x);
        If(to.length().mul(U.win.z.div(U.size)).lessThan(reach), () => {
          const ok = float(1).toVar(); for (const f of [0.15, 0.3, 0.45, 0.6, 0.75, 0.9]) { const q = TX.id.load(ivec2(at.add(to.mul(f)).add(1024))); ok.mulAssign(select(open(q.w), float(1), float(0))); }
          const way = to.length().max(1e-3).toVar(); for (const f of [1.2, 2.2, 3.2, 4.4, 6, 8, 11, 15]) If(way.greaterThan(f + 0.8), () => { const q = TX.id.load(ivec2(at.add(to.mul(way.sub(f).div(way))).add(1024))); ok.mulAssign(select(open(q.w), float(1), float(0))); });
          If(ok.greaterThan(0.5), () => { c.assign(vec4(v.z, c.y, c.z, 1)); });
        });
      });
      return c;
    })(), 'tissue cap fill');
    // Where one vessel opens into another, the atlas lets the wall of the smaller run on inside the larger: rings drawn in the middle of the aorta. A wall that has the same blood on both sides, close by, is the opening itself.
    this.M.mouths = idMat(Fn(() => {
      const p = px(), c = TX.id.load(p).toVar(), mx = int(U.size).sub(1);
      // the blood the atlas has as a body of its own in each chamber is the same blood as in the rest of the chamber: no border between them
      const chamber = (h: any) => { const t = tableAt(int(h.x.add(0.5)), 3).toVar(); return select(h.w.lessThan(1.5).and(h.x.greaterThan(0.5)).and(int(t.x.add(0.5)).equal(int(TI.capillary))).and(t.w.greaterThan(0.5)).and(t.w.lessThan(2.5)), vec4(h.x, h.y, h.z, select(t.w.greaterThan(1.5), float(4), float(3))), h); };
      c.assign(chamber(c));
      If(c.w.lessThan(1.5).and(c.x.greaterThan(0.5)), () => {
        const t = tableAt(int(c.x.add(0.5)), 3).toVar(), ti = int(t.x.add(0.5)), atrium = t.w.greaterThan(1.1).and(t.w.lessThan(1.3)).or(t.w.greaterThan(2.1).and(t.w.lessThan(2.3)));
        If(ti.equal(int(TI.artery)).or(ti.equal(int(TI.vein))).or(atrium), () => {
          const reach = float(0.0026).div(U.win.z.div(U.size)).toVar(), wide = select(atrium.and(ti.equal(int(TI.myocardium))), float(0.0075).div(U.win.z.div(U.size)), reach).toVar(), stride = wide.div(14).max(1).toVar(), pairs = float(0).toVar(), blood = vec4(0).toVar();
          for (let k = 0; k < 4; k++) {
            const side = [1, -1].map((s) => {
              const a = (k + 0.31) * Math.PI / 4, dir = vec2(Math.cos(a) * s, Math.sin(a) * s), far = float(1).toVar(), hit = vec4(0).toVar(), crack = float(0).toVar(), tube = float(0).toVar();
              Loop(15, () => { If(far.greaterThan(wide), () => { Break(); }); const h = TX.id.load(ivec2(vec2(p).add(0.5).add(dir.mul(far))).clamp(ivec2(0), ivec2(mx, mx))).toVar(); h.assign(chamber(h)); If(h.w.greaterThan(2.5).and(h.w.lessThan(4.5)), () => { hit.assign(h); Break(); }); const hi = int(tableAt(int(h.x.add(0.5)), 3).x.add(0.5)); If(h.w.greaterThan(1.5).and(h.w.lessThan(2.5)).and(h.x.greaterThan(0.5)), () => { crack.assign(1); }).ElseIf(h.w.greaterThan(1.5).or(hi.notEqual(int(TI.artery)).and(hi.notEqual(int(TI.vein))).and(hi.notEqual(int(TI.myocardium)))), () => { Break(); }).ElseIf(hi.notEqual(int(TI.myocardium)), () => { tube.assign(1); }); far.addAssign(stride); });
              return Object.assign(hit, { crack, tube, far }) as any;
            });
            const kindOf = (h: any) => tableAt(int(h.x.add(0.5)), 3), aorta = (h: any) => int(kindOf(h).x.add(0.5)).equal(int(TI.artery)).and(kindOf(h).w.lessThan(1.5)), sac = (h: any) => kindOf(h).w.greaterThan(1.1).and(kindOf(h).w.lessThan(1.3)), heart = (h: any) => kindOf(h).w.greaterThan(0.5).and(kindOf(h).w.lessThan(2.5)).and(kindOf(h).w.fract().greaterThan(0.1)).and(kindOf(h).w.fract().lessThan(0.3));      // the aorta runs down behind the left atrium and never opens into it
            const isPool = (h: any) => int(kindOf(h).x.add(0.5)).equal(int(TI.capillary)), pooled = isPool(side[0]), close = side[0].far.lessThanEqual(reach).and(side[1].far.lessThanEqual(reach)), isVein = (h: any) => int(kindOf(h).x.add(0.5)).equal(int(TI.vein)), mouth = pooled.and(isVein(side[1])).or(isPool(side[1]).and(isVein(side[0]))).and(side[0].tube.add(side[1].tube).lessThan(0.5));
            If(side[0].w.greaterThan(2.5).and(side[0].w.sub(side[1].w).abs().lessThan(0.5)).and(close.or(mouth)).and(side[0].crack.add(side[1].crack).lessThan(0.5).or(heart(side[0])).or(heart(side[1])).or(atrium)).and(aorta(side[0]).and(sac(side[1])).or(aorta(side[1]).and(sac(side[0]))).not()), () => { pairs.addAssign(1); blood.assign(side[0]); });
          }
          If(pairs.greaterThan(1.5), () => { c.assign(vec4(blood.x, c.y, c.z, blood.w)); });
        }).ElseIf(ti.equal(int(TI.airway)), () => {      // air on both sides and nothing but this one wall between: it stands in the open windpipe. Where two bronchi part, each has its own wall
          const reach = float(0.0024).div(U.win.z.div(U.size)).toVar(), pairs = float(0).toVar(), air = vec4(0).toVar();
          for (let k = 0; k < 4; k++) {
            const side = [1, -1].map((s) => {
              const a = (k + 0.31) * Math.PI / 4, dir = vec2(Math.cos(a) * s, Math.sin(a) * s), far = float(1).toVar(), hit = vec4(0).toVar();
              Loop(12, () => { If(far.greaterThan(reach), () => { Break(); }); const h = TX.id.load(ivec2(vec2(p).add(0.5).add(dir.mul(far))).clamp(ivec2(0), ivec2(mx, mx))).toVar(); If(h.w.greaterThan(6.5).and(h.w.lessThan(7.5)), () => { hit.assign(h); Break(); }); If(h.w.greaterThan(1.5).or(h.x.sub(c.x).abs().greaterThan(0.5)), () => { Break(); }); far.addAssign(1); });
              return hit;
            });
            If(side[0].w.greaterThan(6.5).and(side[1].w.greaterThan(6.5)), () => { pairs.addAssign(1); air.assign(side[0]); });
          }
          If(pairs.greaterThan(1.5), () => { c.assign(vec4(air.x, c.y, c.z, 7)); });
        });
      });
      return c;
    })(), 'tissue cap mouths');
    this.M.copy = idMat(Fn(() => TX.id.load(px()))(), 'tissue cap copy');
    this.M.dist = quadMat(Fn(() => { const p = px(), at = vec2(p).add(0.5).sub(1024), v = TX.j.load(p); return vec4(v.xy.sub(at).length().min(4000), v.zw.sub(at).length().min(4000), 0, 1); })(), 'tissue cap distance');
    this.quad.material = this.capMaterial();
  }

  /* ----------------------------------------------------------------- the cut face */
  private capMaterial() {
    const select = pick;
    const TX = this.TX, U = this.C, m = new BodyMaterial({ side: THREE.DoubleSide }, { structures: false, clip: false });
    const P = positionWorld, flat = vec2(dot(P, U.ua), dot(P, U.va)), sway = (a: any) => select(flat.sub(a.xy).length().lessThan(0.064), a.zw, vec2(0)), uvp = flat.sub(sway(U.armL)).sub(sway(U.armR)), t01 = uvp.sub(U.win.xy).div(U.win.zw), tx = vec2(t01.x, t01.y.oneMinus()).mul(U.size).toVar('capTx');      // render targets keep their first row at the top
    const ip = ivec2(tx.add(vec2(pixelNoise(3), pixelNoise(5))).sub(0.5).clamp(vec2(0), vec2(U.size.sub(1)))),      // a different texel each frame: the temporal filter turns the steps of the map into smooth edges
      info = TX.fin.load(ip).toVar(), id = int(info.x.add(0.5)), mpp = U.win.z.div(U.size), dt = (x: number, y: number) => TX.dist.sample(tx.add(vec2(x, y)).div(U.size)).rg;
    const dA = dt(-0.7, -0.7).toVar(), dB = dt(0.7, -0.7).toVar(), dC = dt(-0.7, 0.7).toVar(), dD = dt(0.7, 0.7).toVar(), dm = dA.add(dB).add(dC).add(dD).mul(0.25).mul(mpp).toVar(), d0 = dm.x, dOut0 = dm.y;
    m.idNode = float(id); m.st = structureNodes(id); const pool = info.w.greaterThan(2.5).and(info.w.lessThan(4.5)); m.st.opacity = select(info.w.greaterThan(1.5).and(pool.not()), float(1), m.st.opacity);
    const t2 = tableAt(id, 2).toVar(), t3 = tableAt(id, 3).toVar(), tissue = int(t3.x.add(0.5)), kind = t3.w, radius = t2.w, C = (k: number) => this.capTex.load(ivec2(k, tissue));
    const c0 = C(0).toVar(), c1 = C(1).toVar(), c2 = C(2).toVar(), c3 = C(3).toVar(), c4 = C(4).toVar(), c5 = C(5).toVar();
    const isFill = info.w.greaterThan(1.5), code = (n: number) => info.w.greaterThan(n - 0.5).and(info.w.lessThan(n + 0.5)), isCsf = code(5), gutLumen = code(6), airGap = code(7), fluid = code(8), group6 = this.capTex.load(ivec2(6, tissue)).y, isGut = group6.equal(2), shell = dot(t2.xyz, t2.xyz).greaterThan(2), isEnv = id.equal(int(U.skinId)), fibre = c5.w.lessThan(0);
    // rest space of the bone this structure rides on, so texture stays put while he breathes
    const b = int(t3.y.add(0.5)), Mi: any = mat4(this.bone(0, b), this.bone(1, b), this.bone(2, b), this.bone(3, b));
    const p = Mi.mul(vec4(P, 1)).xyz.toVar(), nr = Mi.mul(vec4(U.n, 0)).xyz.normalize().toVar(), ur = Mi.mul(vec4(U.ua, 0)).xyz.toVar(), vr = Mi.mul(vec4(U.va, 0)).xyz.toVar();
    const wob = n3(p, 60).toVar(), wob2 = n3(p, 14).toVar();
    const d = d0.mul(wob.r.sub(0.5).mul(0.7).add(1)).add(wob.a.sub(0.5).mul(0.00016)).max(0).toVar(), dOut = dOut0.mul(wob2.r.sub(0.5).mul(0.6).add(1)).max(0).toVar();
    // coordinates: across the fibre for fibrous tissue (fascicle polygons cut across, streaks cut along), in the plane for the rest
    const ax = normalize(t2.xyz.add(vec3(0, 1e-4, 0))), a1 = normalize(cross(ax, select(abs(ax.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)))), a2 = cross(ax, a1);
    const along = dot(p, ax), warp = n3(p.mul(0.6).add(t3.z), 9).xyz.sub(0.5).mul(0.010);
    const pw = p.add(warp.mul(0.4)), qf = vec2(dot(pw, a1), dot(pw, a2)).add(vec2(sin(along.mul(38).add(t3.z.mul(40))), sin(along.mul(29).add(t3.z.mul(70)))).mul(0.0016));
    const qp = vec2(dot(p, ur), dot(p, vr)).add(warp.xy.mul(0.5)), off = vec2(t3.z, fract(t3.z.mul(7.31))).mul(3), dx = dFdx(P), dy = dFdy(P);
    const dr = (g: any) => Mi.mul(vec4(g, 0)).xyz, gx = dr(dx), gy = dr(dy);
    const scale = c5.x, k = float(1).div(scale.mul(TILE)).toVar();
    const q = select(fibre, qf, qp).mul(k).add(off).toVar(), dq1 = select(fibre, vec2(dot(gx, a1), dot(gx, a2)), vec2(dot(gx, ur), dot(gx, vr))).mul(k).toVar(), dq2 = select(fibre, vec2(dot(gy, a1), dot(gy, a2)), vec2(dot(gy, ur), dot(gy, vr))).mul(k).toVar();
    const slab = dot(p, nr).div(0.006), s0 = floor(slab), sf = smoothstep(0.3, 0.7, fract(slab)), hs = (i: any) => fract(vec2(i.mul(0.754877), i.mul(0.569840)));
    const layer = (L: any, qq: any) => {
      const l = int(L.add(0.5)), one = (o: any) => ({ a: T.albedo.sample(qq.add(o)).depth(l).grad(dq1, dq2).rgb, n: T.detail.sample(qq.add(o)).depth(l).grad(dq1, dq2).rgb });
      const x = one(select(fibre, vec2(0), hs(s0))), y = one(select(fibre, vec2(0), hs(s0.add(1)))), f = select(fibre, float(0), sf);
      return { a: mix(x.a, y.a, f), n: mix(x.n, y.n, f) };
    };
    // which photograph is the core? long bones: marrow in the shaft, fatty spongy bone at the ends. Big coarse muscles: gluteus-type grain
    const longBone = kind.greaterThan(4.5).and(kind.lessThan(5.5)), end = smoothstep(0.52, 0.80, this.axial(id, P)).toVar();
    const redBone = kind.greaterThan(8.5).and(kind.lessThan(9.5)), deep = select(redBone, float(0), float(1)).mul(smoothstep(c4.z.mul(wob2.r.sub(0.5).mul(0.5).add(1)), c4.z.mul(1.12).add(0.0002), d)).mul(select(c4.z.lessThan(8), float(1), float(0)));
    let coreL: any = select(longBone, select(end.lessThan(0.5), float(LI.marrow), float(LI.cancellous_yellow)), select(tissue.equal(int(TI.muscle)).and(t3.z.greaterThan(0.88)), float(LI.muscle_coarse), c2.w));
    const spongy = tissue.equal(int(TI.bone_cancellous)).or(tissue.equal(int(TI.marrow))); coreL = select(spongy, select(kind.greaterThan(8.5), float(LI.cancellous_red), select(tissue.equal(int(TI.marrow)), float(LI.marrow), float(LI.cancellous_yellow))), coreL);
    coreL = select(isEnv, float(LI.fat_visceral), coreL);                                   // unclaimed space between organs: loose fat and areolar tissue
    const core = layer(coreL, q), core2 = layer(c3.w, q), wallS = layer(c4.x, q.mul(1.7).add(0.3));
    const fine = T.detail.sample(q.mul(5.3).add(0.21)).depth(int(coreL.add(0.5))).grad(dq1.mul(5.3), dq2.mul(5.3)).b.sub(0.5);        // the photograph has 0.33 mm pixels: its own finer octave carries the close-up
    const fine2 = n3(p, 160).a.sub(0.5);
    const tint = select(longBone.or(tissue.equal(int(TI.marrow)).and(kind.lessThan(8.5))), vec3(0.96, 0.78, 0.60), select(spongy, select(kind.greaterThan(8.5), vec3(0.80, 0.70, 0.70), vec3(0.88, 0.76, 0.66)), c2.xyz));
    // the tiles are quilted from several photographs: even out the brightness from patch to patch (2 cm mip against the mean of the whole tile)
    const mean = (lv: number) => lum(T.albedo.sample(q).depth(int(coreL.add(0.5))).level(float(lv)).rgb), whole = mean(10).max(0.004).toVar(), even = mix(float(1), whole.div(mean(6).max(0.004)), 0.8).clamp(0.5, 1.8);
    let col: any = mix(core.a.mul(tint).mul(even), core2.a.mul(c3.xyz), deep), h: any = mix(core.n, core2.n, deep);
    col = col.mul(fine.mul(0.9).add(1)).mul(fine2.mul(0.22).add(1)).mul(wob2.r.sub(0.5).mul(0.22).add(1));
    // one man, one colour of meat: the hue is fixed, the photograph gives light, dark and the pale septa
    const isM = tissue.equal(int(TI.muscle)), endOn = smoothstep(0.10, 0.55, abs(dot(ax, nr))), pale = smoothstep(0.40, 0.64, col.y.div(col.x.max(0.01))).mul(mix(float(0.35), float(0.8), endOn)), beef = vec3(0.192, 0.0345, 0.0270).mul(lum(col).div(0.098).clamp(0.45, 1.7).pow(0.65)).mul(t3.z.mul(0.30).add(0.85)); col = select(isM, mix(beef, mix(col, vec3(0.47, 0.27, 0.175), 0.55), pale), col);      // where the fibres lie in the cut the septa would be drawn out into broad bands
    // kidney: a brown-red granular cortex that also runs down between the pyramids; the pyramids darker, purplish, with streaks that converge on the papilla; a dark line of vessels where the two meet
    const cortex = tissue.equal(int(TI.kidney_cortex)), pyramid = tissue.equal(int(TI.kidney_medulla)), rel = lum(core.a).mul(even).div(whole).clamp(0.5, 1.8).toVar(), ray = normalize(p.sub(tableAt(id, 0).xyz.add(tableAt(id, 1).xyz).mul(0.5)).add(vec3(0, 1e-5, 0))).mul(0.024), streak = n3(ray, 150).r.mul(0.60).add(n3(ray.add(0.013), 390).r.mul(0.40));
    col = select(cortex, vec3(0.250, 0.066, 0.046).mul(rel.sub(1).mul(0.45).add(1)).mul(fine2.mul(0.35).add(1)).mul(wob2.r.sub(0.5).mul(0.18).add(1)), select(pyramid, mix(vec3(0.098, 0.0170, 0.0205), vec3(0.205, 0.048, 0.047), smoothstep(0.30, 0.68, streak)).mul(rel.sub(1).mul(0.2).add(1)).mul(smoothstep(0.0001, 0.0008, d0).mul(0.30).add(0.70)), col));
    // lung: dark blood-rich sponge. Vessels and bronchi fan out from the hilum, so they are cut round in the periphery and lengthwise near the root
    const isLung = tissue.equal(int(TI.lung)).and(isFill.not()), hv = p.sub(vec3(select(p.x.greaterThan(0), float(0.052), float(-0.040)), 1.335, -0.016)).toVar(), hr = hv.length().max(0.001).toVar(), hp = hv.div(hr).mul(hr.mul(0.30).add(0.075)).toVar();
    const raw = lum(core.a).mul(even), grain = n3(p, 62).a.sub(0.5).mul(visible(p, 0.0005)).add(n3(p, 27).a.sub(0.5).mul(0.8)), patchy = n3(p.add(0.4), 8).r.sub(0.5), turned = (x: any, k: number) => k ? vec3(dot(x, vec3(0.36, 0.48, -0.80)), dot(x, vec3(-0.80, 0.60, 0)), dot(x, vec3(0.48, 0.64, 0.60))) : vec3(dot(x, vec3(0.60, 0, 0.80)), dot(x, vec3(0.64, 0.60, -0.48)), dot(x, vec3(-0.48, 0.80, 0.36))), pc = p.add(warp.mul(0.9)),
      // blotches of a centimetre. One small tile showed as a square grid from afar: two large ones, turned against each other and against the cut, whose sizes never fit
      blot = n3(turned(pc, 0), 19).toVar(), blot2 = n3(turned(pc, 1), 31.3).toVar(), clump = vec3(blot.r.sub(0.5).add(blot2.r.sub(0.5)).mul(0.95).add(0.5), 0, blot.b.sub(0.5).add(blot2.b.sub(0.5)).mul(0.8).add(0.5)), sponge = float(0.5).add(raw.sub(0.30).mul(0.9)).add(grain.mul(0.95)).add(patchy.mul(0.55)).add(clump.r.sub(0.5).mul(0.75)).add(clump.b.sub(0.5).mul(0.35)).clamp(0, 1).toVar();      // fine air spaces, slow drift from lobule to lobule
    let lungC: any = mix(vec3(0.112, 0.0225, 0.0175), vec3(0.330, 0.100, 0.074), sponge.sub(0.5).mul(0.95).add(0.5).clamp(0, 1)).mul(smoothstep(0.020, 0.105, hr.add(patchy.mul(0.03))).mul(0.62).add(0.50));
    const inLung = smoothstep(0.003, 0.012, d0);
    for (const [f, o, size] of [[15, 0.13, 1], [31, 0.57, 0.8]] as const) {
      const c = n3(hp.add(o).add(warp.mul(0.12)), f).toVar(), hit = c.b.mul(7.13).fract(), t = mix(float(0.40), float(0.80), hit.mul(0.75).add(smoothstep(0.03, 0.11, hr).mul(0.35))), in1 = smoothstep(t, t.add(0.03), c.g).mul(inLung).toVar(), in2 = smoothstep(t.add(0.09 / size), t.add(0.09 / size + 0.03), c.g).mul(inLung), bron = c.b.greaterThan(0.68);
      lungC = mix(mix(lungC, select(bron, vec3(0.60, 0.42, 0.34), vec3(0.34, 0.14, 0.11)), in1), select(bron, vec3(0.022, 0.008, 0.007), vec3(0.060, 0.0065, 0.0075)), in2);
    }
    col = select(isLung, lungC.mul(fine.mul(0.3).add(1)), col);
    // fat: creamy, almost even, with a few fine wavering septa that carry small vessels; the eye finds lobules only close up
    const fatty = isEnv.or(tissue.equal(int(TI.fat))), fw = p.add(n3(p, 23).xyz.sub(0.5).mul(0.006)).add(warp.mul(0.5)), cell = n3(fw, 13).toVar(), cell2 = n3(fw.add(0.37), 31).toVar();
    const gate = smoothstep(0.40, 0.62, n3(p.add(0.11), 7).r), septum = smoothstep(0.050, 0.0, cell.g).mul(gate).add(smoothstep(0.05, 0.0, cell2.g).mul(0.22)).clamp(0, 1);
    const lob = col.mul(mix(vec3(0.98, 0.94, 0.86), vec3(1.03, 1.03, 1.06), cell.b.mul(0.6).add(cell2.b.mul(0.4)))).mul(smoothstep(0, 0.25, cell2.g).mul(0.06).add(0.95));
    // cloudy yellow lobules; between them the fat thins out to peach-coloured, translucent bands, as in the photographs
    const peach = smoothstep(0.36, 0.66, n3(p.add(0.23), 6).r.mul(0.55).add(n3(fw.add(0.61), 17).r.mul(0.45))), band = smoothstep(0.24, 0.0, cell.g).mul(0.62).add(smoothstep(0.22, 0.0, cell2.g).mul(0.34)).mul(n3(p.add(0.7), 11).r.mul(0.9).add(0.45)).clamp(0, 1);
    const cream = mix(mix(vec3(0.775, 0.570, 0.310), vec3(0.715, 0.455, 0.280), peach), vec3(0.58, 0.300, 0.195), band.mul(0.62)).mul(lum(lob).div(0.55).clamp(0.80, 1.25));
    col = select(fatty, mix(cream, vec3(0.50, 0.20, 0.12), septum.mul(0.55)), col);
    // intervertebral disc: rings of annulus round a glassy nucleus
    const disc = kind.greaterThan(5.5).and(kind.lessThan(6.5)), ring = n3(vec3(d0.mul(9).add(wob2.r.mul(0.05)), wob2.b.mul(0.03), 0.4), 9).r, annulus = smoothstep(0.0135, 0.0085, d0.add(wob2.r.mul(0.004)));
    col = select(disc, mix(vec3(0.62, 0.52, 0.38), mix(vec3(0.70, 0.57, 0.40), vec3(0.80, 0.71, 0.55), smoothstep(0.35, 0.65, ring)), annulus).mul(wob.r.sub(0.5).mul(0.2).add(1)), col);
    col = select(isCsf, vec3(0.38, 0.262, 0.215).mul(wob2.r.mul(0.5).add(0.75)), col);
    // urine and bile are clear: along the wall the lining shines through them, further in they get darker, for one looks into depth
    const deepSac = smoothstep(0.003, 0.024, d0.add(wob2.b.sub(0.5).mul(0.004))).toVar(), urine = mix(mix(vec3(0.63, 0.385, 0.215), vec3(0.52, 0.345, 0.105), smoothstep(0.0, 0.42, deepSac)), vec3(0.430, 0.232, 0.050), smoothstep(0.35, 1.0, deepSac)).toVar();
    const slime = T.albedo.sample(q.mul(1.3)).depth(int(LI.chyme)).grad(dq1.mul(1.3), dq2.mul(1.3)).rgb; const far = kind.sub(0.06).div(0.40).clamp(0, 1).toVar(), firm = smoothstep(0.55, 0.92, far).toVar(), grit = lum(slime).div(whole).clamp(0.55, 1.7), clod = n3(p.add(warp.mul(0.35)), 15).toVar(), fleck = smoothstep(0.60, 0.80, n3(p.add(warp.mul(0.2)), 41).a).mul(firm.mul(0.4).add(0.1));
    const stained = mix(mix(vec3(0.380, 0.270, 0.105), vec3(0.345, 0.245, 0.095), smoothstep(0, 0.2, far)), vec3(0.245, 0.172, 0.062), smoothstep(0.2, 0.42, far)), brown = mix(vec3(0.200, 0.122, 0.043), vec3(0.112, 0.057, 0.026), smoothstep(0.50, 0.95, far)), fed = mix(stained, vec3(0.52, 0.40, 0.19), U.small.mul(smoothstep(0.45, 0.05, far)).mul(0.6));
    const stool = mix(fed, brown, smoothstep(0.42, 0.56, far)).mul(mix(float(1), grit, firm.mul(0.45).add(0.12))).mul(wob2.r.sub(0.5).mul(0.30).add(1)).mul(smoothstep(0.0, 0.34, clod.g).mul(0.26).add(0.74).oneMinus().mul(firm).oneMinus()).mul(clod.b.sub(0.5).mul(firm).mul(0.35).add(1)), held = mix(stool, stool.mul(1.5).add(vec3(0.05, 0.035, 0.010)), fleck);
    col = select(gutLumen, mix(vec3(0.42, 0.13, 0.10), mix(held.mul(0.6).add(vec3(0.17, 0.075, 0.035)), held, smoothstep(0.0025, 0.0055, d0)), smoothstep(0.0010, 0.0026, d0)), select(fluid, urine, col));
    const sac = select(tissue.equal(int(TI.bladder)), float(1), select(tissue.equal(int(TI.gallbladder)), float(2), float(0))).toVar(); col = select(sac.greaterThan(1.5), mix(vec3(0.155, 0.150, 0.034), vec3(0.052, 0.070, 0.012), deepSac), select(sac.greaterThan(0.5), urine, col));
    const lumps = n3(p, 26), froth = smoothstep(0.0045, 0.0, U.level.sub(p.y).abs()), thin = vec3(0.520, 0.405, 0.215).mul(mix(float(1), grit, 0.10)).mul(wob2.r.sub(0.5).mul(0.22).add(1)).mul(fleck.mul(0.35).add(1)), mash = p.add(n3(p, 64).xyz.sub(0.5).mul(0.0022)), corn = n3(mash, 30), crumb = n3(mash.add(0.4), 66), eaten = mix(thin.mul(0.84), U.eaten.xyz.mul(vec3(1, 0.90, 0.70)).mul(corn.b.mul(0.26).add(0.84)).mul(crumb.b.mul(0.14).add(0.92)), smoothstep(0.02, 0.42, corn.g).mul(smoothstep(0.30, 0.62, corn.b.mul(0.5).add(lumps.b.mul(0.5)))).mul(0.62).add(smoothstep(0.0, 0.40, crumb.g).mul(0.22)).add(0.08)), chyme = mix(mix(thin, eaten, smoothstep(0.0, 0.7, U.eaten.w.add(lumps.b.sub(0.5).mul(0.5).mul(smoothstep(0, 0.1, U.eaten.w))))), vec3(0.70, 0.60, 0.42), froth.mul(wob.r.mul(0.6).add(0.25)));
    const gastric = gutLumen.and(kind.greaterThan(9.5)).and(kind.lessThan(10.5)), crest = rugae(p, normalize(tableAt(id, 2).xyz.add(vec3(0, 1e-4, 0))), tableAt(id, 0).xyz.add(tableAt(id, 1).xyz).mul(0.5)), foldT = crest.mul(0.0040).add(0.0026), sw = smoothstep(foldT.sub(0.0004), foldT.add(0.0004), d0);      // the atlas has the stomach as thin films: draw its real 3 to 5 mm wall, thrown into folds
    col = select(gastric, mix(mix(vec3(0.50, 0.155, 0.115), vec3(0.60, 0.30, 0.235), smoothstep(0.0016, 0.0006, d0)).mul(wob.a.sub(0.5).mul(0.3).add(1)), chyme, sw), col);
    const space = airGap.and(isEnv).or(kind.greaterThan(10.5).and(kind.lessThan(11.5)).and(isFill.not())); col = select(space, mix(vec3(0.36, 0.115, 0.095), vec3(0.020, 0.0065, 0.006), smoothstep(0.0002, select(isFill, float(0.0021), float(0.0011)), d0)), col);
    // an upright cut opens windpipe and bronchi like a gutter: the far wall, with its rings of cartilage under the lining
    const gutter = airGap.and(isEnv.not()).and(abs(U.n.y).lessThan(0.5)).toVar(), hoop = smoothstep(0.25, 0.75, sin(p.y.mul(1450).add(wob2.r.mul(2.5))).mul(0.5).add(0.5)).mul(smoothstep(0.0022, 0.0045, d0));
    col = select(gutter, mix(vec3(0.115, 0.032, 0.027), mix(vec3(0.30, 0.105, 0.085), vec3(0.40, 0.205, 0.165), hoop), smoothstep(0.0002, 0.0050, d0)).mul(wob.r.sub(0.5).mul(0.25).add(1)), col);
    // wall / shell
    const isTube = c4.w.greaterThan(0.5).and(c4.w.lessThan(1.5)), art = kind.greaterThan(0.5).and(kind.lessThan(1.5));
    const shaft = min(float(0.0068), radius.mul(0.55)), tw = select(longBone.and(shell.not()), mix(shaft, float(0.0015), end), select(kind.greaterThan(7.5).and(kind.lessThan(8.5)), float(0.0014).add(wob2.r.mul(0.0011)), select(shell.and(c4.w.lessThan(0.5).or(c4.w.greaterThan(2.5)).or(isGut)).or(isGut.and(radius.lessThan(0.008))), float(0.05), c1.w.add(c4.y.mul(radius)).mul(select(tissue.equal(int(TI.small_bowel)), smoothstep(0.35, 0.7, n3(p, 30).r).mul(1.6).add(0.75), float(1)))))).toVar(), aa = mpp.mul(0.7).add(0.00006);
    const lumenGap = info.w.greaterThan(2.5), inWall = smoothstep(tw.add(aa), tw.sub(aa), d).mul(select(tw.greaterThan(0.00002).and(lumenGap.not()).and(space.not()), float(1), float(0))), isBone = tissue.equal(int(8));
    const haversian = n3(p, 75).a.sub(0.5).mul(0.10).add(n3(p, 22).a.sub(0.5).mul(0.06)).add(1);
    const wallC = select(isBone, vec3(0.88, 0.80, 0.665).mul(haversian).mul(wob2.r.mul(0.16).add(0.92)), wallS.a.mul(c1.xyz).mul(wob.a.sub(0.5).mul(0.3).add(1)));
    // blood in vessels and chambers
    const tw2 = tw.add(0.00005), lumen = smoothstep(tw2.sub(aa), tw2.add(aa), d), blood = mix(vec3(0.046, 0.0040, 0.0060), vec3(0.170, 0.0085, 0.0075), select(select(pool, info.w.lessThan(3.5), art), G.spo2, G.spo2.sub(0.80).max(0))).mul(wob2.r.mul(0.3).add(0.85));
    const filled = select(pool, float(1), select(isTube, lumen, float(0))).toVar();
    col = mix(col, wallC, inWall); col = mix(col, blood, filled);
    const rimT = c0.w.mul(wob.g.mul(1.6).add(0.55)), inRim = smoothstep(rimT.add(aa), rimT.sub(aa).max(0), d).mul(select(c0.w.greaterThan(0.00001).and(lumenGap.not()).and(space.not()), float(1), float(0)));
    col = mix(col, c0.xyz.mul(wob.a.sub(0.5).mul(0.4).add(1)), inRim.mul(smoothstep(0.30, 0.62, wob2.r.mul(0.6).add(wob.r.mul(0.4))).mul(0.75).add(0.15)));
    // skin at the outer edge of the envelope: horny layer, dermis with its paler deep weave, then fat
    const derm = float(0.00165).mul(wob2.r.mul(0.7).add(0.65)), inDerm = smoothstep(derm.add(0.0002), derm.sub(0.0002), dOut).mul(select(isEnv, float(1), float(0))), inEpi = smoothstep(0.00020, 0.00010, dOut0).mul(select(isEnv, float(1), float(0)));
    const dermC = mix(vec3(0.66, 0.44, 0.36), vec3(0.80, 0.64, 0.53), smoothstep(0.0002, 0.0012, dOut)).mul(wob.a.sub(0.5).mul(0.35).add(1)).mul(streakless(p));
    col = mix(mix(col, dermC, inDerm), vec3(0.36, 0.20, 0.13), inEpi);
    col = blooded(col, m.st!.perfusion, select(isBone.or(isEnv), float(0.3), float(1)));
    const meal = foodIn(this.capTex, col, P, wob, n3(p, 34)); col = meal.col;
    const away = vec2(dt(2.5, 0).x.sub(dt(-2.5, 0).x), dt(0, 2.5).x.sub(dt(0, -2.5).x)), edgeDir = U.ua.mul(away.x).sub(U.va.mul(away.y)).div(away.length().max(0.6)), roll = smoothstep(0.0012, 0.0, d0).mul(0.22);
    // open airways and gas-filled gut let you look on into the lumen
    const hollow = select(c4.w.greaterThan(1.5).and(c4.w.lessThan(2.5)).and(sac.lessThan(0.5)), d.greaterThan(tw2), select(c4.w.greaterThan(2.5), d.greaterThan(tw2).and(n3(p, 6.5).r.add(dot(edgeDir, vec3(0, -1, -0.6)).mul(0.11)).greaterThan(0.535)), d.lessThan(-1))).and(info.w.lessThan(1.5)).or(airGap.and(isEnv.not()).and(gutter.not())).or(gastric.and(sw.greaterThan(0.5)).and(p.y.greaterThan(U.level)));      // the gas bubble sits above the fluid level
    (m as any).colorNode = overlayColor(col.clamp(0.003, 0.94), { st: m.st, p });          // beside a photograph (arms, a limb that lay differently) the model's own cut face shows in full
    // relief: photograph gradient in the plane, soft roll-off at edges, blood stands slightly below its vessel wall
    const e1 = select(fibre, a1, ur), e2 = select(fibre, a2, vr), g = vec2(h.x.sub(0.5), h.y.sub(0.5)).mul(abs(c5.w)).mul(0.30).mul(select(gutLumen, firm.mul(0.45).add(0.08), float(1))).mul(max(inWall, max(filled, max(inRim, inDerm))).mul(0.85).oneMinus());
    const Mt = (v: any) => normalize(vec3(dot(this.col(b, 0), v), dot(this.col(b, 1), v), dot(this.col(b, 2), v)));
    const near1 = visible(p, 0.0006).toVar(), sheen = smooth2(dot(p, ur).mul(13), dot(p, vr).mul(13), t3.z.mul(0.7).add(0.1)).toVar(), nl = normalize(nr.sub(e1.mul(g.x)).sub(e2.mul(g.y)).add(ur.mul(wob.r.sub(0.5).mul(0.10).mul(near1))).add(vr.mul(wob.b.sub(0.5).mul(0.06).mul(near1))));
    const facing = select(frontFacing, float(1), float(1)), nw = normalize(Mt(nl).sub(edgeDir.mul(roll.mul(select(isTube, float(-1), float(1))))));
    (m as any).normalNode = transformDirection(nw.mul(facing), cameraViewMatrix);
    (m as any).roughnessNode = mix(c5.y.add(h.z.sub(0.5).mul(-0.2)), float(0.10), max(max(filled, meal.wet.mul(0.6)), select(isCsf.or(fluid).or(gastric).or(gutLumen.and(firm.lessThan(0.2))).or(sac.greaterThan(0.5).and(inWall.lessThan(0.5))), float(1), float(0)))).clamp(0.05, 1); m.ior = 1.42; (m as any).metalnessNode = float(0);
    (m as any).clearcoatNode = mix(select(isBone, float(0.15), float(0.32)), float(0.9), filled).mul(W.wetness).mul(U.photo.oneMinus()); (m as any).clearcoatRoughnessNode = mix(float(0.24).add(wob.r.mul(0.2)), float(0.06), filled);
    (m as any).clearcoatNormalNode = transformDirection(normalize(mix(nw, U.n, 0.35).add(U.ua.mul(sheen.x.sub(0.5).mul(0.24))).add(U.va.mul(sheen.w.sub(0.5).mul(0.16)))), cameraViewMatrix);
    m.scatterMm = c5.z;
    // the picture on the face moves with the bones under it, the face itself stands still: without this the temporal filter smears it while he breathes
    { const S = (k: number) => dot(this.bone(4 + k, b), vec4(P, 1)), a = U.vp.mul(vec4(P, 1)), z = U.vq.mul(vec4(S(0), S(1), S(2), 1)); m.motionNode = a.xy.div(a.w).sub(z.xy.div(z.w)); }
    const inWin = tx.x.greaterThanEqual(0).and(tx.y.greaterThanEqual(0)).and(tx.x.lessThan(U.size)).and(tx.y.lessThan(U.size));
    // with the skin taken off, the dermis goes too: only what lies deeper than it stays
    const flayed = isEnv.and(U.skinOff.greaterThan(0.5)).and(dOut0.lessThan(0.0021));
    const seen: any = inWin.and(info.x.greaterThan(0.5)).and(hollow.not().or(meal.on.greaterThan(0.5))).and(flayed.not()); m.setMask(seen.context({ uniformFlow: true }));
    m.name = 'tissue cap'; return flatten(m);
  }
  private bone = (i: any, b: any) => this.capTex.load(ivec2(i, int(b).add(BONE_ROW)));
  private col = (b: any, i: number) => this.bone(i, b).xyz;
  /** 0 at mid-shaft, 1 at the ends of a structure along its own axis */
  private axial(id: any, P: any) { const a = tableAt(id, 0).xyz, b = tableAt(id, 1).xyz, ax = normalize(tableAt(id, 2).xyz), e = b.sub(a).mul(0.5); return abs(dot(P.sub(a.add(b).mul(0.5)), ax)).div(max(dot(abs(ax), e), 0.001)); }

  /* ----------------------------------------------------------------- per frame */
  set(plane: 'axial' | 'coronal' | 'sagittal' | 'free' | null, offset?: number, normal?: [number, number, number]) {
    if (plane && !this.active) this.front = null;      // the body stays whole until the first face is ready
    this.active = !!plane; this.dirty = true; if (!plane) return;
    const N = { axial: [0, 1, 0], coronal: [0, 0, 1], sagittal: [1, 0, 0], free: normal ?? [0, 1, 0] }[plane] as [number, number, number];
    this.n.set(...N).normalize(); this.d = offset ?? (plane === 'axial' ? 1.3 : 0);
    // u to the picture's right, v up, u x v = n. Axial matches the photographs: anterior at the bottom, his left on the right
    const n = this.n; if (Math.abs(n.y) > 0.92) this.vAxis.set(0, 0, -Math.sign(n.y)); else this.vAxis.set(0, 1, 0);
    this.uAxis.crossVectors(this.vAxis, n).normalize(); this.vAxis.crossVectors(n, this.uAxis).normalize();
    this.rest.set(this.uAxis.x, this.vAxis.x, n.x, 0, this.uAxis.y, this.vAxis.y, n.y, 0, this.uAxis.z, this.vAxis.z, n.z, 0, 0, 0, 0, 1); this.d0 = this.d;
  }
  /** The plane belongs to the body, not to the room: when he turns, bends or lies down, it goes with the chest (the seventh thoracic vertebra), or with the head or the pelvis where it cuts those. */
  private rest = new THREE.Matrix4(); private d0 = 0; private carry = new THREE.Matrix4();
  private anchor(cam: THREE.PerspectiveCamera) {
    const m = this.ctx.services.body?.state.boneMatrices, e = this.rest.elements, n0 = new THREE.Vector3(e[8], e[9], e[10]), p = n0.clone().multiplyScalar(this.d0), at = this.probes ?? this.findProbes(); if (at[2][0] >= 0) this.probes = at; this.carry.identity();
    // astra-atlas leaves out structures far from the plane; both must mean the same plane, so this waits until it reads the live one
    if (m && !this.photo && this.ctx.scene.userData.sectionFollows && at[2][0] >= 0) {
      const of = (k: number) => { const M = new THREE.Matrix4().fromArray(m, Math.max(0, at[k][0]) * 16), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3(); M.decompose(t, q, s); return { q, M }; }, sm = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep((x - a) / (b - a), 0, 1);
      const chest = of(2), level = Math.abs(n0.y) > 0.92; let k = 2, w = 0; const c = new THREE.Vector3(0, 1.3, 0);
      if (level) { const y = this.d0 * Math.sign(n0.y); if (y > 1.46) { k = 0; w = sm(1.46, 1.54, y); } else if (y < 1.12) { k = 1; w = sm(0, 1, (1.12 - y) / 0.08); } c.y = y; }
      else { const o = cam.getWorldPosition(new THREE.Vector3()), f = cam.getWorldDirection(new THREE.Vector3()), h = new THREE.Vector3(0, at[0][2], at[0][3]); if (at[0][0] >= 0) { const H = h.applyMatrix4(of(0).M).sub(o), t = H.dot(f); if (t > 0) { const see = t * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2), off = H.addScaledVector(f, -t).length(); k = 0; w = sm(0.30, 0.18, see) * sm(0.16, 0.09, off); if (w > 0) c.set(0, at[0][2], at[0][3]); } } }
      if (w > 0 && at[k][0] >= 0) { const b = of(k), q = chest.q.clone().slerp(b.q, w), to = c.clone().applyMatrix4(chest.M).lerp(c.clone().applyMatrix4(b.M), w); this.carry.makeRotationFromQuaternion(q); this.carry.setPosition(to.sub(c.clone().applyQuaternion(q))); } else this.carry.compose(new THREE.Vector3().setFromMatrixPosition(chest.M), chest.q, new THREE.Vector3(1, 1, 1));
    }
    this.uAxis.set(e[0], e[1], e[2]).transformDirection(this.carry); this.vAxis.set(e[4], e[5], e[6]).transformDirection(this.carry); this.n.copy(n0).transformDirection(this.carry); this.d = this.n.dot(p.applyMatrix4(this.carry));
  }
  /** With whole skin round the body, the cut face and the outer body tell the whole story. Only hollow organs are still drawn, because you look into them. Everything else would cost time and poke through the skin. */
  private covered = new Map<THREE.Object3D, number>();
  private cover(on: boolean) {
    if (!on) { if (this.covered.size) { for (const [o, mask] of this.covered) o.layers.mask = mask; this.covered.clear(); } return; }
    const top = this.rest.elements[9] > 0.92 ? this.d0 : 1.7, keep = top > 1.42 ? OPEN_HEAD : OPEN;
    for (const { src, env } of this.twins) { if (env) continue; const hide = !keep.has((src.userData.chunk as any)?.tissueClass), was = this.covered.get(src); if (hide && was === undefined) { this.covered.set(src, src.layers.mask); src.layers.mask = 0; } else if (!hide && was !== undefined) { src.layers.mask = was; this.covered.delete(src); } }
  }
  private sync() {
    const known = new Set(this.twins.map((t) => t.src));
    this.ctx.scene.traverse((o: any) => {
      if (!o.isSkinnedMesh || known.has(o)) return; const env = !!o.userData.envelope, chunk = o.userData.chunk; if (!env && !(chunk && o.name.startsWith('anatomy/')) ) return;
      if (chunk && (chunk.tissueClass === 'skin' || chunk.tissueClass === 'hair' || chunk.tissueClass === 'nail')) return;
      const twin = new THREE.SkinnedMesh(o.geometry, env ? this.M.env : this.M.par); twin.bind(o.skeleton, new THREE.Matrix4()); twin.frustumCulled = false; this.scene.add(twin); this.twins.push({ src: o, twin, env }); this.dirty = true;
    });
  }
  /** The part of the plane the camera can see, snapped so it does not swim. */
  private window(cam: THREE.PerspectiveCamera) {
    const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity], v = new THREE.Vector3(), base = this.n.clone().multiplyScalar(this.d);
    for (const x of [-0.52, 0.52]) for (const y of [-0.02, 1.78]) for (const z of [-0.26, 0.30]) { v.set(x, y, z).applyMatrix4(this.carry); const a = v.dot(this.uAxis), b = v.dot(this.vAxis); lo[0] = Math.min(lo[0], a); hi[0] = Math.max(hi[0], a); lo[1] = Math.min(lo[1], b); hi[1] = Math.max(hi[1], b); }
    const l2 = [Infinity, Infinity], h2 = [-Infinity, -Infinity], add = (a: number, b: number) => { l2[0] = Math.min(l2[0], a); h2[0] = Math.max(h2[0], a); l2[1] = Math.min(l2[1], b); h2[1] = Math.max(h2[1], b); };
    const ray = new THREE.Vector3(), o = cam.getWorldPosition(new THREE.Vector3()); let miss = false;
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) { ray.set(i / 4 - 1, j / 4 - 1, 0.5).unproject(cam).sub(o).normalize(); const t = (this.d - o.dot(this.n)) / ray.dot(this.n); if (!(t > 0) || t > 30) { miss = true; continue; } v.copy(o).addScaledVector(ray, t); add(v.dot(this.uAxis), v.dot(this.vAxis)); }
    if (miss) for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) { const a = lo[0] + (hi[0] - lo[0]) * i / 24, b = lo[1] + (hi[1] - lo[1]) * j / 24; v.copy(base).addScaledVector(this.uAxis, a).addScaledVector(this.vAxis, b).project(cam); if (Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && v.z < 1) { add(a - 0.05, b - 0.05); add(a + 0.05, b + 0.05); } }
    if (l2[0] > h2[0]) return null;
    for (let k = 0; k < 2; k++) { l2[k] = Math.max(l2[k], lo[k]); h2[k] = Math.min(h2[k], hi[k]); if (h2[k] <= l2[k]) return null; }
    const w = Math.max(h2[0] - l2[0], h2[1] - l2[1]) * 1.08 + 0.012, s = Math.pow(2, Math.ceil(Math.log2(w) * 6) / 6), g = s / 32, cx = Math.round((l2[0] + h2[0]) / 2 / g) * g, cy = Math.round((l2[1] + h2[1]) / 2 / g) * g;
    return [cx - s / 2, cy - s / 2, s, s];
  }
  /** What is taken away and the face that closes the cut always belong to the same map. A new plane needs three to five frames for its map; until then the last one stays (or the whole body, before the first cut), so nothing ever gapes and no frame has to do all the work. */
  update(cam: THREE.PerspectiveCamera) {
    this.U.vq.value.copy(this.U.vp.value); this.U.vp.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse.copy(cam.matrixWorld).invert());
    this.step(cam); if (!this.active) return; const C = this.C, own = !!this.front && this.quad.visible, n = own ? C.n.value : this.n;
    this.arms(); G.section.value.set(n.x, n.y, n.z, -(own ? C.d.value : this.d)); G.sectionOn.value = own || this.unseen ? 1 : 0;
  }
  /** the plane lies outside the picture */
  private unseen = false; private queued = false; private settle = 0;
  private step(cam: THREE.PerspectiveCamera) {
    if (this.active) this.anchor(cam); const live = (this.ctx.scene.userData.sectionPlane ??= { active: false, n: [0, 1, 0], d: 0 }); live.active = this.active; live.n[0] = this.n.x; live.n[1] = this.n.y; live.n[2] = this.n.z; live.d = this.d;
    this.picture.update(this.active && this.photo, this.n, this.d); this.U.photo.value = this.photo && this.picture.mesh.visible ? 1 : 0; const show = this.active && !!this.table.tex, on = this.active ? 1 : 0; this.lamp.intensity += (on * 2.1 - this.lamp.intensity) * 0.2;
    if (on) { const c0 = cam.getWorldPosition(new THREE.Vector3()), t0 = this.n.clone().multiplyScalar(this.d); this.lamp.position.copy(this.n).multiplyScalar(this.n.dot(c0.clone().sub(t0)) < 0 ? -1.6 : 1.6).addScaledVector(this.uAxis, -0.85).addScaledVector(this.vAxis, 0.7); this.lamp.target.position.set(0, 0, 0); }
    if (!this.active || !this.table.tex) { W.meal.value = 0; this.quad.visible = false; this.cover(false); if (this.sets.fine && performance.now() - this.lastT > 10000) { this.release('fine'); this.lastPlane = ''; } return; }
    if (!this.mats) { this.mats = true; this.build(); this.ctx.scene.add(this.quad); }
    this.sync(); cam.updateMatrixWorld(); updateFood(this.ctx, this.capTex.value); const inside = stomachContents(this.ctx); this.U.eaten.value.set(...inside.colour, inside.share); this.U.small.value = inside.small; this.U.full.value = inside.ml > 130 ? 1 : 0; this.U.gut.value = this.ctx.services.anatomy?.byKey('mucosa_of_stomach')?.id ?? 0; { const q = this.ctx.services.anatomy?.byKey('mucosa_of_stomach')?.bbox; if (q) { W.mealAt.value.set((q[0] + q[3]) / 2, (q[1] + q[4]) / 2, (q[2] + q[5]) / 2); W.mealR.value.set((q[3] - q[0]) * 0.65 + 0.015, (q[4] - q[1]) * 0.65 + 0.015, (q[5] - q[2]) * 0.65 + 0.015); } W.meal.value = this.active && inside.ml > 130 ? 1 : 0; } this.U.level.value = 1.118 + 0.087 * Math.min(1, Math.sqrt(inside.ml / 900));      // fluid level in the standing stomach
    const w = this.window(cam); this.unseen = !w; this.quad.visible = show && !!w && !!this.front; if (!w) return;
    const U = this.U, r = this.ctx.renderer, bones = this.bones(), vis = (this.ctx.services.anatomy?.state as any)?.version ?? 0, env = this.twins.find((t) => t.env); 
    const fatId = this.ctx.services.anatomy?.byKey('subcutaneous_fat')?.id, fatOn = !!fatId && this.ctx.services.anatomy!.state.get(fatId).opacity > 0.4, skinOn = !!env && env.src.visible && !!env.src.parent;
    const an = this.ctx.services.anatomy, skinId = an?.byKey('skin')?.id; this.cover(skinOn && !!skinId && an!.state.get(skinId).opacity > 0.98 && !this.ctx.services.body?.wounds.length);
    U.envOn.value = env && (skinOn || fatOn) ? 1 : 0; U.skinOff.value = skinOn ? 0 : 1;
    const plane = [w.map((x) => x.toFixed(6)), this.rest.elements.map((x) => +x.toFixed(5)), this.d0.toFixed(5)].join('|'), look = [U.envOn.value, vis, this.twins.map((t) => (t.src.visible ? 1 : 0)).join('')].join('|');
    const jump = plane !== this.lastPlane, change = jump || look !== this.lastLook || bones || this.dirty; if (jump) { this.still = 0; if (!this.queued) { this.queued = true; const C = this.C; if (this.front && (Math.abs(this.d - C.d.value) > 0.02 || this.n.dot(C.n.value) < 0.999)) this.settle = 1; /* astra-atlas reads a plane far from the last one before the next frame */ } } else this.still++;
    if (change) this.stale = true; if (!this.stale && !this.job && this.fineDone && !this.queued) return;                              // nothing moved
    this.lastPlane = plane; this.lastLook = look; this.dirty = false;
    // the very first cut before everything is prepared: say so, let the words appear, then work in small steps
    if (!this.front && !this.rehearsed) { if (this.hold < 0) { this.hold = 3; this.ctx.emit('toast', { text: 'Preparing the first section' }); } if (this.hold > 0) { this.hold--; this.stale = true; this.queued = true; this.lastPlane = ''; return; } }
    const begin = (k: 'fast' | 'fine') => this.start(k, w, false, this.front || this.rehearsed ? 500000 : 1);
    const now = performance.now(), dt = now - this.lastT; this.lastT = now;
    if (this.queued) {      // a quick map of the old plane may finish: a plane that is being dragged would otherwise never get one
      if (this.job && this.slow) this.job = null; this.fineDone = false; if (this.settle > 0) { this.settle--; if (!this.job) return; }
      if (!this.job) { this.queued = false; this.slow = false; this.job = begin('fast'); }
    }
    // the refresh takes what the frame has left. Two late frames in a row mean too much: remember that amount as a roof and come back to it only slowly, or every third frame would be dropped finding it again
    if (dt < 200) this.budget = this.pace(dt);
    // a body on the move gets small maps, each finished within about four frames, so the cut stays with the skin; one that only breathes gets the fine map at leisure
    const moving = this.drift(this.mapBones) > (this.job && this.slow ? 0.006 : 0.004); if (moving && this.job && this.slow) this.job = null;
    // the fine set takes 400 MB: one picture of it per frame, or its first use would stop everything
    if (!this.job && this.front && this.still >= 3 && !moving && !this.room()) return;
    if (!this.job && this.front && (this.still >= 3 || moving)) { this.slow = !moving; this.job = begin(moving ? 'fast' : 'fine'); }
    if (this.job) this.guarded(() => { const t0 = performance.now(), first = !this.front && !this.rehearsed; for (let b = this.slow ? this.budget : this.front ? Math.max(4, Math.min(6, this.budget)) : first ? 1e9 : 3; b > 0 && !(first && performance.now() - t0 > 14);) { const s = this.job!.next(); if (s.done) { this.job = null; this.fineDone = this.slow; this.quad.visible = true; break; } b -= s.value; } });
  }
  /** sets everything up for one map; `all` draws every structure, one at a time */
  private hold = -1; private rays = u(8);
  private start(k: 'fast' | 'fine', w: number[], all = false, grain = all ? 1 : 500000) {
      const U = this.U, m = this.maps(k); this.stale = false; this.mapBones = this.lastBones ?? null;
      U.n.value.copy(this.n); U.d.value = this.d; U.ua.value.copy(this.uAxis); U.va.value.copy(this.vAxis); U.win.value.set(w[0], w[1], w[2], w[3]); U.size.value = m.N; U.count.value = this.table.count; U.mid.value = Math.round(this.table.count / 2); U.skinId.value = this.ctx.services.anatomy?.byKey('skin')?.id ?? 0; U.roots.value.set(this.ctx.services.anatomy?.byKey('ascending_aorta')?.id ?? 0, this.ctx.services.anatomy?.byKey('pulmonary_trunk')?.id ?? 0); U.nose.value = this.ctx.services.anatomy?.byKey('mucosa_of_nasal_cavity')?.id ?? 0;
      for (const t of this.twins) { t.twin.visible = all || (t.env ? U.envOn.value > 0 : t.src.visible && !!t.src.parent);
        if (t.env) { const g = t.src.geometry; if (!this.ctx.services.body?.wounds.length) this.whole = g; const q = this.whole ?? g; if (t.twin.geometry !== q) t.twin.geometry = q; } }      // the outline of the uncut skin: a slit would leave the body open
      const c = this.cam; c.left = w[0]; c.right = w[0] + w[2]; c.bottom = w[1]; c.top = w[1] + w[3]; c.updateProjectionMatrix();
      c.matrixAutoUpdate = false; c.matrix.makeBasis(this.uAxis, this.vAxis, this.n).setPosition(this.n.clone().multiplyScalar(this.d)); c.matrixWorldNeedsUpdate = true; c.updateMatrixWorld(true);
      return this.passes(m, grain);
  }
  /** One map from start to finish, out of sight and a step per quiet frame, once everything else is prepared. The first use of each mesh costs a few milliseconds of bookkeeping; without this all of it fell into the frame of the first cut. */
  rehearsed = false;
  private async rehearse(w: Warm) {
    const t0 = performance.now(); while (!(w.total > 0 && w.done >= w.total && w.sent)) { if (this.active || performance.now() - t0 > 180000) return; await new Promise((f) => setTimeout(f, 400)); }
    if (this.active || this.front || !this.table.tex) return; this.sync(); let run: Generator<number> | null = null;
    try {
      for (let done = false; !done;) { await w.calm(); if (this.active) return; this.lastT = performance.now(); this.guarded(() => { run ??= this.start('fast', [-0.5, -0.5, 1, 1], true); const t = performance.now(); do done = !!run.next().done; while (!done && performance.now() - t < 4); }); }
      this.front = null; this.lastPlane = ''; this.rehearsed = true;
    } catch (e) { console.warn('[tissue] could not rehearse the cut', e); }
  }
  private made = new WeakSet<object>();
  private room() { const m = this.maps('fine'), rr = this.ctx.renderer as any, next = [m.parity, m.a, ...m.jfa, ...m.out.flatMap((o) => [o.id, o.dist])].find((t) => !this.made.has(t)); if (!next || !rr.initRenderTarget) return true; this.made.add(next); rr.initRenderTarget(next); return false; }
  private roof = 40; private late = 0;
  private pace(dt: number) {
    this.late = dt > 21 ? this.late + 1 : Math.max(0, this.late - 0.25);
    if (this.late >= 2) { this.late = 0; this.roof = Math.max(3, this.budget * 0.8); return Math.max(2.5, this.budget * 0.75); }
    this.roof = Math.min(40, this.roof * 1.002); return dt < 18.5 ? Math.min(this.roof, this.budget * 1.05) : this.budget;
  }
  private slow = true; private lastPlane = ''; private lastLook = ''; private still = 0; private stale = true; private fineDone = false;
  private guarded(f: () => void) {
    const r = this.ctx.renderer, prev = r.getRenderTarget(), mrt = r.getMRT(), cc = r.getClearColor(new THREE.Color() as any).clone(), ca = r.getClearAlpha(), ac = r.autoClear, sh = r.shadowMap.enabled; r.setMRT(null); r.setClearColor(0x000000, 0); r.autoClear = true; r.shadowMap.enabled = false;
    try { f(); } finally { r.shadowMap.enabled = sh; r.setRenderTarget(prev); r.setMRT(mrt); r.setClearColor(cc, ca); r.autoClear = ac; }
  }
  /** One map, start to finish. Every `yield` is a good place to stop for this frame; it carries the cost of the work just done, in full-screen passes. */
  private *passes(m: Maps, grain = 500000): Generator<number> {
    const made = this.mapBones;
    const r = this.ctx.renderer, U = this.U, T = this.TX, N = m.N, mpp = U.win.value.z / N, back = m.out.find((o) => o !== this.front)!, quick = N <= Sections.FAST, W4 = (N / 2048) ** 2;
    T.p0.value = m.parity.textures[0]; T.p1.value = m.parity.textures[1];
    // the meshes, a few hundred thousand triangles at a time; each one is drawn whole, so its own count stays right even if he breathes in between
    const all = this.twins.map((t) => t.twin).filter((t) => t.visible); for (const t of all) t.visible = false; let first = true, sum = 0, batch: THREE.Mesh[] = [];
    const draw = () => { for (const t of batch) t.visible = true; r.autoClear = first; r.setRenderTarget(m.parity); r.render(this.scene, this.cam); r.autoClear = true; for (const t of batch) t.visible = false; first = false; batch = []; const c = sum / 250000; sum = 0; return c + 0.5; };
    for (const t of all) { const g = t.geometry, n = Math.min(g.index?.count ?? 0, g.drawRange.count) / 3; if (sum && sum + n > grain) yield draw(); batch.push(t); sum += n; } if (batch.length || first) yield draw();
    const pass = (mt: THREE.NodeMaterial, t: THREE.RenderTarget) => { t.scissorTest = false; r.setRenderTarget(t); this.qm.material = mt; this.qm.render(r); }, steps = (reach: number) => { const o: number[] = []; for (let s = Math.min(N / 2, Math.pow(2, Math.ceil(Math.log2(Math.max(2, reach / mpp))))); s >= 1; s = Math.floor(s / 2)) o.push(s); return o; };
    // the judging passes cost several times as much as the others: on the fine map they are done in strips, one after the other
    const heavy = function* (mt: THREE.NodeMaterial, t: THREE.RenderTarget, cost: number): Generator<number> { const n = quick ? 1 : 4, h = N / n; for (let i = 0; i < n; i++) { t.scissor.set(0, i * h, N, h); t.scissorTest = n > 1; r.autoClear = false; r.setRenderTarget(t); self.qm.material = mt; self.qm.render(r); r.autoClear = true; t.scissorTest = false; if (i < n - 1) yield W4 * cost / n; } }, self = this;
    let [a, b] = m.jfa; const flood = function* (seed: THREE.NodeMaterial, grow: THREE.NodeMaterial, reach: number): Generator<number> { pass(seed, a); yield W4; for (const s of steps(reach)) { U.step.value = s; T.j.value = a.texture; pass(grow, b); [a, b] = [b, a]; yield W4; } T.j.value = a.texture; };
    pass(this.M.resolve, m.a); yield W4;
    T.id.value = m.a.texture; yield* flood(this.M.seed, this.M.flood, 0.04); T.id.value = m.a.texture; yield* heavy(this.M.lumen, back.id, 6); yield W4 * 1.5; {      // votes over 2, 5 and 8 millimetres, then 2 again for clean borders; an even number of passes ends in back.id
      let from = back.id, to = m.a; for (const reach of quick ? [0.003, 0.007] : [0.002, 0.005, 0.008, 0.002]) { T.id.value = from.texture; U.step.value = Math.max(2, reach / mpp); yield* heavy(this.M.clean, to, 5); [from, to] = [to, from]; yield W4 * 1.25; }
      T.id.value = from.texture; pass(this.M.mouths, m.a);
    } yield W4;
    let src = m.a, dst = back.id; for (const reach of quick ? [0.026] : [0.026, 0.012]) { T.id.value = src.texture; yield* flood(this.M.seedFill, this.M.floodFill, reach); T.id.value = src.texture; pass(this.M.fill, dst); [src, dst] = [dst, src]; yield W4; }
    if (src !== back.id) { T.id.value = src.texture; pass(this.M.copy, back.id); }
    T.id.value = back.id.texture; yield* flood(this.M.seed, this.M.flood, 0.03); pass(this.M.dist, back.dist);
    // hand over: from now on the cut face shows this map
    const C = this.C, w = U.win.value; T.fin.value = back.id.texture; T.dist.value = back.dist.texture; this.front = back; this.frontBones = made; C.n.value.copy(U.n.value); C.d.value = U.d.value; C.ua.value.copy(U.ua.value); C.va.value.copy(U.va.value); C.win.value.copy(w); C.size.value = N;
    const q = this.quad; q.matrixAutoUpdate = false; q.matrix.makeBasis(C.ua.value.clone().multiplyScalar(w.z), C.va.value.clone().multiplyScalar(w.w), C.n.value).setPosition(C.n.value.clone().multiplyScalar(C.d.value).addScaledVector(C.ua.value, w.x + w.z / 2).addScaledVector(C.va.value, w.y + w.w / 2)); q.matrixWorldNeedsUpdate = true;
  }
  /** Which structure does the cut face show at this world point? 0 for none. */
  async pick(p: THREE.Vector3): Promise<number> {
    if (!this.quad.visible || !this.front) return 0; const w = this.C.win.value, N = this.C.size.value, x = Math.floor((p.dot(this.C.ua.value) - w.x) / w.z * N), y = Math.floor((1 - (p.dot(this.C.va.value) - w.y) / w.w) * N); if (x < 0 || y < 0 || x >= N || y >= N) return 0;
    const d = await this.ctx.renderer.readRenderTargetPixelsAsync(this.front.id, x, y, 1, 1) as unknown as Uint16Array, who = THREE.DataUtils.fromHalfFloat(d[0]) + SHIFT, w3 = THREE.DataUtils.fromHalfFloat(d[3]); return w3 > 1.5 && w3 < 2.5 ? this.ctx.services.anatomy?.byKey('subcutaneous_fat')?.id ?? 0 : Math.round(who);
  }
  /** Uploads inverse bone matrices; true while the body moves */
  /** How far head, chest, pelvis and hands have moved since the bones `ref` were read, in metres. */
  private drift(ref: Float32Array | null) {
    const m = this.ctx.services.body?.state.boneMatrices; if (!m || !ref) return 0; let far = 0; const chest = (this.probes ??= this.findProbes())[2][0];
    for (const [i, x, y, z] of (this.probes ??= this.findProbes())) { if (i < 0) continue; const o = i * 16;
      if (i !== chest && Math.abs(this.n.x * (m[o] * x + m[o + 4] * y + m[o + 8] * z + m[o + 12]) + this.n.y * (m[o + 1] * x + m[o + 5] * y + m[o + 9] * z + m[o + 13]) + this.n.z * (m[o + 2] * x + m[o + 6] * y + m[o + 10] * z + m[o + 14]) - this.d) > 0.14) continue;      // a hand that sways far from the cut does not make the map old
      let q = 0; for (let k = 0; k < 3; k++) q += ((m[o + k] - ref[o + k]) * x + (m[o + 4 + k] - ref[o + 4 + k]) * y + (m[o + 8 + k] - ref[o + 8 + k]) * z + m[o + 12 + k] - ref[o + 12 + k]) ** 2; far = Math.max(far, q); }
    return Math.sqrt(far);
  }
  /** Where each arm crosses the plane now and how far that place has moved since the map on screen was made (both in the plane). The map of a slow, fine pass is up to half a second old, and arms hang loose. */
  private frontBones: Float32Array | null = null; private limb?: { b: number; p: THREE.Vector3 }[][];
  private arms() {
    const m = this.ctx.services.body?.state.boneMatrices, ref = this.frontBones, C = this.C, sk = (this.ctx.services.render as any)?.skeleton as THREE.Skeleton | undefined; if (!m || !ref || !sk) return;
    this.limb ??= ['L', 'R'].map((s) => { const at = ['upperarm_', 'forearm_', 'hand_'].map((n) => { const b = sk.bones.findIndex((x) => x.name === n + s); return { b, p: b < 0 ? new THREE.Vector3() : new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(sk.boneInverses[b]).invert()) }; }); return [...at, { b: at[2].b, p: at[2].p.clone().multiplyScalar(2).sub(at[1].p.clone().lerp(at[2].p, 0.6)) }]; });
    const n = C.n.value as THREE.Vector3, d = C.d.value, M = new THREE.Matrix4(), cross = (q: { b: number; p: THREE.Vector3 }[], src: ArrayLike<number>) => { let a: THREE.Vector3 | null = null; for (const j of q) { const w = j.p.clone().applyMatrix4(M.fromArray(src as any, j.b * 16)); if (a) { const x = n.dot(a) - d, y = n.dot(w) - d; if (x * y < 0) return a.lerp(w, x / (x - y)); } a = w; } return null; };
    this.limb.forEach((q, i) => { const to = (i ? this.U.armR : this.U.armL).value as THREE.Vector4; to.set(9, 9, 0, 0); if (q.some((j) => j.b < 0)) return; const now = cross(q, m), was = now && cross(q, ref); if (!now || !was) return; const s = was.clone().sub(now).negate(); if (s.length() < 0.03) to.set(now.dot(C.ua.value), now.dot(C.va.value), s.dot(C.ua.value), s.dot(C.va.value)); });
  }
  private lastStep: Float32Array | null = null; private stepped = false;
  private probes?: number[][]; private mapBones: Float32Array | null = null;
  private findProbes() { const sk = (this.ctx.services.render as any)?.skeleton as THREE.Skeleton | undefined, at = (n: string) => sk?.bones.findIndex((b) => b.name === n) ?? -1, p = new THREE.Vector3(); return ['head', 'pelvis', 'T7', 'hand_L', 'hand_R', 'foot_L', 'foot_R'].map((n) => { const i = at(n); if (i < 0 && sk) console.warn('[tissue] the cut plane looks for a bone that the rig does not have: ' + n); if (i >= 0) p.setFromMatrixPosition(new THREE.Matrix4().copy(sk!.boneInverses[i]).invert()); return [i, p.x, p.y + (n === 'head' ? 0.12 : 0), p.z]; }); }
  private bones() {
    const m = this.ctx.services.body?.state.boneMatrices; if (!m) return false;
    let moved = !this.lastBones; if (this.lastBones) for (let i = 0; i < m.length; i++) if (Math.abs(m[i] - this.lastBones[i]) > 1e-6) { moved = true; break; }
    if (!moved) { if (this.stepped) { this.stepped = false; const tex = this.capTex.value as THREE.DataTexture, to = tex.image.data as unknown as Float32Array, w = tex.image.width * 4; for (let i = 0; i < BONES; i++) for (let k = 0; k < 12; k++) to[(BONE_ROW + i) * w + 16 + k] = k % 5 ? 0 : 1; tex.needsUpdate = true; } return false; }
    this.lastStep = this.lastBones ?? null; this.stepped = true; this.lastBones = m.slice();
    const n = Math.min(BONES, m.length / 16), tex = this.capTex.value as THREE.DataTexture, to = tex.image.data as unknown as Float32Array, w = tex.image.width * 4;
    const M = new THREE.Matrix4(), O = new THREE.Matrix4(), last = this.lastStep; let off = 0; for (let i = 0; i < n; i++) { if (last) O.fromArray(last, i * 16); M.fromArray(m, i * 16); for (let k = 0; k < 16; k++) off = Math.max(off, Math.abs(M.elements[k] - (k % 5 ? 0 : 1))); M.invert().toArray(to as any, (BONE_ROW + i) * w); const e = last ? O.multiply(M).elements : O.identity().elements; for (let k = 0; k < 3; k++) for (let c = 0; c < 4; c++) to[(BONE_ROW + i) * w + 16 + k * 4 + c] = e[c * 4 + k]; }
    tex.needsUpdate = true; this.U.posed.value = off > 1e-4 ? 1 : 0; return true;
  }
}
/** criss-cross collagen of the dermis */
const streakless = (p: any) => n3(p, 45).r.sub(0.5).mul(0.25).add(1);
