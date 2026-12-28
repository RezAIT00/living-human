/** Fat on the heart lies where its vessels run: in the grooves between the chambers. Closeness of every heart vertex to the nearest coronary vessel, 1 at the vessel, 0 from 14 mm away. Branches thinner than 1.4 mm count as up to 6 mm further off: the trunks lie bedded in fat, the twigs run over bare muscle. */
import * as THREE from 'three/webgpu';
import type { Ctx } from '../../core/contracts';

const CORONARY = /coronary_(artery|sinus)|circumflex_artery_of_heart|anterior_interventricular_artery|cardiac_vein|inferior_vein_of_left_ventricle/, REACH = 0.014;
/**
 * Every heart, lung and brain carries the attribute from the start, empty, and gets its values once all vessels are there. Added later it came too late for whoever
 * had cut already: three writes a missing attribute into the shader as 0 and does not look again, so that heart stayed bare of fat for the whole visit.
 */
export const reserveEpi = (file: string, g: THREE.BufferGeometry) => { if (/myocardium|lung|brain_grey/.test(file) && !g.getAttribute('epi')) g.setAttribute('epi', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count), 1)); };
const put = (g: THREE.BufferGeometry, v: Float32Array) => { const a = g.getAttribute('epi') as THREE.BufferAttribute | undefined; if (a && a.count === v.length) { (a.array as Float32Array).set(v); a.needsUpdate = true; } else g.setAttribute('epi', new THREE.BufferAttribute(v, 1)); g.userData.epi = true; };
export function epicardium(a: NonNullable<Ctx['services']['anatomy']>) {
  const ids = new Set(a.atlas.structures.filter((s) => (s.tissue === 'artery' || s.tissue === 'vein') && CORONARY.test(s.key) && !s.key.startsWith('septal')).map((s) => s.id)), grid = new Map<string, number[]>();
  const cell = (x: number) => Math.floor(x / REACH);
  for (const { chunk, geometry: g } of a.chunks) if (chunk.tissueClass === 'artery' || chunk.tissueClass === 'vein') {
    const p = g.attributes.position, id = g.attributes._structureid, w = g.attributes._radius; for (let i = 0; i < p.count; i++) { if (!ids.has(id.getX(i))) continue; const k = `${cell(p.getX(i))},${cell(p.getY(i))},${cell(p.getZ(i))}`; let c = grid.get(k); if (!c) grid.set(k, (c = [])); c.push(p.getX(i), p.getY(i), p.getZ(i), w ? 0.006 * Math.max(0, Math.min(1, (0.0014 - Math.abs(w.getX(i))) / 0.0008)) : 0.003); }
  }
  for (const { chunk, geometry: g } of a.chunks) if (chunk.tissueClass === 'myocardium' && !g.userData.epi) {
    const p = g.attributes.position, out = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), X = cell(x), Y = cell(y), Z = cell(z); let b = REACH;
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (let w = -1; w <= 1; w++) { const c = grid.get(`${X + u},${Y + v},${Z + w}`); if (c) for (let k = 0; k < c.length; k += 4) { const q = Math.hypot(c[k] - x, c[k + 1] - y, c[k + 2] - z) + c[k + 3]; if (q < b) b = q; } }
      out[i] = 1 - b / REACH;
    }
    put(g, out);
  }
  // the brain: 1 in the depth of a sulcus, 0 on the crest of a gyrus. Each hemisphere is looked at from its own middle, direction by direction: a smooth skin is laid over the crests (closing, 9 degrees either way), and what lies below it is a groove. (Every gyrus is a closed body of its own, so the curvature of the mesh would only show their joints.)
  const cortex = new Set(a.atlas.structures.filter((s) => s.tissue === 'brain_grey' && /gyr|sulc|cuneus|lobule|_pole|insula|lat_fis|temporal_plane|opercul/.test(s.key)).map((s) => s.id)), LON = 180, LAT = 90, WIDE = 4;
  for (const { chunk, geometry: g } of a.chunks) if (chunk.tissueClass === 'brain_grey' && !g.userData.epi) {
    const p = g.attributes.position, id = g.attributes._structureid, N = p.count, e = new Float32Array(N);
    for (const side of [1, -1]) {
      const mine: number[] = [], lo = [9, 9, 9], hi = [-9, -9, -9]; for (let i = 0; i < N; i++) { if (p.getX(i) > 0 !== side > 0 || !cortex.has(id.getX(i))) continue; mine.push(i); for (let k = 0; k < 3; k++) { const v = p.getComponent(i, k); if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } } if (mine.length < 100) continue;
      const mid = lo.map((v, k) => (v + hi[k]) / 2), half = lo.map((v, k) => (hi[k] - v) / 2), cell = new Int32Array(mine.length), rad = new Float32Array(mine.length); let top: Float32Array = new Float32Array(LON * LAT);
      mine.forEach((i, m) => { const x = (p.getX(i) - mid[0]) / half[0], y = (p.getY(i) - mid[1]) / half[1], z = (p.getZ(i) - mid[2]) / half[2], r = Math.hypot(x, y, z) || 1e-6; rad[m] = r; const u = Math.min(LON - 1, Math.floor((Math.atan2(y, x) / (2 * Math.PI) + 0.5) * LON)), v = Math.min(LAT - 1, Math.floor(Math.acos(Math.max(-1, Math.min(1, z / r))) / Math.PI * LAT)); const c = (cell[m] = v * LON + u); if (r > top[c]) top[c] = r; });
      const sweep = (src: Float32Array, best: (a: number, b: number) => number, du: number, dv: number) => { const o = new Float32Array(LON * LAT); for (let v = 0; v < LAT; v++) { const n = dv ? WIDE : Math.min(LON / 2, Math.round(WIDE / Math.max(0.08, Math.sin((v + 0.5) / LAT * Math.PI)))); for (let u = 0; u < LON; u++) { let b = src[v * LON + u]; for (let k = -n; k <= n; k++) b = best(b, src[Math.max(0, Math.min(LAT - 1, v + k * dv)) * LON + (u + k * du + LON) % LON]); o[v * LON + u] = b; } } return o; };
      const wide = sweep(sweep(top, Math.max, 1, 0), Math.max, 0, 1), skin = sweep(sweep(wide, Math.min, 1, 0), Math.min, 0, 1), size = (half[0] + half[1] + half[2]) / 3;
      mine.forEach((i, m) => { const d = (skin[cell[m]] - rad[m]) * size, v = Math.max(0, Math.min(1, (d - 0.0010) / 0.0050)); e[i] = v * v * (3 - 2 * v); });
    }
    put(g, e);
  }
  // the fissures of the lung: closeness of every vertex to another lobe of the same lung, 1 where they touch, 0 from 7 mm
  for (const { chunk, geometry: g } of a.chunks) if (chunk.tissueClass === 'lung' && !g.userData.epi) {
    const p = g.attributes.position, id = g.attributes._structureid, R = 0.007, out = new Float32Array(p.count), grid2 = new Map<number, number[]>(), c = (x: number) => Math.floor(x / R) + 512, key = (x: number, y: number, z: number) => (x * 1024 + y) * 1024 + z;
    for (let i = 0; i < p.count; i++) { const k = key(c(p.getX(i)), c(p.getY(i)), c(p.getZ(i))); const l = grid2.get(k); l ? l.push(i) : grid2.set(k, [i]); }
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), X = c(x), Y = c(y), Z = c(z), me = id.getX(i), side = x > 0; let b = R * R;
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (let w = -1; w <= 1; w++) { const l = grid2.get(key(X + u, Y + v, Z + w)); if (l) for (const j of l) { if (id.getX(j) === me || p.getX(j) > 0 !== side) continue; const q = (p.getX(j) - x) ** 2 + (p.getY(j) - y) ** 2 + (p.getZ(j) - z) ** 2; if (q < b) b = q; } }
      out[i] = 1 - Math.sqrt(b) / R;
    }
    put(g, out);
  }
}
