import { fetchAsset } from '@/core/assets';
/**
 * Hair as strands: ribbons that turn to the camera, never thinner than about a pixel (the missing coverage is dithered and resolved by TAA),
 * lit with a fibre model: primary highlight, light through the fibre, coloured second highlight (Marschner lobes in the fitted form of Karis 2016).
 */
import * as THREE from 'three/webgpu';
import { positionGeometry, abs, asin, attribute, cameraPosition, cos, cross, dot, exp, float, fract, length, max, mix, normalLocal, normalize, positionLocal, positionPrevious, positionView, positionViewDirection, positionWorld, property, select, sin, sqrt, transformNormalToView, uniform, uniformArray, varying, vec2, vec3, vec4, int, normalView, cameraViewMatrix, smoothstep, cameraProjectionMatrix, screenSize, bool, modelWorldMatrix, hash, velocity, varyingProperty } from '../tsl';
import type { Ctx } from '../../core/contracts';
import { BodyMaterial, SHADOW_ONLY, fixedStructure, pixelNoise } from '../shared';
import { SkinLighting, blockerDistance } from './lighting';
import type { Face } from './face';
import { restBack, skinHook } from './bones';
import { outline } from './shaved';
import { cavityMask } from '../tissue/wounds';
import { paned } from './pane';

