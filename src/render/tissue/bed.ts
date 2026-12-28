/**
 * What lies between the organs in an opened chest or belly. Nobody ever looks into empty space there: loose fat fills every gap.
 * A sheet behind the opening follows the label volume: a few millimetres behind the organs that are drawn, on the front face of the ones that are not
 * (diaphragm, windpipe, spine), and across the gaps in between it sags like fat does.
 */
import * as THREE from 'three/webgpu';
import { attribute, dot, float, mix, normalGeometry, normalize, positionGeometry, smoothstep, varying, vec3 } from '../tsl';
import type { Ctx } from '../../core/contracts';
import { BodyMaterial } from '../shared';
import { LI, W, bump, capillaries, flatten, n3, triLayer } from './lib';
import { sampleStructure } from './labels';
import { operated } from './lamp';

type At = (f: number) => { p: THREE.Vector3; n: THREE.Vector3; dep: number; half: number };
export interface Bed { mesh: THREE.SkinnedMesh; ids: number[]; seen: string; L: number }
/** outer colour of what the sheet may have to stand in for */
const FACE: Record<string, [number, number, number]> = {
  fat: [0.74, 0.47, 0.17], muscle: [0.30, 0.055, 0.04], liver: [0.20, 0.042, 0.026], spleen: [0.15, 0.028, 0.04], airway: [0.62, 0.46, 0.38], cartilage: [0.66, 0.60, 0.52], artery: [0.62, 0.31, 0.23], vein: [0.13, 0.08, 0.15], gland: [0.60, 0.36, 0.20], oesophagus: [0.44, 0.16, 0.13],
  stomach: [0.60, 0.33, 0.27], small_bowel: [0.62, 0.34, 0.27], large_bowel: [0.60, 0.39, 0.31], pancreas: [0.68, 0.42, 0.24], gallbladder: [0.16, 0.20, 0.07], bladder: [0.60, 0.40, 0.34], kidney_cortex: [0.26, 0.06, 0.045], adrenal: [0.66, 0.42, 0.14], bone_cortical: [0.70, 0.58, 0.44], ligament: [0.68, 0.58, 0.46], lung: [0.62, 0.33, 0.29], myocardium: [0.30, 0.05, 0.04],
};
const BELLY = new Set(['liver', 'gallbladder', 'pancreas', 'spleen', 'kidney_cortex', 'stomach', 'small_bowel', 'large_bowel', 'adrenal']);
/** Moves the matrix of one organ in `S` (world times inverse bind, 16 numbers a bone) to what the packing may follow: how far the organ has gone from its vertebra, up to 35 mm as with a breath. A pull on it counts less and less, and from 60 mm on, lifted out by the surgeon, not at all: the packing stays in the man. Its turning and stretching are left out. */
const P0 = new THREE.Matrix4(), Q0 = new THREE.Matrix4(), V0 = new THREE.Vector3();
export function ride(S: Float32Array, organ: number, vertebra: number, at: THREE.Vector3) {
  P0.fromArray(S, vertebra * 16); Q0.copy(P0).invert().multiply(new THREE.Matrix4().fromArray(S, organ * 16)); V0.copy(at).applyMatrix4(Q0).sub(at); const d = V0.length(), t = Math.max(0, Math.min(1, (d - 0.035) / 0.025)), w = d === d ? 1 - t * t * (3 - 2 * t) : 0; if (w === 0) V0.set(0, 0, 0); else V0.multiplyScalar(w);
  P0.multiply(Q0.makeTranslation(V0.x, V0.y, V0.z)).toArray(S, organ * 16);
}
class Packing extends THREE.Skeleton {
  private riders: { b: number; p: number; at: THREE.Vector3 }[] = [];
  constructor(private base: THREE.Skeleton, organs: number[]) { super(base.bones, base.boneInverses); for (const b of organs) { const p = base.bones.indexOf(base.bones[b]?.parent as THREE.Bone); if (p >= 0) this.riders.push({ b, p, at: new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(base.boneInverses[b]).invert()) }); } }
  /** The common skeleton is only read here: bringing it up to date a second time in a frame would wipe out the speeds the temporal filter needs. */
  override update() { const S = this.boneMatrices as Float32Array, n = this.bones.length * 16; S.set((this.base.boneMatrices as Float32Array).subarray(0, n)); for (const r of this.riders ?? []) ride(S, r.b, r.p, r.at); if (this.boneTexture) this.boneTexture.needsUpdate = true; }
}
const LAT = 0.085, OVER = 0.03, STEP = 0.003, REACH = 0.125;

