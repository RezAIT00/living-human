import { fetchAsset } from '@/core/assets';
/**
 * Skinning for the outer human: eight bones per point instead of three's four (the trunk blends over many vertebrae and ribs; cut to four, neighbouring points
 * jump apart as soon as he moves), and a true rotation along the forearm (blending the matrices of ulna and radius pinches it to a point when the hand turns over).
 * The upper arm likewise turns about its own axis little by little from shoulder to elbow (sitting and lying turn it by 50 to 85 degrees, which would drag the chest along).
 * Weights come from skin_bones.bin (vertex id `vid` -> two texels, each number = bone + 0.999 * weight), matrices from the shared skeleton's own textures.
 * The standard skinIndex/skinWeight attributes stay as a four-bone version for everybody who reads them.
 */
import * as THREE from 'three/webgpu';
import { abs, cos, cross, dot, exp, float, floor, fract, int, ivec2, normalLocal, positionLocal, positionPrevious, property, select, sin, smoothstep, texture, uniform, vec3 } from '../tsl';

const WIDE = 1024, side = () => ({ axis: uniform(new THREE.Vector3(0, 1, 0)), angle: uniform(0), pivot: uniform(new THREE.Vector3()), ulna: uniform(new THREE.Matrix3()),
  hAxis: uniform(new THREE.Vector3(0, -1, 0)), hAngle: uniform(0), hPivot: uniform(new THREE.Vector3()), hLen: uniform(1), arm: uniform(new THREE.Matrix3()), lift: uniform(0) });
const S = [side(), side()], id = [[0, 0, 0], [0, 0, 0]].map((p) => p.map(() => uniform(-9))), bone = [[-1, -1], [-1, -1]], upper = [[-1, -1], [-1, -1]], along = [new THREE.Vector3(), new THREE.Vector3()];
const mF = new THREE.Matrix4(), mR = new THREE.Matrix4(), qF = new THREE.Quaternion(), qR = new THREE.Quaternion(), mV = new THREE.Vector3();
let data: THREE.DataTexture, slope: THREE.DataTexture, skel: THREE.Skeleton, table: Float32Array, rows = 0; const SLOPES = 340;
/** first row of the shorts among the slopes: they stand behind those of the skin, one row per point of the cloth */
export const clothRow = (points: number) => rows - points;
/** eight numbers per `vid`: bone + 0.999 * weight */
export const boneTable = () => table;

