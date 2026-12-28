// The way in to an organ: places on its surface that face the viewer, and whether the organ's own bulge gets between the camera and such a place anywhere along the ride. Kidney, spleen, lung, bladder and a loop of bowel all curve in front of parts of themselves.
import * as THREE from 'three/webgpu';
export interface Place { p: THREE.Vector3; n: THREE.Vector3; s: number }
/** One structure's own vertices and triangles, in rest metres. */
export class Shape {
  p: number[] = []; n: number[] = []; tri: number[] = [];
  add(g: THREE.BufferGeometry, structure: number) {
    const N = g.getAttribute('normal'), r = runs(g), I = g.index?.array; if (!r || !N) return; const P = r.pos, mine: [number, number, number][] = []; // from, to, place of its first corner in `p`
    for (let j = 0; j < r.corner.length; j += 3) if (r.corner[j] === structure) { const from = r.corner[j + 1], to = r.corner[j + 2]; mine.push([from, to, this.p.length]); for (let i = from; i < to; i++) { this.p.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); this.n.push(N.getX(i), N.getY(i), N.getZ(i)); } }
    const at = (i: number) => { for (const [a, b, o] of mine) if (i >= a && i < b) return o + (i - a) * 3; return -1; };
    if (I) for (let j = 0; j < r.tri.length; j += 3) if (r.tri[j] === structure) for (let i = r.tri[j + 1]; i < r.tri[j + 2]; i += 3) { const a = at(I[i]), b = at(I[i + 1]), c = at(I[i + 2]); if (a >= 0 && b >= 0 && c >= 0) this.tri.push(a, b, c); }
  }
  /** Best places first, at least `apart` metres from each other. The first one is always the best of all. */
  places(score: (p: THREE.Vector3, n: THREE.Vector3) => number, view: THREE.Vector3, apart: number, most: number): Place[] {
    const p = new THREE.Vector3(), n = new THREE.Vector3(), all: [number, number][] = [], out: Place[] = []; for (let i = 0; i < this.p.length; i += 3) all.push([score(p.fromArray(this.p, i), n.fromArray(this.n, i)), i]); all.sort((a, b) => b[0] - a[0]);
    for (const [s, i] of all) { if (out.length >= most) break; p.fromArray(this.p, i); n.fromArray(this.n, i); if (out.length && n.dot(view) < 0.5) continue; if (out.every((q) => q.p.distanceTo(p) >= apart)) out.push({ p: p.clone(), n: n.clone().normalize(), s }); } return out;
  }
  /** 0 on a broad smooth face, towards 1 on a tip, a fold or a thin edge, where the surface near the place looks the other way. */
  rough(at: Place, r: number): number { const P = this.p, N = this.n; let all = 0, same = 0; for (let i = 0; i < P.length; i += 3) { const x = P[i] - at.p.x, y = P[i + 1] - at.p.y, z = P[i + 2] - at.p.z; if (x * x + y * y + z * z > r * r) continue; all++; if (N[i] * at.n.x + N[i + 1] * at.n.y + N[i + 2] * at.n.z > 0.8) same++; } return all < 3 ? 0.5 : 1 - same / all; }
  /** First own surface met from `a` along unit `d`: how far, and whether it is met from inside: then the camera is within the organ, even if that wall lies beyond the way in. */
  hit(a: THREE.Vector3, d: THREE.Vector3): { t: number; inside: boolean } | null {
    const P = this.p, T = this.tri; let t = Infinity, inside = false; for (let i = 0; i < T.length; i += 3) { const A = T[i], B = T[i + 1], C = T[i + 2], ax = P[A], ay = P[A + 1], az = P[A + 2], ux = P[B] - ax, uy = P[B + 1] - ay, uz = P[B + 2] - az, vx = P[C] - ax, vy = P[C + 1] - ay, vz = P[C + 2] - az, qx = d.y * vz - d.z * vy, qy = d.z * vx - d.x * vz, qz = d.x * vy - d.y * vx, det = ux * qx + uy * qy + uz * qz; if (Math.abs(det) < 1e-14) continue; const f = 1 / det, wx = a.x - ax, wy = a.y - ay, wz = a.z - az, u = (wx * qx + wy * qy + wz * qz) * f; if (u < 0 || u > 1) continue; const rx = wy * uz - wz * uy, ry = wz * ux - wx * uz, rz = wx * uy - wy * ux, v = (d.x * rx + d.y * ry + d.z * rz) * f; if (v < 0 || u + v > 1) continue; const q = (vx * rx + vy * ry + vz * rz) * f; if (q > 0 && q < t) { t = q; inside = this.n[A] * d.x + this.n[A + 1] * d.y + this.n[A + 2] * d.z + this.n[B] * d.x + this.n[B + 1] * d.y + this.n[B + 2] * d.z + this.n[C] * d.x + this.n[C + 1] * d.y + this.n[C + 2] * d.z > 0; } }
    return t < Infinity ? { t, inside } : null;
  }
  /** Metres of the organ in front of the way in, seen from `eye`; 0 where the view is free. */
  covered(eye: THREE.Vector3, at: THREE.Vector3): number { const d = at.clone().sub(eye), l = d.length(), h = this.hit(eye, d.divideScalar(l)); if (!h) return 0; const gap = l - h.t; return h.inside ? l : gap > l * 0.12 + 0.002 ? gap : 0; }
}
/** Which part of a file belongs to which structure, as runs [structure, from, to) of corners and of triangle corners. Structures lie together in the files, so this is short, and the search below does not have to walk through the whole body. */
interface Runs { id: number[]; corner: number[]; tri: number[]; pos: ArrayLike<number> }
const runsOf = new WeakMap<THREE.BufferGeometry, Runs>();
function runs(g: THREE.BufferGeometry): Runs | undefined {
  const old = runsOf.get(g); if (old) return old; const id = g.getAttribute('_structureid') ?? g.getAttribute('_STRUCTUREID'), P = g.getAttribute('position') as THREE.BufferAttribute; if (!id) return undefined;
  const flat = (a: any, n: number): ArrayLike<number> => { if (!a.isInterleavedBufferAttribute && !a.normalized && a.itemSize === n) return a.array; const f = new Float32Array(a.count * n); for (let i = 0; i < a.count; i++) { f[i * n] = a.getX(i); if (n > 1) { f[i * n + 1] = a.getY(i); f[i * n + 2] = a.getZ(i); } } return f; };
  const ids = flat(id, 1), corner: number[] = [], tri: number[] = [], own: number[] = [], r: Runs = { id: own, corner, tri, pos: flat(P, 3) }; let k = -1; for (let i = 0; i < id.count; i++) { const q = Math.round(ids[i]); if (q !== k) { if (k >= 0) corner.push(k, corner.length ? corner[corner.length - 1] : 0, i); k = q; } } if (k >= 0) corner.push(k, corner.length ? corner[corner.length - 1] : 0, id.count);
  const I = g.index?.array; if (I) { k = -1; for (let i = 0; i < I.length; i += 3) { const q = Math.round(ids[I[i]]); if (q !== k) { if (k >= 0) tri.push(k, tri.length ? tri[tri.length - 1] : 0, i); k = q; } } if (k >= 0) tri.push(k, tri.length ? tri[tri.length - 1] : 0, I.length); } runsOf.set(g, r); return r;
}
/** One moment of the ride: eye, unit direction, distance to the way in, and the radius around it that has to be free. */
export interface Sight { a: THREE.Vector3; d: THREE.Vector3; l: number; w: number }
/** Marks in `cut` every structure of `near` that reaches into one of the cones between eye and way in. */
export function inTheWay(chunks: { chunk: { structures: number[] }; geometry: THREE.BufferGeometry }[], near: Uint8Array, rays: Sight[], cut: Uint8Array) {
  const n = rays.length, R = new Float64Array(n * 8); let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity; rays.forEach((r, i) => { R.set([r.a.x, r.a.y, r.a.z, r.d.x, r.d.y, r.d.z, r.l, r.w], i * 8); for (const [t, w] of [[0, 0], [r.l, r.w]]) { const x = r.a.x + r.d.x * t, y = r.a.y + r.d.y * t, z = r.a.z + r.d.z * t; x0 = Math.min(x0, x - w); y0 = Math.min(y0, y - w); z0 = Math.min(z0, z - w); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + w); z1 = Math.max(z1, z + w); } });
  /* `e` = 0: is this point inside a cone? Larger: could anything within `e` of it be? */
  const hits = (x: number, y: number, z: number, e: number) => { if (x < x0 - e || x > x1 + e || y < y0 - e || y > y1 + e || z < z0 - e || z > z1 + e) return false; for (let i = 0; i < R.length; i += 8) { const px = x - R[i], py = y - R[i + 1], pz = z - R[i + 2], l = R[i + 6], t = px * R[i + 3] + py * R[i + 4] + pz * R[i + 5]; if (t <= -e || t > l - 0.002 + e) continue; const w = R[i + 7] * (Math.min(t + e, l) / l) + e, q = px * px + py * py + pz * pz - t * t; if (q < w * w) return true; } return false; };
  for (const { chunk, geometry: g } of chunks) { if (!chunk.structures.some((k) => near[k] && !cut[k])) continue; const r = runs(g); if (!r) continue; const P = r.pos;
    for (let j = 0; j < r.corner.length; j += 3) { const k = r.corner[j]; if (!near[k] || cut[k]) continue; for (let i = r.corner[j + 1] * 3, end = r.corner[j + 2] * 3; i < end; i += 3) if (hits(P[i], P[i + 1], P[i + 2], 0)) { cut[k] = 1; break; } }
    /* a wide triangle can lie across the way with all three corners outside it */ const I = g.index?.array; if (I) for (let j = 0; j < r.tri.length; j += 3) { const k = r.tri[j]; if (!near[k] || cut[k]) continue; for (let i = r.tri[j + 1], end = r.tri[j + 2]; i < end && !cut[k]; i += 3) { const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3, ax = P[a], ay = P[a + 1], az = P[a + 2], bx = P[b] - ax, by = P[b + 1] - ay, bz = P[b + 2] - az, cx = P[c] - ax, cy = P[c + 1] - ay, cz = P[c + 2] - az, e = Math.sqrt(Math.max(bx * bx + by * by + bz * bz, cx * cx + cy * cy + cz * cz)); if (e < 0.004 || !hits(ax, ay, az, e)) continue; const m = Math.min(12, Math.ceil(e / 0.003)); for (let u = 0; u <= m && !cut[k]; u++) for (let v = 0; v <= m - u; v++) if (hits(ax + (bx * u + cx * v) / m, ay + (by * u + cy * v) / m, az + (bz * u + cz * v) / m, 0)) { cut[k] = 1; break; } } } }
}
/** Reads one file's runs ahead of time; false when it was known already. */
export const readAhead = (g: THREE.BufferGeometry) => !runsOf.has(g) && !!runs(g);