let mat: BodyMaterial | null = null;
const PLEURA = [0.47, 0.195, 0.155];
export function bedMaterial() {
  if (mat) return mat; const m = new BodyMaterial({ side: THREE.DoubleSide }, { structures: false }), p = varying(positionGeometry, 'vRestP') as any, a = varying(attribute('bed', 'vec4') as any, 'vBed') as any;
  const q = p.add(n3(p, 24).xyz.sub(0.5).mul(0.005)), lob = n3(q, 17).toVar(), small = n3(q.add(0.3), 44).toVar(), big = n3(p, 7).toVar(), fine = n3(p, 130), flat = normalize((varying(normalGeometry, 'vBedN') as any).add(vec3(0, 0, 1e-9))), v = capillaries(p, flat, 0.030, 1), v2 = capillaries(p.add(1.3), flat, 0.012, 0.8);
  const dome = smoothstep(0, 0.38, lob.g), dome2 = smoothstep(0, 0.42, small.g), ph = triLayer(p.add(n3(p, 9).xyz.sub(0.5).mul(0.012)), flat, float(LI.fat_visceral), float(0.75)).toVar(), fatC = mix(mix(vec3(0.83, 0.50, 0.215), vec3(0.91, 0.63, 0.34), lob.b), ph.rgb.mul(vec3(1.12, 0.94, 0.80)), 0.7).mul(dome.mul(0.20).add(0.84)).mul(dome2.mul(0.10).add(0.92));
  // areolar tissue over the fat: a thin moist web, pinker where it is rubbed
  const web = smoothstep(0.42, 0.72, big.r.mul(0.65).add(small.r.mul(0.35))), organ = a.xyz.mul(big.r.mul(0.4).add(0.8)).mul(fine.r.mul(0.18).add(0.91)), fat = a.w.clamp(0, 1);
  let col: any = mix(organ, mix(fatC, vec3(0.60, 0.30, 0.22), web.mul(0.42)), fat); col = mix(col, vec3(0.42, 0.06, 0.05), v2.mul(0.13).mul(fat.mul(0.7).add(0.3))); col = mix(col, mix(vec3(0.36, 0.03, 0.03), vec3(0.12, 0.05, 0.11), lob.b), v.mul(0.50).mul(fat.mul(0.6).add(0.4)));
  const h = mix(big.r.mul(0.0010).add(fine.r.mul(0.00008)), dome.mul(0.0009).add(dome2.mul(0.0002)).add(ph.w.mul(0.0007)), fat).add(v.mul(0.0002));
  (m as any).colorNode = col.clamp(0.003, 0.94); (m as any).roughnessNode = float(0.40).add(fine.r.sub(0.5).mul(0.15)); (m as any).metalnessNode = float(0); (m as any).normalNode = bump(h); m.ior = 1.42;
  (m as any).clearcoatNode = float(0.6).mul(W.wetness); (m as any).clearcoatRoughnessNode = float(0.20).add(big.b.mul(0.12)); operated(m, p, { coat: 0.5, coatRough: 0.24, firm: 0.3 }); m.scatterMm = 2.0; m.name = 'tissue bed'; void dot; return (mat = flatten(m) as BodyMaterial);
}

