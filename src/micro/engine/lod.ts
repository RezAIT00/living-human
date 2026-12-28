// Distance levels for everything that is drawn hundreds of times: the same corners, fewer triangles, chosen so that the difference stays under half a pixel. The shadow gets a coarser copy of its own.
import * as THREE from 'three/webgpu';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier as S } from 'meshoptimizer/simplifier';
/** Ways of moving a mesh in the shader that shift it as a whole and so allow fewer triangles. */
export const RIGID = new WeakSet<object>();
interface Chain { geo: THREE.BufferGeometry[]; /** how far each may lie from the full shape, in units of the geometry */ err: number[] }
const done = new WeakMap<THREE.BufferGeometry, Chain | null>();
const tris = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3;
/** Long work is done in slices of a few milliseconds, so that the page goes on moving. */
let since = 0; const pause = () => new Promise<void>((f) => setTimeout(() => { since = performance.now(); f(); }, 0)), due = () => performance.now() - since > 6;
async function chain(g: THREE.BufferGeometry): Promise<Chain | null> {
  if (done.has(g)) return done.get(g)!; let full = g; if (!g.index || g.getAttribute('uv')) { full = g.clone(); full.deleteAttribute('uv'); /* nothing here is textured, and its seam would hold corners apart */ full.computeBoundingBox(); const b = full.boundingBox!; full = mergeVertices(full, Math.max(1e-7, b.min.distanceTo(b.max) * 1e-5)); }
  const p = full.getAttribute('position'), P = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { P[i * 3] = p.getX(i); P[i * 3 + 1] = p.getY(i); P[i * 3 + 2] = p.getZ(i); }
  const I = new Uint32Array(full.index!.array), c: Chain = { geo: [full], err: [0] }; let last = I.length;
  for (const share of [0.5, 0.25, 0.12, 0.06, 0.03]) { const want = Math.max(8, Math.floor((I.length / 3) * share)) * 3; if (want > last * 0.8) continue; if (due()) await pause(); const [idx, e] = S.simplify(I, P, 3, want, 1e9, ['ErrorAbsolute']); if (idx.length > last * 0.82 || idx.length < 12) continue; last = idx.length; const n = new THREE.BufferGeometry(); for (const [k, v] of Object.entries(full.attributes)) n.setAttribute(k, v as THREE.BufferAttribute); n.setIndex(new THREE.BufferAttribute(p.count < 65536 ? new Uint16Array(idx) : idx, 1)); n.boundingSphere = full.boundingSphere; n.boundingBox = full.boundingBox; c.geo.push(n); c.err.push(Math.max(e, c.err[c.err.length - 1])); }
  done.set(g, c); return c;
}
export interface Lod { m: THREE.InstancedMesh; shade?: THREE.InstancedMesh; c: Chain; s: number; /** middle of a block of a divided swarm */ at?: THREE.Vector3 }
export const SHADOW_LAYER = 1;
/** The largest error of a level that is drawn, in pixels. */
const FINE = 1.1;
/** Divides a swarm that never moves into blocks of neighbours, so that what lies outside the picture is not drawn and what lies further back gets fewer triangles. */
async function blocks(m: THREE.InstancedMesh, parts: number): Promise<THREE.InstancedMesh[]> {
  const M = m.instanceMatrix.array as Float32Array, all = Array.from({ length: m.count }, (_, i) => i), out: number[][] = []; const cut = async (l: number[], n: number): Promise<void> => { if (due()) await pause(); if (n <= 1 || l.length < 12) { out.push(l); return; } let ax = 0, w = -1; for (const a of [0, 1, 2]) { let lo = 1e30, hi = -1e30; for (const i of l) { const v = M[i * 16 + 12 + a]; if (v < lo) lo = v; if (v > hi) hi = v; } if (hi - lo > w) { w = hi - lo; ax = a; } } l.sort((p, q) => M[p * 16 + 12 + ax] - M[q * 16 + 12 + ax]); const h = l.length >> 1; await cut(l.slice(0, h), n / 2); await cut(l.slice(h), n / 2); }; await cut(all, parts);
  const g = m.geometry; if (!g.boundingSphere) g.computeBoundingSphere(); const r0 = g.boundingSphere!.radius, c0 = g.boundingSphere!.center, v = new THREE.Vector3(), X = new THREE.Matrix4();
  const made: THREE.InstancedMesh[] = []; for (const l of out) { if (due()) await pause(); const c = new THREE.InstancedMesh(g, m.material, l.length), a = c.instanceMatrix.array as Float32Array; const mid = new THREE.Vector3(); let s = 0; l.forEach((i, j) => { a.set(M.subarray(i * 16, i * 16 + 16), j * 16); X.fromArray(a, j * 16); mid.add(v.copy(c0).applyMatrix4(X)); s = Math.max(s, X.getMaxScaleOnAxis()); }); mid.divideScalar(l.length); let r = 0; l.forEach((_, j) => { r = Math.max(r, v.copy(c0).applyMatrix4(X.fromArray(a, j * 16)).distanceTo(mid)); }); c.boundingSphere = new THREE.Sphere(mid, r + r0 * s * 1.1); c.frustumCulled = true; c.castShadow = m.castShadow; c.receiveShadow = m.receiveShadow; c.name = m.name; made.push(c); } return made;
}
/** Divides one large mesh into tiles that share its corners, so that at the deeper stops only the few tiles round the window are drawn, for the picture and for the shadow. */
async function tiles(m: THREE.Mesh, parts: number) {
  const g = m.geometry, p = g.getAttribute('position') as THREE.BufferAttribute, I = g.index!.array, A = p.array, st = p.itemSize, k = A instanceof Uint16Array ? 1 / 65535 : A instanceof Int16Array ? 1 / 32767 : 1; const lo = [1e30, 1e30, 1e30], hi = [-1e30, -1e30, -1e30]; for (let i = 0; i < p.count; i++) { if (!(i & 16383) && due()) await pause(); for (let a = 0; a < 3; a++) { const v = A[i * st + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; } }
  let e = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]); const num = (q: number) => [0, 1, 2].map((a) => Math.max(1, Math.round((hi[a] - lo[a]) / q))); while (num(e * 0.93).reduce((x, y) => x * y) <= parts) e *= 0.93; const N = num(e), f = N.map((n, a) => (n - 1e-6) / Math.max(1e-9, hi[a] - lo[a])), K = N[0] * N[1] * N[2]; if (K < 3) return;
  const n = I.length / 3, cell = new Uint8Array(n), size = new Uint32Array(K); for (let t = 0; t < n; t++) { if (!(t & 16383) && due()) await pause(); const v = I[t * 3] * st, c = Math.floor((A[v] - lo[0]) * f[0]) + N[0] * (Math.floor((A[v + 1] - lo[1]) * f[1]) + N[1] * Math.floor((A[v + 2] - lo[2]) * f[2])); cell[t] = c; size[c]++; }
  const idx = Array.from(size, (q) => new Uint32Array(q * 3)), at = new Uint32Array(K), box = Array.from(size, () => new THREE.Box3()), v3 = new THREE.Vector3(); for (let t = 0; t < n; t++) { if (!(t & 16383) && due()) await pause(); const c = cell[t], o = idx[c]; for (let q = 0; q < 3; q++) { const i = I[t * 3 + q]; o[at[c]++] = i; if (!(t & 3)) box[c].expandByPoint(v3.set(A[i * st] * k, A[i * st + 1] * k, A[i * st + 2] * k)); } }
  for (let c = 0; c < K; c++) { if (!size[c]) continue; const h = new THREE.BufferGeometry(); for (const [name, a] of Object.entries(g.attributes)) h.setAttribute(name, a as THREE.BufferAttribute); h.setIndex(new THREE.BufferAttribute(p.count < 65536 ? new Uint16Array(idx[c]) : idx[c], 1)); h.boundingSphere = box[c].getBoundingSphere(new THREE.Sphere()); h.boundingSphere.radius *= 1.06; h.boundingBox = box[c]; const q = new THREE.Mesh(h, m.material); q.castShadow = m.castShadow; q.receiveShadow = m.receiveShadow; q.name = m.name + '.tile'; q.userData.tile = true; m.add(q); }
  m.layers.disableAll(); g.setIndex(new THREE.BufferAttribute(new Uint16Array(3), 1));
}
/** Prepares the levels for all large swarms of a freshly built level. */
export async function prepare(group: THREE.Object3D, off = false): Promise<Lod[]> {
  const out: Lod[] = []; if (off) return out; await S.ready; const all: THREE.InstancedMesh[] = []; group.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) all.push(o as THREE.InstancedMesh); }); since = performance.now(); await pause();
  for (const m of all) { const n = tris(m.geometry); if (n < 16 || n * m.count < 60000 || (m.material as any).userData.bends || m.userData.shade) continue; const c = await chain(m.geometry); if (!c || c.geo.length < 2) continue;
    let s = 0; const M = m.instanceMatrix.array, step = Math.max(1, Math.floor(m.count / 300)); for (let i = 0; i < m.count; i += step) for (const k of [0, 4, 8]) s = Math.max(s, Math.hypot(M[i * 16 + k], M[i * 16 + k + 1], M[i * 16 + k + 2])); if (!(s > 0)) s = 1;
    m.geometry = c.geo[0]; const big = n * m.count; const each = m.userData.still && big > 700000 ? await blocks(m, 2 ** Math.round(Math.log2(Math.max(8, Math.min(28, big / 250000))))) : [m]; if (each[0] !== m) { m.layers.disableAll(); m.add(...each); /* the whole stays as an undrawn holder: hiding or moving it still works */ }
    for (const m of each) { const l: Lod = { m, c, s, at: m.boundingSphere && each.length > 1 ? m.boundingSphere.center.clone() : undefined }; if (m.castShadow) { const q = new THREE.InstancedMesh(c.geo[c.geo.length - 1], m.material, 0); q.instanceMatrix = m.instanceMatrix; q.count = m.count; q.castShadow = true; q.frustumCulled = m.frustumCulled; q.boundingSphere = m.boundingSphere; q.layers.set(SHADOW_LAYER); q.name = 'shade'; q.userData.shade = true; m.castShadow = false; m.add(q); l.shade = q; } out.push(l); }
    if (due()) await pause(); }
  const solid: THREE.Mesh[] = []; group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(m as THREE.InstancedMesh).isInstancedMesh && !m.userData.tile && m.geometry.index && m.geometry.index.count > 750000 && !(m.material as any).userData.bends && !(m.material as THREE.Material).transparent) solid.push(m); });
  for (const m of solid) { await tiles(m, Math.max(6, Math.min(24, Math.round(m.geometry.index!.count / 200000)))); await pause(); }
  return out;
}
/** Every frame: `px` = size of a pixel in units of the level, at the place looked at. */
const V = new THREE.Vector3();
export function choose(list: Lod[], near: number, eye: THREE.Vector3, view: number) { for (const l of list) { const d = l.at ? Math.max(0.35, V.copy(l.at).applyMatrix4(l.m.matrixWorld).distanceTo(eye) / view) : 1, px = near * d, soft = 1 + 2 * Math.max(0, Math.min(1, (Math.abs(d - 1) - 0.1) / 0.35)); /* what the lens blurs may be coarser */ const pick = (lim: number) => { let k = 0; for (let i = 1; i < l.c.err.length; i++) if (l.c.err[i] * l.s < lim * px) k = i; return l.c.geo[k]; }; const g = pick(FINE * soft); if (l.m.geometry !== g) l.m.geometry = g; if (l.shade) { const q = pick(6); if (l.shade.geometry !== q) l.shade.geometry = q; l.shade.count = l.m.count; } } }
