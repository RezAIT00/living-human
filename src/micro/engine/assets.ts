import { fetchAsset } from '@/core/assets';
import * as THREE from 'three/webgpu';
import { unpack, type Unpacked } from './unpack';
export interface Baked { geometry: THREE.BufferGeometry; lo: [number, number, number]; ext: number }
const cache = new Map<string, Promise<Map<string, Baked | Float32Array>>>();
const fileOf = new WeakMap<THREE.BufferGeometry, string>();
/** Drop the copy in memory of the file a geometry came from; the next load reads it again. */
export const forget = (g: THREE.BufferGeometry) => { const f = fileOf.get(g); if (f) cache.delete(f); };
const url = (f: string) => `assets/micro/${f}`;
/** Unpacking a mesh of a million corners takes a tenth of a second or more, so it is done beside the page; if the browser allows no worker, on the page itself. */
let helper: Worker | null | undefined, count = 0; const open = new Map<number, { ok: (u: Unpacked) => void; no: (e: Error) => void }>();
function decode(verts: number, indices: number, a: Uint8Array, b: Uint8Array): Promise<Unpacked> {
  if (helper === undefined) { try { helper = typeof Worker === 'undefined' ? null : new Worker(new URL('./unpack.worker.ts', import.meta.url), { type: 'module' }); } catch { helper = null; }
    if (helper) { helper.onmessage = (e) => { const q = open.get(e.data.id); open.delete(e.data.id); if (e.data.error) q?.no(new Error(e.data.error)); else q?.ok(e.data.u); }; helper.onerror = (e) => { e.preventDefault?.(); helper = null; for (const q of open.values()) q.no(new Error('no worker')); open.clear(); }; } }
  if (!helper) return unpack(verts, indices, a, b); const w = helper, id = ++count, a2 = a.slice(), b2 = b.slice();
  return new Promise<Unpacked>((ok, no) => { open.set(id, { ok, no }); w.postMessage({ id, verts, indices, a: a2, b: b2 }, [a2.buffer, b2.buffer]); }).catch(() => unpack(verts, indices, a, b));
}
/** Reads a .mbin written by src/micro/bake/bake.ts. Positions are quantised 0..1: place with lo + ext * p (see place()). */
export function loadBin(file: string) {
  let p = cache.get(file); if (p) return p;
  p = (async () => {
    const r = await fetchAsset(url(file + '.mbin')); if (!r.ok) throw new Error(`micro asset ${file}: ${r.status}`); const b = await r.arrayBuffer(); const dv = new DataView(b); if (dv.getUint32(0, true) !== 0x4d425631) throw new Error(`micro asset ${file}: not a baked file`); const n = dv.getUint32(4, true);
    const metas = JSON.parse(new TextDecoder().decode(new Uint8Array(b, 8, n))); const out = new Map<string, Baked | Float32Array>();
    for (const m of metas) {
      const src = m.at.map(([o, l]: number[]) => new Uint8Array(b, 8 + n + o, l)); if (m.kind === 'floats') { out.set(m.name, new Float32Array(src[0].slice().buffer)); continue; }
      const { pos, nor, surf, mid, index } = await decode(m.verts, m.indices, src[0], src[1]);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 4, true)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true)); g.setAttribute('surf', new THREE.BufferAttribute(surf, 4, true)); g.setAttribute('mid', new THREE.BufferAttribute(mid, 4, true)); g.setIndex(new THREE.BufferAttribute(index, 1));
      g.boundingBox = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0.5, 0.5, 0.5), 0.87); out.set(m.name, { geometry: g, lo: m.lo, ext: m.ext }); fileOf.set(g, file);
    }
    return out;
  })(); cache.set(file, p); return p;
}
export const loadMesh = async (scene: string, part: string) => (await loadBin(`${scene}.${part}`)).get(part) as Baked;
export const loadData = async (scene: string) => (await loadBin(`${scene}.data`)) as Map<string, Float32Array>;