/** Runs in pieces of a few milliseconds: in one go it held a frame up for 50 to 90 ms. */
export function* buildBed(ctx: Ctx, wall: THREE.SkinnedMesh, cols: number, rows: number, at: At, L: number, wallT: (f: number) => number): Generator<void, Bed | null> {
  const A = ctx.services.anatomy, mid = at(0.5).p; if (!A || mid.y > 1.47 || mid.y < 0.84 || Math.abs(mid.x) > 0.2) return null;      // only the trunk has cavities with loose fat
  const nu = Math.round((L + 2 * OVER) / STEP) + 1, nv = Math.round(2 * LAT / STEP) + 1, N = nu * nv;
  // 0 = body wall or loose fat, 1 = an organ that is drawn, 2 = an organ that is not
  const cls = new Map<number, number>(), organ = new Set(['liver', 'gallbladder', 'pancreas', 'spleen', 'kidney_cortex', 'stomach', 'small_bowel', 'large_bowel', 'oesophagus', 'mucosa', 'bladder', 'myocardium', 'lung', 'airway', 'adrenal', 'gland', 'artery', 'vein']);
  const kind = (id: number) => { let k = cls.get(id); if (k === undefined) { const s = A.byId(id); k = !s || !(organ.has(s.tissue) || s.key === 'diaphragm' || /vertebra/.test(s.key) && s.tissue === 'bone_cortical') ? 0 : A.state.get(id).opacity > 0.5 ? 1 : 2; cls.set(id, k); } return k; };
  // an opened chest ends at the diaphragm: what lies below it stays behind its own sheet of fat
  const chest = wall.userData.procedure === 'sternotomy' || !!wall.userData.saw;
  const belly = wall.userData.procedure === 'laparotomy';
  const RIDES: Record<string, string> = { liver: 'liver', gallbladder: 'liver', stomach: 'stomach', spleen: 'spleen', pancreas: 'pancreas', small_bowel: 'bowel', large_bowel: 'colon' }, boneOf = (t: string) => (RIDES[t] ? wall.skeleton.bones.findIndex((q) => q.name === RIDES[t]) : -1);
  const D = new Float32Array(N).fill(NaN), C = new Float32Array(N * 4), slide = new Float32Array(N), own = new Int16Array(N).fill(-1), base = new Float32Array(N * 3), nrm = new Float32Array(N * 3), back = new Float32Array(N), e = new THREE.Vector3(), b = new THREE.Vector3(), o = new THREE.Vector3();
  for (let i = 0; i < nu; i++) {
    if (i % 6 === 5) yield; const s = i * STEP - OVER, f = Math.max(0, Math.min(1, s / L)), q = at(f), beyond = s < 0 ? s : s > L ? s - L : 0; e.copy(at(Math.min(1, f + 0.05)).p).sub(at(Math.max(0, f - 0.05)).p).normalize(); b.crossVectors(e, q.n).normalize(); o.copy(q.p).addScaledVector(e, beyond); const w0 = Math.min(0.06, wallT(f)) + 0.002;
    for (let j = 0; j < nv; j++) {
      const k = i * nv + j, x = j * STEP - LAT, X = o.x + b.x * x, Y = o.y + b.y * x, Z = o.z + b.z * x; base[3 * k] = X; base[3 * k + 1] = Y; base[3 * k + 2] = Z; nrm[3 * k] = q.n.x; nrm[3 * k + 1] = q.n.y; nrm[3 * k + 2] = q.n.z; C[4 * k] = FACE.fat[0]; C[4 * k + 1] = FACE.fat[1]; C[4 * k + 2] = FACE.fat[2]; C[4 * k + 3] = 1;
      let dome = 0;
      for (let y = w0; y < REACH; y += 0.002) { if (dome && y > dome + 0.045) break; const id = sampleStructure(X + q.n.x * y, Y + q.n.y * y, Z + q.n.z * y); if (!id) continue; const t = A.byId(id)?.tissue ?? ''; if (chest && (t === 'lung' || t === 'gland' || t === 'fat')) continue; const c = kind(id); if (!c) continue; const aside = belly && (t === 'lung' || t === 'myocardium' || A.byId(id)?.key === 'diaphragm'); if (dome && (aside || c !== 1)) continue; if (aside) { dome = D[k] = y; const g = FACE.muscle; C[4 * k] = g[0]; C[4 * k + 1] = g[1]; C[4 * k + 2] = g[2]; C[4 * k + 3] = 0; continue; } if (t === 'liver' || t === 'gallbladder') slide[k] = 0.027; else if (t === 'spleen' || t === 'stomach' || t === 'pancreas') slide[k] = 0.015; if (chest && (BELLY.has(t) || t === 'muscle')) { D[k] = y + (t === 'muscle' ? 0.045 : 0.014); break; }      /* the diaphragm and the liver under it sink by up to 27 mm with a deep breath, the sheet hangs on the wall: nearer than that it cut through them in strips */
        if (c === 1) { if (!chest) own[k] = boneOf(t); D[k] = y + (chest ? (t === 'myocardium' ? 0.040 : t === 'artery' || t === 'vein' ? 0.034 : 0.006) : t === 'myocardium' || t === 'lung' ? 0.010 : 0.005); back[k] = 1; if (chest) { C[4 * k] = 0.50; C[4 * k + 1] = 0.26; C[4 * k + 2] = 0.21; C[4 * k + 3] = 0.12; } } else { D[k] = y; const g = FACE[t] ?? FACE.muscle; C[4 * k] = g[0]; C[4 * k + 1] = g[1]; C[4 * k + 2] = g[2]; C[4 * k + 3] = 0; } break; }
    }
  }
  /* Behind an organ of the belly the sheet hangs on the bone of that organ, so it rides along with every breath and never comes through its surface. Beside it the sheet hangs on the wall: there it has to clear the organ that comes down (the liver by up to 27 mm, stomach and spleen by half of that) or rises again when he breathes out. */
  const need = new Float32Array(N); if (!chest) { const up = at(0.9).p.y - at(0.1).p.y, along = Math.abs(up) > 0.6 * 0.8 * L, dir = up > 0 ? 1 : -1, far = new Map<number, number>();
    // above the end of the sheet the label volume is asked directly: the dome of the liver comes down from there
    const past = (i: number, j: number) => { const key = i * 1000 + j; let d = far.get(key); if (d !== undefined) return d; d = NaN; const s = i * STEP - OVER, f = s < 0 ? 0 : 1, q = at(f), x = j * STEP - LAT; e.copy(at(Math.min(1, f + 0.05)).p).sub(at(Math.max(0, f - 0.05)).p).normalize(); b.crossVectors(e, q.n).normalize(); o.copy(q.p).addScaledVector(e, s < 0 ? s : s - L).addScaledVector(b, x); for (let y = 0.01; y < REACH; y += 0.002) if (A.byId(sampleStructure(o.x + q.n.x * y, o.y + q.n.y * y, o.z + q.n.z * y))?.tissue === 'liver') { d = y; break; } far.set(key, d); return d; };
    if (along) for (let i = 0; i < nu; i++) { if (i % 12 === 11) yield; for (let j = 0; j < nv; j++) { const k = i * nv + j; for (let r = -5; r <= 10; r++) { if (!r) continue; const y = i + dir * r; if (y < 0 || y >= nu) { if (r > 0 && own[k] !== boneOf('liver')) { const q = past(y, j); if (q === q) need[k] = Math.max(need[k], q + 0.002); } continue; }
      for (let c = -1; c <= 1; c++) { const x = j + c, q = y * nv + x; if (x < 0 || x >= nv || !slide[q] || !back[q] || own[q] === own[k] || Math.abs(r) * STEP > (r > 0 ? slide[q] + 0.003 : slide[q] * 0.55)) continue; need[k] = Math.max(need[k], D[q] + 0.002); } } } } }
  const step = (F: Float32Array, G: Float32Array, n: number, fn: (k: number, c: number, near: number[]) => number) => { for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) for (let c = 0; c < n; c++) { const k = i * nv + j, a = [i ? k - nv : k, i < nu - 1 ? k + nv : k, j ? k - 1 : k, j < nv - 1 ? k + 1 : k]; G[k * n + c] = fn(k * n + c, c, a.map((x) => F[x * n + c])); } return G; };
  let F: Float32Array = D, any = false; for (const v of D) if (v === v) { any = true; break; } if (!any) return null;
  for (let r = 0; r < Math.max(nu, nv) && F.some((v) => v !== v); r++) { F = step(F, new Float32Array(N), 1, (k, _, a) => { if (F[k] === F[k]) return F[k]; const g = a.filter((v) => v === v); return g.length ? g.reduce((x, y) => x + y, 0) / g.length : NaN; }); if (r % 3 === 2) yield; }
  yield;
  // a deep crevice is packed with fat: no more than 20 mm below what stands beside it (15 mm around)
  let M: Float32Array = F.slice(); for (let r = 0; r < 5; r++) { M = step(M, new Float32Array(N), 1, (k, _, a) => Math.min(M[k], ...a)); yield; } for (let r = 0; r < 6; r++) { M = step(M, new Float32Array(N), 1, (k, _, a) => (M[k] * 2 + a[0] + a[1] + a[2] + a[3]) / 6); yield; }
  for (let k = 0; k < N; k++) if (F[k] > M[k] + (chest ? 0.045 : 0.020)) { F[k] = M[k] + (chest ? 0.045 : 0.020); if (!back[k] && !chest) { C[4 * k] = FACE.fat[0]; C[4 * k + 1] = FACE.fat[1]; C[4 * k + 2] = FACE.fat[2]; C[4 * k + 3] = 1; } }
  for (let r = 0; r < 4; r++) { F = step(F, new Float32Array(N), 1, (k, _, a) => Math.max(back[k] ? D[k] - 0.002 : 0, (F[k] * 2 + a[0] + a[1] + a[2] + a[3]) / 6)); yield; }
  // a point beside an organ, with no organ of its own, goes down to that organ's level: halfway up it would pierce the surface as a thin straight line
  { const G = F.slice(); for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const k = i * nv + j; if (back[k] || D[k] === D[k]) continue; for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) { const y = i + a, x = j + c; if (y < 0 || x < 0 || y >= nu || x >= nv) continue; const q = y * nv + x; if (back[q]) G[k] = Math.max(G[k], D[q] - 0.001); } } F = G; }
  // where one organ lies in front of the next, the sheet drops to the far one 12 mm before the edge: organs shift with every breath, the label volume does not, and a step just past the edge stood out as a thin straight line
  if (!chest) { const G = F.slice(); for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const k = i * nv + j; if (!back[k]) continue; for (let a = -4; a <= 4; a++) for (let c = -4; c <= 4; c++) { const y = i + a, x = j + c; if (a * a + c * c > 17 || y < 0 || x < 0 || y >= nu || x >= nv) continue; const q = y * nv + x; if (back[q] && D[q] > D[k] + 0.006) G[k] = Math.max(G[k], D[q]); } } F = G; }
  if (!chest) for (let k = 0; k < N; k++) if (need[k] > F[k]) F[k] = need[k];
  if (chest || !belly && mid.y > 1.19) for (let k = 0; k < N; k++) if (C[4 * k + 3] > 0.05) { const x = Math.min(1, Math.max(0, (Math.abs(base[3 * k] + nrm[3 * k] * F[k]) - 0.048) / 0.026)), t = x * x * (3 - 2 * x); PLEURA.forEach((v, c) => { C[4 * k + c] += (v - C[4 * k + c]) * t; }); C[4 * k + 3] *= 1 - t; }
  let K: Float32Array = C; for (let r = 0; r < 2; r++) { K = step(K, new Float32Array(N * 4), 4, (k, _, a) => (K[k] * 2 + a[0] + a[1] + a[2] + a[3]) / 6); yield; }
  // never within 8 mm of the outer skin: the label volume is 0 outside the man
  const okay = new Int8Array(N), inside = (k: number) => { if (okay[k]) return okay[k] > 0; let y = F[k]; okay[k] = 1; for (let q = 0; q <= 4; q++) if (!sampleStructure(base[3 * k] + nrm[3 * k] * (y - q * 0.002), base[3 * k + 1] + nrm[3 * k + 1] * (y - q * 0.002), base[3 * k + 2] + nrm[3 * k + 2] * (y - q * 0.002))) { okay[k] = -1; break; } return okay[k] > 0; };
  yield;
  const P = new Float32Array(N * 3), SI = new Uint32Array(N * 4), SW = new Float32Array(N * 4), J = wall.geometry.attributes.skinIndex, V = wall.geometry.attributes.skinWeight, idx: number[] = [];
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const k = i * nv + j; for (let c = 0; c < 3; c++) P[3 * k + c] = base[3 * k + c] + nrm[3 * k + c] * F[k];
    const c = Math.max(0, Math.min(cols - 1, Math.round((i * STEP - OVER) / L * (cols - 1)))), v = c * rows + rows - 1; if (own[k] >= 0) { SI[4 * k] = own[k]; SW[4 * k] = 1; } else for (let q = 0; q < 4; q++) { SI[4 * k + q] = J.getComponent(v, q); SW[4 * k + q] = V.getComponent(v, q); }
    if (i < nu - 1 && j < nv - 1 && inside(k) && inside(k + 1) && inside(k + nv) && inside(k + nv + 1)) idx.push(k, k + 1, k + nv, k + 1, k + nv + 1, k + nv); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('bed', new THREE.BufferAttribute(K, 4)); g.setAttribute('skinIndex', new THREE.BufferAttribute(SI, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(SW, 4)); g.setIndex(idx); g.computeVertexNormals();
  const R = g.attributes.normal; let d = 0; for (let k = 0; k < N; k += 7) d += R.getX(k) * nrm[3 * k] + R.getY(k) * nrm[3 * k + 1] + R.getZ(k) * nrm[3 * k + 2]; if (d > 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } g.setIndex(idx); g.computeVertexNormals(); }      // it faces the opening
  const mesh = new THREE.SkinnedMesh(g, bedMaterial()); mesh.bind(chest ? wall.skeleton : new Packing(wall.skeleton, [...new Set(own)].filter((q) => q >= 0)), new THREE.Matrix4()); mesh.frustumCulled = false; mesh.receiveShadow = true; mesh.name = 'wound-bed'; mesh.renderOrder = 5;
  const ids = [...cls].filter(([, k]) => k > 0).map(([id]) => id).sort((x, y) => x - y); return { mesh, ids, seen: seenKey(ctx, ids), L };
}
export const seenKey = (ctx: Ctx, ids: number[]) => ids.map((id) => (ctx.services.anatomy!.state.get(id).opacity > 0.5 ? 1 : 0)).join('');