export async function loadBones(url: string) {
  const gr = fetchAsset(url.replace('skin_bones', 'skin_grad')).then((r) => (r.ok ? r.arrayBuffer() : null));
  const r = await fetchAsset(url); if (!r.ok) throw new Error(url + ' missing'); const src = new Float32Array(await r.arrayBuffer()), h = Math.ceil(src.length / 4 / WIDE), a = new Float32Array(WIDE * h * 4); a.set(src); table = src;
  data = new THREE.DataTexture(a, WIDE, h, THREE.RGBAFormat, THREE.FloatType); data.needsUpdate = true;
  const gs = await gr, gq = gs ? new Uint16Array(gs) : new Uint16Array(0), gh = Math.max(1, Math.ceil(gq.length / 24 / SLOPES)), ga = new Uint16Array(SLOPES * 6 * gh * 4); rows = gq.length / 24; ga.set(gq); slope = new THREE.DataTexture(ga, SLOPES * 6, gh, THREE.RGBAFormat, THREE.HalfFloatType); slope.needsUpdate = true;
}
export function bindBones(sk: THREE.Skeleton) {
  skel = sk; if (!sk.boneTexture) sk.computeBoneTexture();
  /* last frame's matrices: three makes them only while it builds its own skinning, and the material that asks first would go without motion vectors for its moving face */
  const q = sk as any; if (!q.previousBoneMatrices) { sk.update(); q.previousBoneMatrices = new Float32Array(sk.boneMatrices as any); }
  if (!q.previousBoneTexture) { const { width, height } = sk.boneTexture!.image as any; q.previousBoneTexture = new THREE.DataTexture(q.previousBoneMatrices, width, height, THREE.RGBAFormat, THREE.FloatType); q.previousBoneTexture.needsUpdate = true; }
  const at = (n: string) => sk.bones.findIndex((b) => b.name === n), rest = (i: number) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(sk.boneInverses[i]).invert());
  (['L', 'R'] as const).forEach((s, k) => { const f = at('forearm_' + s), r = at('radius_' + s), h = at('hand_' + s); if (f < 0 || r < 0 || h < 0) return; bone[k] = [f, r]; id[k][0].value = f; id[k][1].value = r; S[k].pivot.value.copy(rest(r)); along[k].subVectors(rest(h), rest(r)).normalize();
    const u = at('upperarm_' + s), c = at('scapula_' + s); if (u < 0 || c < 0) return; upper[k] = [u, c]; id[k][2].value = u; const o = S[k].hPivot.value.copy(rest(u)), v = S[k].hAxis.value.subVectors(rest(f), o); S[k].hLen.value = v.length(); v.normalize(); });
}
/** angle and axis of pronation from the bone matrices of this frame */
export function updateTwist(m: ArrayLike<number>) {
  bone.forEach(([f, r], k) => {
    if (f < 0) return; mF.fromArray(m as any, f * 16); mR.fromArray(m as any, r * 16); if (!Number.isFinite(mF.elements[0] + mR.elements[0]) || !mF.elements[15]) return;
    (S[k].ulna.value as THREE.Matrix3).setFromMatrix4(mF); qF.setFromRotationMatrix(mF).invert(); qR.setFromRotationMatrix(mR).premultiply(qF);
    const v = S[k].axis.value.set(qR.x, qR.y, qR.z), l = v.length(); if (l < 1e-5) { v.copy(along[k]); S[k].angle.value = 0; return; }
    v.multiplyScalar(1 / l); let a = 2 * Math.atan2(l, qR.w); if (v.dot(along[k]) < 0) { v.negate(); a = -a; } if (a > Math.PI) a -= 2 * Math.PI; if (a < -Math.PI) a += 2 * Math.PI; S[k].angle.value = a;
  });
  /* turn of the upper arm about its own axis, seen from the shoulder blade */
  upper.forEach(([u, c], k) => {
    if (u < 0) return; mF.fromArray(m as any, c * 16); mR.fromArray(m as any, u * 16); if (!Number.isFinite(mF.elements[0] + mR.elements[0]) || !mF.elements[15]) return;
    (S[k].arm.value as THREE.Matrix3).setFromMatrix4(mR); qF.setFromRotationMatrix(mF).invert(); qR.setFromRotationMatrix(mR).premultiply(qF); const v = S[k].hAxis.value;
    let a = 2 * Math.atan2(qR.x * v.x + qR.y * v.y + qR.z * v.z, qR.w); if (a > Math.PI) a -= 2 * Math.PI; if (a < -Math.PI) a += 2 * Math.PI; S[k].hAngle.value = a; S[k].lift.value = (Math.acos(THREE.MathUtils.clamp(mV.copy(v).applyQuaternion(qR).dot(v), -1, 1)) * 180) / Math.PI;
  });
}
const rot = (v: any, u: any, a: any) => { const c = cos(a); return v.mul(c).add(cross(u, v).mul(sin(a))).add(u.mul(dot(u, v)).mul(c.oneMinus())); };
/** What bones alone cannot do when the arm goes up: the trapezius bunches and closes the notch above the shoulder joint, the deltoid is less of a ball, the armpit opens as a hollow.
 * Soft bumps in the rest pose of the left side (centre, radii in metres; millimetres outwards; degrees at the shoulder joint where each starts and is complete). Tuned with assets/work/opus-skin/armclay.py. */
const RAISED: { at: [number, number, number]; r: [number, number, number]; mm: number; deg: [number, number] }[] = [
  { at: [0.112, 1.448, -0.036], r: [0.052, 0.036, 0.045], mm: 16, deg: [40, 105] },
  { at: [0.172, 1.418, -0.034], r: [0.03, 0.026, 0.045], mm: 9, deg: [40, 105] },
  { at: [0.232, 1.318, -0.03], r: [0.045, 0.05, 0.055], mm: -9, deg: [20, 105] },
  { at: [0.23, 1.215, -0.03], r: [0.03, 0.035, 0.045], mm: 4, deg: [20, 105] },
  { at: [0.164, 1.256, -0.034], r: [0.036, 0.036, 0.03], mm: -9, deg: [40, 130] },
];
/** height (metres) and slope of these bumps at a rest-space point */
const raised = (p: any, lift: any) => {
  const q = vec3(abs(p.x), p.y, p.z).toVar(), one = RAISED.map((b) => { const c = vec3(...b.at), r2 = vec3(...(b.r.map((v) => 1 / (v * v)) as [number, number, number])), o = q.sub(c), h = exp(dot(o.mul(o), r2).negate()).mul(smoothstep(b.deg[0], b.deg[1], lift)).mul(b.mm / 1000).toVar(); return { h, g: o.mul(r2).mul(h.mul(-2)) }; });
  const g = one.map((v) => v.g).reduce((a: any, b: any) => a.add(b)).toVar(); return { h: one.map((v) => v.h).reduce((a: any, b: any) => a.add(b)), g: vec3(g.x.mul(select(p.x.greaterThan(0), float(1), float(-1))), g.y, g.z) };
};
/** position and normal of a rest-space point after skinning; `prev` = where it was one frame ago */
/** `surf` (hair): the rest normal of the skin at the root; then `n` is the direction of the strand and turns as a direction, not as a normal */
/**
 * Normals: a blend of matrices moves a point, but how the surface turns there also depends on how the weights change from point to point (`skin_grad.bin`, pipeline/textures/skin/grads.py).
 * The true derivative is F = sum(w M) + sum((T p - x) (grad w)^T), and a normal turns with its cofactors. Without the second part normals are up to 100 degrees off in a raised armpit
 * or a sitting man's hip, and the skin there is dark with a pale edge. The radius counts as the ulna here, because the twist of the forearm is a true rotation and already in `n`.
 */
