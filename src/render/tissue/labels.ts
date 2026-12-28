import { fetchAsset } from '@/core/assets';
/**
 * The body as a volume: which structure is at this rest-pose point? (2 mm voxels, written by astra-atlas.)
 * The volume is 105 MB of long runs of the same number. Packed it is 2 MB (pipeline/textures/tissue/pack_labels.mjs) and is there before the first cut;
 * asked for as a whole at the first cut it came a second late, and until then a chest was open, hollow and its great vessels cut.
 */
import type { Ctx, StructureId, TissueId } from '../../core/contracts';
let data: Uint16Array | null = null, meta: { dims: [number, number, number]; origin: [number, number, number]; voxel: number }, job: Promise<void> | null = null;
const json = async (u: string) => { try { const r = await fetchAsset(u); return r.ok ? await r.json() : null; } catch { return null; } };
async function unpack(base: string) {
  const [mine, theirs] = await Promise.all([json(base + 'tissue/labels.json'), json(base + 'anatomy/labels.json')]); if (!mine?.sha || theirs && (theirs.version !== mine.version || String(theirs.dims) !== String(mine.dims) || String(theirs.origin) !== String(mine.origin))) return false;      // the atlas has moved on: read its own file
  const r = await fetchAsset(base + 'tissue/labels.pack'); if (!r.ok) return false; const n = mine.dims[0] * mine.dims[1] * mine.dims[2], out = new Uint8Array(n * 2), got = new Uint8Array(await r.arrayBuffer()), packed = got[0] === 0x1f && got[1] === 0x8b, all = new Blob([got]).stream();      // a server may have unpacked it on the way
  const from = (packed ? all.pipeThrough(new DecompressionStream('gzip') as any) : all).getReader() as ReadableStreamDefaultReader<Uint8Array>; let at = 0; for (;;) { const { done, value } = await from.read(); if (done) break; if (at + value.length > out.length) return false; out.set(value, at); at += value.length; }
  if (at !== out.length) return false; meta = mine; data = new Uint16Array(out.buffer); return true;
}
export const loadLabels = () => job ??= (async () => {
  if (await unpack(import.meta.env.BASE_URL + 'assets/').catch(() => false)) return; console.warn('[tissue] packed labels not usable, reading the whole volume');
  const base = import.meta.env.BASE_URL + 'assets/anatomy/'; meta = await (await fetchAsset(base + 'labels.json')).json();
  const b = await (await fetchAsset(base + 'labels.bin')).arrayBuffer(), n = meta.dims[0] * meta.dims[1] * meta.dims[2]; if (b.byteLength < n * 2) throw new Error('labels.bin is too short'); data = new Uint16Array(b, 0, n);
})().catch((e) => { job = null; throw e; });
export const labelsReady = () => !!data;
/** 0 outside the body or before loading */
export function sampleStructure(x: number, y: number, z: number): StructureId {
  if (!data) return 0; const { dims: [a, b, c], origin: o, voxel: v } = meta, i = Math.round((x - o[0]) / v), j = Math.round((y - o[1]) / v), k = Math.round((z - o[2]) / v);
  return i < 0 || j < 0 || k < 0 || i >= a || j >= b || k >= c ? 0 : data[i + a * (j + b * k)];
}
export function publishLabels(ctx: Ctx) {
  const u = ctx.scene.userData; u.labelsReady = null;
  u.sampleStructure = (p: [number, number, number]) => { void loadLabels(); return sampleStructure(p[0], p[1], p[2]); };
  u.sampleTissue = (p: [number, number, number]): TissueId | undefined => { void loadLabels(); const id = sampleStructure(p[0], p[1], p[2]); return id ? ctx.services.anatomy?.byId(id)?.tissue : undefined; };
  Object.defineProperty(u, 'labelsReady', { get: loadLabels, configurable: true, enumerable: false });
}