/** the skin's normal at the root, posed with the skin */
const rootN = varyingProperty('vec3', 'vRootN') as any;
const T = property('vec3', 'lhHairT'), SN = property('vec3', 'lhHairN'), ROOT = property('float', 'lhHairRoot'), RND = property('float', 'lhHairRnd'), ABS = property('vec3', 'lhHairAbs'), LOCK = property('float', 'lhHairLock');
const PI = Math.PI;
/** reflected + transmitted light of one fibre for a light direction L (view space) */
const fibre = (L: any, V: any, alpha: any, r0: any, wide: any) => {
  const VoL = dot(V, L), sL = dot(T, L).clamp(-1, 1), sV = dot(T, V).clamp(-1, 1), cd = cos(abs(asin(sV).sub(asin(sL))).mul(0.5)).max(0.05).toVar(), lp = L.sub(T.mul(sL)), vp = V.sub(T.mul(sV)), cp = dot(lp, vp).mul(dot(lp, lp).mul(dot(vp, vp)).add(1e-4).inverseSqrt()).toVar(), chp = sqrt(cp.mul(0.5).add(0.5).clamp(0, 1)).toVar();
  const g = (k: number, x: any) => { const b2 = wide.mul(wide).add(r0.mul(k).pow(2)); return exp(x.mul(x).mul(-0.5).div(b2)).div(sqrt(b2).mul(Math.sqrt(2 * PI))); }, own = fract(RND.mul(19.7)), sh = own.sub(0.5).mul(0.34), s = sL.add(sV).add(sh).add(LOCK.mul(0.16)).toVar(), F = (c: any) => float(1).sub(c).clamp(0, 1).pow(5).mul(0.953).add(0.047);
  const R = g(1, s.add(alpha.mul(2))).mul(own.mul(1.1).add(0.45)).mul(chp.mul(0.25)).mul(F(sqrt(VoL.mul(0.5).add(0.5).clamp(0, 1))));
  const a = float(0.65), h = a.reciprocal().add(1).mul(chp), fT = F(cd.mul(sqrt(float(1).sub(h.mul(h).min(1).mul(0.5))))), Tt = exp(ABS.mul(sqrt(float(1).sub(h.mul(h).mul(0.42).min(0.98))).div(cd)).negate());
  const TT = g(0.6, s.sub(alpha)).mul(fT.oneMinus().pow(2)).mul(exp(cp.mul(-3.65).sub(3.98))), fR = F(cd.mul(0.5)), TRT = g(2, s.sub(alpha.mul(4))).mul(fR.oneMinus().pow(2)).mul(fR).mul(exp(cp.mul(17).sub(16.78)));
  return vec3(1, 0.80, 0.60).mul(R).mul(0.40).add(Tt.mul(TT).mul(0.28)).add(exp(ABS.mul(1.6).div(cd).negate()).mul(TRT)).mul(cd.mul(cd).reciprocal().min(2.2));
};
/** colour of the mass of hair: one dark brown for scalp, brows, lashes and stubble, a little lighter or darker with the pigment of each strand */
const mass = (a: any) => vec3(0.054, 0.0365, 0.0258).mul(exp(a.dot(vec3(1 / 3)).sub(4.2).mul(-0.27)));
class HairLighting extends SkinLighting {
  constructor(private o: { alpha: any; rough: any; shine: any }) { super(false); }
  directRectArea({ lightColor, lightPosition, halfWidth, halfHeight, reflectedLight, lightNode }: any) {
    blockerDistance.assign(0); const lit = vec3(lightColor).toVar(), d = lightPosition.sub(positionView), r2 = dot(d, d), L = d.mul(r2.inverseSqrt()).toVar(), n = normalize(cross(halfWidth, halfHeight)), area = length(halfWidth).mul(length(halfHeight)).mul(4), sa = area.mul(abs(dot(n, L))).div(r2).toVar(), V = positionViewDirection;
    const cl = sqrt(float(1).sub(dot(T, L).pow(2)).max(0)), wrap = dot(SN, L).mul(0.5).add(0.5).clamp(0, 1).toVar(), through = select(blockerDistance.greaterThan(0), exp(blockerDistance.mul(-75)).mul(0.62), float(0)).toVar();                                                       // hair behind hair still passes some light
    const E = lit.mul(sa).toVar(); reflectedLight.directSpecular.addAssign(E.mul(fibre(L, V, this.o.alpha, this.o.rough, sqrt(sa).mul(0.15).min(0.3))).mul(this.o.shine).mul(LOCK.mul(1.1).add(1).max(0.25)).mul(cl).mul(smoothstep(0.05, 0.6, wrap).mul(0.9).add(0.1)));
    /* light that has passed many fibres: the even brown body colour under the highlights */
    const U = max(lit, vec3(lightNode?.baseColorNode ?? lightColor).mul(through)).mul(sa); reflectedLight.directDiffuse.addAssign(U.mul(mass(ABS)).mul(cl).mul(wrap.mul(wrap)).mul(0.25)); }
}
const lashAng = uniformArray([new THREE.Vector4(0, 0, 1, 0), new THREE.Vector4(0, 0, 1, 0), new THREE.Vector4(0, 0, 1, 0), new THREE.Vector4(0, 0, 1, 0)], 'vec4');
/** how far the scalp hair lags behind the head, as a share of each strand's length, in the head's rest axes: now and one frame ago */
const sway = uniform(new THREE.Vector3()), swayWas = uniform(new THREE.Vector3());
export class HairMaterial extends BodyMaterial {
  deform: any; o!: { lash?: boolean; min: any; alpha: any; rough: any; shine: any; fat: any; shadow?: boolean; sways: any };
  setupLightingModel() { return new HairLighting(this.o) as any; }
  setupPosition(b: any) {
    const side = (attribute('sh', 'vec3') as any).x, misc = attribute('misc', 'vec4') as any; this.deform?.apply(); (normalLocal as any).assign(attribute('normal', 'vec3'));
    if (this.o.lash) { const e = int(misc.w.mul(4).add(0.5)).sub(1), v: any = lashAng.element(e.max(0)), o = vec3(positionGeometry as any).sub(vec3((attribute('root', 'vec3') as any))).toVar(), rot = (q: any, a: any = v.x) => vec3(q.x, q.y.mul(cos(a)).add(q.z.mul(sin(a))), q.z.mul(cos(a)).sub(q.y.mul(sin(a)))); const base = (positionLocal as any).sub(o); (positionLocal as any).assign(base.add(rot(o).mul(v.z)).add(vec3(0, 0, v.w.mul(misc.x.mul(4).min(1).mul(0.0011).add(sin(misc.x.mul(Math.PI)).mul(0.0020)))))); /* shut, the upper lashes lie over the lower lid instead of running through it */ restBack.addAssign(rot(o, v.y).sub(rot(o)).mul(v.z)); (normalLocal as any).assign(rot(normalLocal)); }
    if (!this.o.lash) {                                                                         // scalp: the tip gives way most, nothing bends into the head
      const n = (attribute('rootn', 'vec4') as any).xyz, far = misc.x.mul(misc.x).mul(misc.w.mul(0.045)).mul(this.o.sways).mul(misc.y.mul(0.6).add(0.7)).toVar(), lag = (v: any) => { const q = v.mul(far).toVar(); return q.sub(n.mul(dot(q, n).min(0).mul(0.85))); }, now = lag(sway).toVar();
      (positionLocal as any).addAssign(now); restBack.addAssign(lag(swayWas).sub(now));
    }
    const hook = skinHook(() => (attribute('sh', 'vec3') as any).z, () => (attribute('rootn', 'vec3') as any).normalize().toVar(), rootN); hook.before(); const p = super.setupPosition(b); hook.after(b);
    const wp = (modelWorldMatrix as any).mul(vec4(positionLocal as any, 1)).xyz, V = normalize(cameraPosition.sub(wp)), t = normalize(normalLocal as any), px = length(cameraPosition.sub(wp)).mul(2).div((cameraProjectionMatrix as any).element(1).y.mul(screenSize.y)), w = misc.z.mul(0.0002).mul(this.o.fat), wide = max(w, px.mul(this.o.min));
    const out = normalize(cross(t, V)).mul(side.mul(wide).mul(0.5)).toVar(); (positionLocal as any).addAssign(out);
    if (b.needsPreviousData?.()) (positionPrevious as any).addAssign(out);                       // the width is no movement: without this the temporal filter pulls every hair back to its middle and it stays jagged
    return p;
  }
  aux: any; setupDiffuseColor(b: any) { super.setupDiffuseColor(b); const a = this.aux; T.assign(a.t); SN.assign(a.n); ROOT.assign(a.m.x); RND.assign(a.m.y); ABS.assign(a.abs); LOCK.assign(a.k); }
  static get type() { return 'HairMaterial'; }
}
const ball = new THREE.Sphere(), seen = new THREE.Frustum(), pv = new THREE.Matrix4();
export type HairPack = [any, ArrayBuffer];
export const fetchHair = (base: string): Promise<HairPack> => Promise.all([fetchAsset(base + 'hair.json').then((r) => r.json()), fetchAsset(base + 'hair.bin').then((r) => r.arrayBuffer())]).then(([m, b]) => (m.packed ? unpack(m, b) : [m, b]));
/** pipeline/textures/skin/pack.py stores once per strand what its points share: lay it out per point again */
function unpack(m: any, src: ArrayBuffer): HairPack {
  const sets: Record<string, any> = {}, bytes = Object.values<any>(m.sets).reduce((a, s) => a + s.points * 76, 0), out = new ArrayBuffer(bytes); let at = 0;
  for (const [name, s] of Object.entries<any>(m.sets)) {
    const n = s.points, S = s.roots, o: any = { points: n, strands: s.strands }, room = (k: string, b: number) => { o[k] = at; at += n * b; return o[k]; };
    const q = new Uint16Array(src, s.position, n * 3), tw = new Int8Array(src, s.tangent, n * 4), tu = new Uint8Array(src, s.tangent, n * 4), sd = new Uint8Array(src, s.seed, S * 2), P = new Float32Array(out, room('position', 12), n * 3), T_ = new Int8Array(out, room('tangent', 4), n * 4), M = new Uint8Array(out, room('misc', 4), n * 4);
    for (let i = 0; i < n; i++) { for (let j = 0; j < 3; j++) { P[i * 3 + j] = s.lo[j] + q[i * 3 + j] * s.scale[j]; T_[i * 4 + j] = tw[i * 4 + j]; } M[i * 4 + 2] = tu[i * 4 + 3]; }
    const words = (['vid', 'hid', 'skinIndex', 'skinWeight', 'nrm', 'att', 'root'] as const).map((k) => { const c = k === 'att' ? 4 : k === 'root' ? 3 : 1; if (s[k] < 0) { o[k] = -1; return null; } return { c, a: new Uint32Array(src, s[k], S * c), b: new Uint32Array(out, room(k, c * 4), n * c) }; });
    let p = 0, r = 0; for (const [cnt, k] of s.strands) for (let i = 0; i < cnt; i++, r++) for (let j = 0; j < k; j++, p++) { M[p * 4] = Math.round((j / (k - 1)) * 255); M[p * 4 + 1] = sd[r * 2]; M[p * 4 + 3] = sd[r * 2 + 1]; for (const w of words) if (w) for (let c = 0; c < w.c; c++) w.b[p * w.c + c] = w.a[r * w.c + c]; }
    sets[name] = o;
  }
  return [{ ...m, sets }, out];
}
/** length of every strand (255 = 45 mm) into the free fourth byte of `misc`. The single short hairs at the edge of the scalp (4th and 5th group) get 0: they fade out sooner with distance (`alone`) */
function lengths(bin: ArrayBuffer, s: any) {
  const P = new Float32Array(bin, s.position, s.points * 3), M = new Uint8Array(bin, s.misc, s.points * 4); let p = 0; const single = (cnt: number) => s.strands.length > 3 && s.strands.findIndex((q: number[]) => q[0] === cnt) > 2;
  for (const [cnt, k] of s.strands) for (let i = 0; i < cnt; i++, p += k) { let l = 0; for (let j = 1; j < k; j++) { const a = (p + j) * 3; l += Math.hypot(P[a] - P[a - 3], P[a + 1] - P[a - 2], P[a + 2] - P[a - 1]); } const v = single(cnt) ? 0 : Math.min(255, Math.round((l / 0.045) * 255)); for (let j = 0; j < k; j++) M[(p + j) * 4 + 3] = v; }
}
/** One value per lock of hair (-1 to 1) into the free fourth byte of the root's normal: smooth noise over the scalp with patches of about 2.5 and 7 mm. Single strands are finer than a pixel in a portrait and average to felt; whole locks a little lighter, darker and turned do not. */
function locks(bin: ArrayBuffer, s: any) {
  const M = new Uint8Array(bin, s.misc, s.points * 4);                  // the length of the strand (`lengths`): clipped hair takes less of it, or it looks like fur
  const P = new Float32Array(bin, s.position, s.points * 3), R = new Int8Array(bin, s.nrm, s.points * 4), h = (x: number, y: number, z: number) => { let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647 - 4711); n = Math.imul(n ^ (n >>> 13), 1274126177); return (((n ^ (n >>> 16)) >>> 0) / 4294967295) * 2 - 1; };
  const noise = (x: number, y: number, z: number) => { const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), f = (t: number) => t * t * (3 - 2 * t), u = f(x - i), v = f(y - j), w = f(z - k); let o = 0; for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let c = 0; c < 2; c++) o += h(i + a, j + b, k + c) * (a ? u : 1 - u) * (b ? v : 1 - v) * (c ? w : 1 - w); return o; };
  let p = 0; for (const [cnt, k] of s.strands) for (let i = 0; i < cnt; i++, p += k) { const x = P[p * 3], y = P[p * 3 + 1], z = P[p * 3 + 2], v = THREE.MathUtils.clamp(noise(x * 400, y * 260, z * 400) * 1.15 + noise(x * 140 + 9, y * 110, z * 140) * 0.75, -1, 1) * (0.45 + 0.55 * THREE.MathUtils.smoothstep(M[p * 4 + 3], 40, 115)); for (let j = 0; j < k; j++) R[(p + j) * 4 + 3] = Math.round(v * 127); }
}
const H0 = new THREE.Vector3(), H1 = new THREE.Vector3(), HR = new THREE.Matrix4();
export class Hair {
  private at = new THREE.Vector3(NaN); private vel = new THREE.Vector3(); private acc = new THREE.Vector3(); private spin = new THREE.Vector3();
  /** short hair as one damped spring (3.5 Hz) under the crown's acceleration and the direction of gravity seen from the head */
  private swing(head: THREE.Matrix4, dt: number) {
    swayWas.value.copy(sway.value); const x = sway.value, p = H0.set(0, 1.72, 0.01).applyMatrix4(head); if (dt < 1e-4) return;
    if (!(this.at.distanceTo(p) < 0.4)) { this.at.copy(p); this.vel.set(0, 0, 0); this.acc.set(0, 0, 0); return; }
    const v = H1.copy(p).sub(this.at).divideScalar(dt), k = 1 - Math.exp(-dt / 0.025); this.at.copy(p); this.acc.lerp(p.copy(v).sub(this.vel).divideScalar(dt).clampLength(0, 60), k); this.vel.copy(v);
    const f = p.copy(this.acc).negate(); f.y -= 9.81; f.transformDirection(HR.copy(head).transpose()).multiplyScalar(Math.hypot(this.acc.x, this.acc.y + 9.81, this.acc.z)); f.y += 9.81; f.multiplyScalar(0.014);
    for (let i = 0; i < 3; i++) { const h = Math.min(dt, 0.05) / 3; this.spin.addScaledVector(H1.copy(f).sub(x), 484 * h).multiplyScalar(Math.exp(-9.7 * h)); x.addScaledVector(this.spin, h); } if (x.length() > 0.45) x.setLength(0.45);
  }
  group = new THREE.Group(); private shown = 0; private face!: Face; grey = uniform(0);
  async load(pack: HairPack, sk: THREE.Skeleton, face: Face, ids: Record<string, any>) {
    this.face = face; const [m, bin] = pack;
    const O: Record<string, any> = {                                                    // absorption per fibre (rgb), minimum width in pixels, scale tilt, longitudinal roughness
      scalp: { abs: [3.0, 4.1, 5.5], min: 0.9, alpha: 0.05, rough: 0.175, shine: 1.55, id: 'scalp_hair', shadow: true }, brow: { abs: [2.7, 3.75, 5.2], min: 0.75, alpha: 0.05, rough: 0.24, shine: 1.1, id: 'eyebrows' }, lash: { abs: [4.2, 5.6, 7.4], min: 0.55, alpha: 0.04, rough: 0.22, shine: 0.4, id: 'eyelashes', lash: true },
      beard: { abs: [2.2, 3.2, 4.6], min: 0.55, alpha: 0.05, rough: 0.3, shine: 0.7, id: 'facial_hair' }, body: { abs: [1.7, 2.6, 3.9], min: 0.42, alpha: 0.05, rough: 0.28, shine: 0.7, id: 'skin' },
    };
    for (const [name, s] of Object.entries<any>(m.sets)) {
      if (name === 'scalp') { lengths(bin, s); locks(bin, s); }
      const q0 = O[name], o = { ...q0, fat: uniform(1), min: uniform(q0.min), alpha: uniform(q0.alpha), rough: uniform(q0.rough), shine: uniform(q0.shine), abs: uniform(new THREE.Vector3(...(q0.abs as [number, number, number]))), sways: uniform(q0.shadow ? 1 : 0), graze: uniform(name === 'beard' || name === 'body' ? 1 : 0), rush: uniform(name === 'body' ? 1 : 0) }, n = s.points, g = new THREE.BufferGeometry(), dup = (src: any, k: number, C: any) => { const a = new C(n * 2 * k); for (let i = 0; i < n; i++) for (let q = 0; q < 2; q++) for (let j = 0; j < k; j++) a[(i * 2 + q) * k + j] = src[i * k + j]; return a; };
      g.setAttribute('position', new THREE.BufferAttribute(dup(new Float32Array(bin, s.position, n * 3), 3, Float32Array), 3)); g.setAttribute('normal', new THREE.BufferAttribute(dup(new Int8Array(bin, s.tangent, n * 4), 4, Int8Array), 4, true)); g.setAttribute('skinIndex', new THREE.BufferAttribute(dup(new Uint8Array(bin, s.skinIndex, n * 4), 4, Uint8Array), 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(dup(new Uint8Array(bin, s.skinWeight, n * 4), 4, Uint8Array), 4, true)); g.setAttribute('misc', new THREE.BufferAttribute(dup(new Uint8Array(bin, s.misc, n * 4), 4, Uint8Array), 4, true)); g.setAttribute('rootn', new THREE.BufferAttribute(dup(new Int8Array(bin, s.nrm, n * 4), 4, Int8Array), 4, true));
      const hid = new Float32Array(bin, s.hid, n), vid = new Float32Array(bin, s.vid, n), sd = new Float32Array(n * 6); for (let i = 0; i < n; i++) for (let q = 0; q < 2; q++) { const e = (i * 2 + q) * 3; sd[e] = q ? 1 : -1; sd[e + 1] = hid[i]; sd[e + 2] = vid[i]; } g.setAttribute('sh', new THREE.BufferAttribute(sd, 3));        // side of the ribbon, head vertex, skin vertex
      if (!o.lash) g.setAttribute('att', new THREE.BufferAttribute(dup(new Float32Array(bin, s.att, n * 4), 4, Float32Array), 4)); if (o.lash) g.setAttribute('root', new THREE.BufferAttribute(dup(new Float32Array(bin, s.root, n * 3), 3, Float32Array), 3));
      /* strands in mixed order: any first part of the index is an even sample of the whole head */
      const list: [number, number, number][] = []; let p = 0, tri = 0; for (const [cnt, k] of s.strands) for (let i = 0; i < cnt; i++) { list.push([(i + 0.5) / cnt, p, k]); p += k; tri += (k - 1) * 2; } list.sort((a, b) => a[0] - b[0]);
      const idx = new Uint32Array(tri * 3); let q = 0; for (const [, at, k] of list) for (let j = 0; j < k - 1; j++) { const a = (at + j) * 2; idx[q++] = a; idx[q++] = a + 1; idx[q++] = a + 2; idx[q++] = a + 2; idx[q++] = a + 1; idx[q++] = a + 3; } g.setIndex(new THREE.BufferAttribute(idx, 1));
      const mt = new HairMaterial({ color: 0xffffff, roughness: 0.45, side: THREE.DoubleSide }, { structures: false }); mt.o = o; mt.deform = face.nodes((attribute('sh', 'vec3') as any).y, o.lash ? undefined : attribute('att', 'vec4')); const mA = attribute('misc', 'vec4') as any, misc = varying(vec4(mA.xy, name === 'scalp' ? mA.z.mul(select(mA.w.lessThan(0.002), float(-1), float(1))) : mA.z, (attribute('rootn', 'vec4') as any).w), 'vMisc') as any, vt = varying(normalLocal as any, 'vHairT');
      const tint = fract(misc.y.mul(7.3)).sub(0.5).mul(name === 'scalp' ? 0.95 : 0.62).add(misc.y.sub(0.5).mul(0.30)).add(misc.w.mul(0.42)).add(1).max(0.35), A = vec3(o.abs).mul(tint).mul(mix(float(1.12), float(0.80), misc.x));
      mt.colorNode = vec4(mass(A).mul(0.62), 1); mt.normalNode = normalize(transformNormalToView(rootN)); mt.aux = { t: normalize(transformNormalToView(vt)), n: normalize(transformNormalToView(rootN)), m: misc, abs: A, k: misc.w }; (mt as any).specularIntensityNode = float(0.07);
      (mt as any).st = null; fixedStructure(mt, ids[o.id]); const wz = positionView.z.negate(), pxw = wz.mul(2).div((cameraProjectionMatrix as any).element(1).y.mul(screenSize.y)), mw = abs(misc.z).mul(0.0002).mul(o.fat), cov = mw.div(max(mw, pxw.mul(o.min))); const graze = mix(float(1), smoothstep(0.02, 0.40, abs(dot(normalize(transformNormalToView(varying(attribute('rootn', 'vec3') as any, 'vRootN'))), positionViewDirection))).mul(0.85).add(0.15), o.graze);                   // short hairs do not pile up into a dark outline at the edge of the face
      /* single hairs thinner than a pixel need several pictures to add up: on a limb that swings past there are none, so they fade out instead of leaving dots */
      const rush = max(smoothstep(2, 9, length((velocity as any).xy.mul(screenSize).mul(0.5))).mul(smoothstep(0.0002, 0.0005, pxw)), smoothstep(0.0005, 0.0011, pxw)).mul(o.rush).oneMinus(), alone: any = name === 'scalp' ? select(misc.z.lessThan(0), smoothstep(0.00028, 0.0008, pxw).mul(0.85).oneMinus(), float(1)) : float(1);          // from about two metres on they are only a shade of the skin (material.ts)
      mt.setMask(cov.mul(graze).mul(rush).mul(alone).greaterThan(fract(pixelNoise(9).add(misc.y.mul(37.7)).add(misc.x.mul(2.3))).mul(0.98).add(0.01)).and((cavityMask(false, false, null, null, 0.08) as any).and(paned(dot(normalize(transformNormalToView(rootN)), positionViewDirection).lessThan(-0.1)))));                                                    // hair stands higher over a wound than skin
      const mesh = new THREE.SkinnedMesh(g, mt); mesh.name = `hair_${name}`; mesh.userData.later = !!o.lash || name === 'body'; mesh.userData.key = o.id; mesh.userData.fat = o.fat; mesh.userData.full = idx.length; mesh.userData.strands = s.strands; mesh.userData.per = 2; mesh.bind(sk, new THREE.Matrix4()); mesh.frustumCulled = false; mesh.receiveShadow = true; this.group.add(mesh); if (o.shadow) this.group.add(this.cards(bin, s, sk, mesh));
    }
  }
  /** The ribbons get their width in the vertex shader, which the shadow pass does not run. A card along every third strand casts the shadow instead. It ends in a point well before the tip and gets narrower with shorter strands: cards that reached the tips drew a comb of dark dashes below the long hair. */
  private cards(bin: ArrayBuffer, s: any, sk: THREE.Skeleton, twin: THREE.Object3D) {
    const P = new Float32Array(bin, s.position, s.points * 3), N = new Int8Array(bin, s.nrm, s.points * 4), I = new Uint8Array(bin, s.skinIndex, s.points * 4), W = new Uint8Array(bin, s.skinWeight, s.points * 4), p: number[] = [], si: number[] = [], sw: number[] = [], ix: number[] = [];
    const t = new THREE.Vector3(), n = new THREE.Vector3(), c = new THREE.Vector3(); let o = 0;
    for (const [cnt, k] of s.strands) { const use = [0, Math.round(k * 0.25), Math.round((k - 1) * 0.7)], wide = [1, 1, 0.05]; for (let i = 0; i < cnt; i += 3) { const a = o + i * k, e = a + k - 1, b0 = p.length / 3; t.set(P[e * 3] - P[a * 3], P[e * 3 + 1] - P[a * 3 + 1], P[e * 3 + 2] - P[a * 3 + 2]); const len = t.length(); if (len < 0.0145) continue;                        // clipped hair lies on the head: single cards of it would only throw stripes over the temple
      n.set(N[a * 4], N[a * 4 + 1], N[a * 4 + 2]); c.crossVectors(t, n).normalize().multiplyScalar(0.0009 * THREE.MathUtils.smoothstep(len, 0.012, 0.028));
      use.forEach((u, j) => { const q = a + u; for (const d of [-1, 1]) { const v = d * wide[j]; p.push(P[q * 3] + c.x * v, P[q * 3 + 1] + c.y * v, P[q * 3 + 2] + c.z * v); for (let m = 0; m < 4; m++) { si.push(I[q * 4 + m]); sw.push(W[q * 4 + m] / 255); } } if (j) { const v = b0 + j * 2; ix.push(v - 2, v - 1, v, v, v - 1, v + 1); } }); } o += cnt * k; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4)); g.setIndex(ix); g.computeVertexNormals();
    const m = new THREE.SkinnedMesh(g, new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })); m.name = twin.name + '_shadow'; m.userData.key = twin.userData.key; m.userData.cards = true; m.layers.set(SHADOW_ONLY); m.castShadow = true; m.frustumCulled = false; m.bind(sk, new THREE.Matrix4()); return m;
  }
  private flap: THREE.Object3D | null = null; private look = 0;
  /** Before the scalp is opened the hair round the cut is clipped: every strand rooted within 18 mm of the flap becomes stubble, those on the flap itself go with it, and all are back when the wound is closed. */
  private shave(scene: THREE.Object3D) {
    if (this.look++ % 12) return; const f = (scene.getObjectByName('scalp-flap') as THREE.Mesh) ?? null, rest: any = f?.geometry?.attributes?.restPosition ?? null; const now = rest ? f : null; if (now === this.flap) return; this.flap = now; outline(rest, 0.018);
    const C = 0.006, near = new Set<number>(), gone = new Set<number>(), key = (x: number, y: number, z: number, s = C) => (Math.round(x / s) + 1024) * 4194304 + (Math.round(y / s) + 1024) * 2048 + Math.round(z / s) + 1024;
    if (rest) { const own = new Set<number>(); for (let i = 0; i < rest.count; i++) own.add(key(rest.getX(i), rest.getY(i), rest.getZ(i))); for (const k of own) for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) for (let c = -3; c <= 3; c++) if (a * a + b * b + c * c <= 9.5) near.add(k + a * 4194304 + b * 2048 + c);
      /* The piece of scalp that is lifted takes its own hair away: its triangles, sampled every 1.5 mm, in cells of 2 mm. The mesh is the underside of the flap, `depth` below the skin the hairs stand on. */
      const ix = f!.geometry.index, g = (n: number) => (ix ? ix.getX(n) : n), A = new THREE.Vector3(), B = new THREE.Vector3(), D = new THREE.Vector3(), cells = new Set<number>(), O = new THREE.Vector3(), deep = f!.geometry.attributes.depth;
      for (let t = 0; t + 2 < (ix ? ix.count : rest.count); t += 3) { A.fromBufferAttribute(rest, g(t)); B.fromBufferAttribute(rest, g(t + 1)).sub(A); D.fromBufferAttribute(rest, g(t + 2)).sub(A); O.crossVectors(B, D).normalize(); if (O.x * A.x + O.y * (A.y - 1.62) + O.z * A.z < 0) O.negate(); if (deep) A.addScaledVector(O, deep.getX(g(t))); const m = Math.min(40, Math.ceil(Math.max(B.length(), D.length(), B.distanceTo(D)) / 0.0015)); for (let i = 0; i <= m; i++) for (let j = 0; j <= m - i; j++) cells.add(key(A.x + (B.x * i + D.x * j) / m, A.y + (B.y * i + D.y * j) / m, A.z + (B.z * i + D.z * j) / m, 0.002)); }
      for (const k of cells) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (Math.abs(a) + Math.abs(b) + Math.abs(c) < 2) gone.add(k + a * 4194304 + b * 2048 + c); }
    for (const m of this.group.children as THREE.Mesh[]) {
      const P = m.geometry.attributes.position as THREE.BufferAttribute, a = P.array as Float32Array;
      if (m.name === 'hair_scalp') {
        const was: Float32Array = (m.userData.pos ??= a.slice()); a.set(was); let p = 0;
        if (near.size) for (const [cnt, k] of m.userData.strands) for (let i = 0; i < cnt; i++, p += k) { const r = p * 6; if (!near.has(key(was[r], was[r + 1], was[r + 2]))) continue; const x = was[r + 6] - was[r], y = was[r + 7] - was[r + 1], z = was[r + 8] - was[r + 2], l = gone.has(key(was[r], was[r + 1], was[r + 2], 0.002)) ? 0 : (0.0007 + 0.0006 * ((i * 0.618) % 1)) / (Math.hypot(x, y, z) + 1e-9); for (let j = 1; j < k; j++) for (let q = 0; q < 2; q++) { const o = r + j * 6 + q * 3, f = (l * j) / (k - 1); a[o] = was[r] + x * f; a[o + 1] = was[r + 1] + y * f; a[o + 2] = was[r + 2] + z * f; } }
        P.needsUpdate = true;
      }
      else if (m.userData.cards) { const was: Float32Array = (m.userData.pos ??= a.slice()); a.set(was); if (near.size) for (let v = 0; v < P.count; v += 6) if (near.has(key(was[v * 3], was[v * 3 + 1], was[v * 3 + 2]))) for (let j = 1; j < 6; j++) for (let c = 0; c < 3; c++) a[(v + j) * 3 + c] = was[v * 3 + c]; P.needsUpdate = true; }
    }
  }
  /** lashes turn with their lid; the finest hairs are skipped when they are far below a pixel */
  update(ctx: Ctx, head?: THREE.Matrix4, dt = 0) {
    this.shave(ctx.scene); if (head) this.swing(head, dt);
    const L = this.face.lidNow; ([['L', 0, 0], ['L', 1, 1], ['R', 0, 2], ['R', 1, 3]] as const).forEach(([s, lo, i]) => { const c = this.face.lids[s], k = s === 'L' ? 0 : 1, b = L.bl[k], open = c.up[7] - c.lo[7]; const a = lo ? (0.13 * open * b) + (1 - b) * (-0.075 * L.dn + 0.05 * L.up) : (-1.30 * open * b) + (1 - b) * (-0.235 * L.dn + 0.13 * L.up); const A = lashAng.array[i] as THREE.Vector4; A.y = A.x; A.x = a; A.z = lo ? 1 - 0.8 * b * b : 1; A.w = lo ? 0 : b * b; });          // shut, the lower lashes lie hidden behind the upper ones          // the angle by which the lid turns about the eye: downwards is negative
    const cam = ctx.camera, k = (Math.tan((cam.fov * Math.PI) / 360) * 2) / Math.max(600, ctx.canvas?.height || 1000), px = cam.position.distanceTo(ball.center.set(0, 1.2, 0)) * k; ball.center.set(0, 1.60, 0); if (head) ball.center.applyMatrix4(head); ball.radius = 0.19;
    seen.setFromProjectionMatrix(pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem, (cam as any).reversedDepth); const inView = seen.intersectsSphere(ball), hp = cam.position.distanceTo(ball.center) * k;
    /* far away fewer strands, each as much wider: same cover, less work and less noise */
    const part = Math.min(1, Math.max(0.25, 0.00055 / hp));
    for (const m of this.group.children as THREE.SkinnedMesh[]) {
      if (m.name === 'hair_body') {        /* too far away to be seen: after the first pictures one triangle of it is still drawn, so that its program is ready before the camera comes close (it held the picture for half a second at the first "Cut open") */
        const off = px > 0.0016; m.geometry.setDrawRange(0, off ? 3 : Infinity); if (off && ++this.shown < 30) m.visible = false; continue;
      } if (m.name.endsWith('_shadow')) continue; if (!inView) { m.visible = false; continue; }
      if (m.name === 'hair_scalp' || m.name === 'hair_beard') { const tri = Math.round((m.userData.full / 3) * part); m.geometry.setDrawRange(0, tri * 3); m.userData.fat.value = 1 / part; }
      if (m.name === 'hair_lash') m.userData.fat.value = THREE.MathUtils.clamp(hp / 0.0005, 1, 2.2);                    /* from afar the row of lashes reads as one dark line */
    }
  }
}