function turned(vid: any, p: any, n: any, list: { b: any; w: any }[], C: any[][], left: any, twist: any) {
  const v = int(vid.add(0.5)).toVar(), gy = v.div(SLOPES).toVar(), gx = v.sub(gy.mul(SLOPES)).mul(6).toVar(), g = [0, 1, 2, 3, 4, 5].map((k) => (texture(slope) as any).load(ivec2(gx.add(k), gy)).toVar()), part = (axis: number, j: number) => g[axis * 2 + (j >> 2)][(['x', 'y', 'z', 'w'] as const)[j & 3]];
  const own = (k: number) => select(left, id[0][k], id[1][k]).toVar(), iF = own(0), iR = own(1), iU = own(2), bt = skel.boneTexture as any, size = bt.image.width, f0 = int(iF.max(0).add(0.5)).mul(4).toVar(), fy = f0.div(size).toVar(), U = [0, 1, 2, 3].map((k) => (texture(bt) as any).load(ivec2(f0.sub(fy.mul(size)).add(k), fy)).xyz.toVar());
  const cols = list.map((q, j) => { const r = q.b.sub(iR).abs().lessThan(0.5).toVar(); return [0, 1, 2, 3].map((k) => select(r, U[k], C[j][k].xyz).toVar()); }), sum = (f: (j: number) => any) => list.map((_, j) => f(j)).reduce((a: any, b: any) => a.add(b)).toVar();
  const at = list.map((q, j) => cols[j][0].mul(p.x).add(cols[j][1].mul(p.y)).add(cols[j][2].mul(p.z)).add(cols[j][3]).add(twist.mul(select(q.b.sub(iU).abs().lessThan(0.5), float(1), float(0)))).toVar()), x = sum((j) => at[j].mul(list[j].w)), off = at.map((q) => q.sub(x).toVar());
  const F = [0, 1, 2].map((k) => sum((j) => cols[j][k].mul(list[j].w).add(off[j].mul(part(k, j)))));
  return cross(F[1], F[2]).mul(n.x).add(cross(F[2], F[0]).mul(n.y)).add(cross(F[0], F[1]).mul(n.z));
}
export function skin8(vid: any, p: any, n: any, previous = false, restDiff?: any, surf?: any, fine: any = false) {
  const i = int(vid.add(0.5)).mul(2).toVar(), y = i.div(WIDE), x = i.sub(y.mul(WIDE)), a = (texture(data) as any).load(ivec2(x, y)).toVar(), b = (texture(data) as any).load(ivec2(x.add(1), y)).toVar();
  const list = [a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w].map((v: any) => ({ b: floor(v).toVar(), w: fract(v).div(0.999).toVar() }));
  /* plain sums, no in-place adds: the shadow caster builds this outside a shader function */
  const cells = (t: THREE.Texture) => { const size = (t.image as any).width; return list.map((q) => { const j = int(q.b.add(0.5)).mul(4).toVar(), yy = j.div(size).toVar(), xx = j.sub(yy.mul(size)).toVar(); return [0, 1, 2, 3].map((k) => (texture(t) as any).load(ivec2(xx.add(k), yy)).toVar()); }); }, mixed = (C: any[][]) => [0, 1, 2, 3].map((k) => C.map((c, j) => c[k].mul(list[j].w)).reduce((a: any, b: any) => a.add(b)).toVar()), blend = (t: THREE.Texture) => mixed(cells(t));
  const at = (c: any[], q: any) => c[0].xyz.mul(q.x).add(c[1].xyz.mul(q.y)).add(c[2].xyz.mul(q.z)).add(c[3].xyz), C = cells(skel.boneTexture as any), M = mixed(C), pos = at(M, p).toVar(), nor = M[0].xyz.mul(n.x).add(M[1].xyz.mul(n.y)).add(M[2].xyz.mul(n.z)).toVar();
  /* forearm: ulna * rotation(share * angle) about the axis of pronation, in place of the blend of both matrices */
  const left = p.x.greaterThan(0), of = (k: number) => { const t = select(left, id[0][k], id[1][k]); let s: any = float(0); for (const q of list) s = s.add(select(q.b.sub(t).abs().lessThan(0.5), q.w, float(0))); return s.toVar(); };
  const wF = of(0), wR = of(1), w = wF.add(wR).toVar(), f = wR.div(w.max(1e-4)).toVar(), pick = (k: 'axis' | 'angle' | 'pivot' | 'hAxis' | 'hAngle' | 'hPivot' | 'hLen' | 'lift') => select(left, S[0][k], S[1][k]).toVar(), u = pick('axis'), an = pick('angle'), o = p.sub(pick('pivot')).toVar();
  const world = (q: any) => vec3(select(left, (S[0].ulna as any).mul(q), (S[1].ulna as any).mul(q))), d1 = world(rot(o, u, an.mul(f)).mul(w).sub(o.mul(wF)).sub(rot(o, u, an).mul(wR))), dn1 = world(rot(n, u, an.mul(f)).mul(w).sub(n.mul(wF)).sub(rot(n, u, an).mul(wR)));
  /* upper arm: at the shoulder only its swing, the turn grows to its full angle between 10 and 80 % of the way to the elbow */
  const wU = of(2), hu = pick('hAxis'), ho = p.sub(pick('hPivot')).toVar(), back = pick('hAngle').mul(smoothstep(0.10, 0.80, dot(ho, hu).div(pick('hLen'))).sub(1)).toVar(), arm = (q: any) => vec3(select(left, (S[0].arm as any).mul(q), (S[1].arm as any).mul(q)));
  const swing = arm(rot(ho, hu, back).sub(ho)).toVar(), d = d1.add(swing.mul(wU)).toVar(), dn = dn1.add(arm(rot(n, hu, back).sub(n)).mul(wU));
  /* the raised arm; the skin is drawn out there to about twice its length, so slopes count for half */
  const up = raised(p, pick('lift')), tilt = (surf ? surf.mul(dot(n, up.g)).negate() : up.g.sub(n.mul(dot(n, up.g)))).mul(0.55).toVar(), nn = fine ? turned(fine === true ? vid : fine, p, n.sub(tilt).add(rot(n, u, an.mul(f)).sub(n).mul(w)).add(rot(n, hu, back).sub(n).mul(wU)).toVar(), list, C, left, swing).normalize().toVar() : nor.add(dn).sub(M[0].xyz.mul(tilt.x)).sub(M[1].xyz.mul(tilt.y)).sub(M[2].xyz.mul(tilt.z)).normalize().toVar();
  const root = surf ? M[0].xyz.mul(surf.x).add(M[1].xyz.mul(surf.y)).add(M[2].xyz.mul(surf.z)).normalize().toVar() : nor.add(dn).normalize(), dd = d.add(root.mul(up.h)).toVar();
  const old = previous && skel.previousBoneTexture ? at(blend(skel.previousBoneTexture as any), restDiff ? p.add(restDiff) : p).add(dd).toVar() : null;
  return { position: pos.add(dd), normal: nn, old, root };
}
/** in setupPosition: `before` in front of three's own skinning, `after` behind it. three r188 drops or delays vertex statements that only the normal needs (it finds out
 * too late that the fragment stage reads it), so the normal would arrive already turned and be turned twice; the 1e-12 makes the position need it as well.
 * Check without a GPU: assets/work/opus-skin/wgsl. */
/** set by whoever moves rest points from frame to frame (face, lids, lashes): last frame's rest position minus this frame's, for the motion vectors */
export const restBack = property('vec3', 'restBack') as any;
export const skinHook = (vid: () => any, surf?: () => any, posed?: any, fine: any = false) => { const p = property('vec3', 'restP') as any, n = property('vec3', 'restN') as any; return {
  before() { n.assign(normalLocal); p.assign((positionLocal as any).add(n.mul(1e-12))); },
  after(builder: any) { const prev = !!builder.needsPreviousData?.(), r = skin8(vid(), p, n, prev, restBack, surf?.(), typeof fine === 'function' ? fine() : fine); if (posed) posed.assign(r.root); (positionLocal as any).assign(r.position); (normalLocal as any).assign(r.normal); if (r.old) (positionPrevious as any).assign(r.old); },
}; };
