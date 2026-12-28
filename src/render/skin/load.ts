import { fetchAsset } from '@/core/assets';
import * as THREE from 'three/webgpu';
/** Reads the {json, bin} pairs written by pipeline/textures/skin/build.py. */
export async function loadPack(url: string): Promise<{ geometry: THREE.BufferGeometry; meta: any }> {
  const [meta, buf] = await Promise.all([fetchAsset(url + '.json').then((r) => { if (!r.ok) throw new Error(url + ' missing'); return r.json(); }), fetchAsset(url + '.bin').then((r) => r.arrayBuffer())]);
  const g = new THREE.BufferGeometry(), T: Record<string, any> = { float32: Float32Array, uint32: Uint32Array, uint16: Uint16Array, uint8: Uint8Array, int16: Int16Array, int8: Int8Array };
  for (const [k, a] of Object.entries<any>(meta.attributes)) {
    const arr = new T[a.type](buf, a.offset, a.count * a.itemSize);
    if (k === 'index') g.setIndex(new THREE.BufferAttribute(arr, 1)); else g.setAttribute(k, new THREE.BufferAttribute(arr, a.itemSize, !!a.normalized));
  }
  for (const q of meta.groups ?? []) g.addGroup(q.start, q.count, q.material);
  return { geometry: g, meta };
}
/**
 * The large skin maps in the background. The first picture uses quarter-size copies (`*_s.webp`, pack.py): 18 MB on the graphics card instead of 340, and nothing to wait for.
 * Then the full ones are decoded off the main thread and written a few rows per frame, so no frame stalls; when all are complete, `done` gets old -> new and the small ones go.
 * The bytes are exact: `ImageDecoder` hands out the file's values without premultiplied alpha (a canvas would not). Without it, or without WebGPU, the whole picture is uploaded at once.
 */
export class Stream {
  private jobs: (() => Promise<void> | void)[] = []; private busy = false; private run = false; ready = false;
  constructor(private renderer: any, private list: { small: THREE.Texture; url: string; repeat: boolean }[], private done: (swap: Map<THREE.Texture, THREE.Texture>) => void) {}
  get open() { return !this.ready; }
  /** one small piece of work; call once per frame, after the first picture */
  step() {
    if (this.ready) return; if (!this.run) { this.run = true; void this.load(); }
    if (this.busy) return; const j = this.jobs.shift(); if (!j) return; const p = j(); if (p) { this.busy = true; void p.finally(() => { this.busy = false; }); }
  }
  private async load() {
    const swap = new Map<THREE.Texture, THREE.Texture>();
    try { for (const q of this.list) swap.set(q.small, await this.one(q.url, q.repeat)); this.done(swap); setTimeout(() => swap.forEach((_, s) => s.dispose()), 1000); }
    catch (e) { console.warn('[skin] full size maps', e); swap.forEach((t) => t.dispose()); } this.ready = true;
  }
  private turn = (f: () => Promise<void> | void) => new Promise<void>((ok, no) => this.jobs.push(async () => { try { await f(); ok(); } catch (e) { no(e); } }));
  private async one(url: string, repeat: boolean): Promise<THREE.Texture> {
    const be = this.renderer.backend, ID = (globalThis as any).ImageDecoder; if (!ID || !be?.device) return loadTexture(url, repeat);
    const r = await fetchAsset(url); if (!r.ok) throw new Error(url + ' missing');
    const { image } = await new ID({ data: await r.arrayBuffer(), type: 'image/webp', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).decode(), W = image.codedWidth as number, H = image.codedHeight as number, kind = String(image.format);
    if (!/^(BGR|RGB)[AX]$/.test(kind)) { image.close(); return loadTexture(url, repeat); }
    const t = look(new THREE.Texture({ width: W, height: H } as any), repeat); (t as any).internalFormat = kind[0] === 'B' ? 'bgra8unorm' : 'rgba8unorm'; t.source.dataReady = false; (t as any).mipmapsAutoUpdate = false;
    let gpu: any = null; await this.turn(() => { this.renderer.initTexture(t); gpu = be.get(t).texture; });
    const rows = Math.min(H, Math.max(16, Math.floor((2 << 20) / (W * 4)))), raw = new Uint8Array(rows * W * 4), up = new Uint8Array(rows * W * 4);
    for (let y = 0; y < H; y += rows) await this.turn(async () => {
      const h = Math.min(rows, H - y), w4 = W * 4; await image.copyTo(raw, { rect: { x: 0, y, width: W, height: h } }); for (let i = 0; i < h; i++) up.set(raw.subarray(i * w4, (i + 1) * w4), (h - 1 - i) * w4);        // first row of the file at the bottom, as everywhere
      be.device.queue.writeTexture({ texture: gpu, origin: { x: 0, y: H - y - h, z: 0 } }, up, { offset: 0, bytesPerRow: w4, rowsPerImage: h }, { width: W, height: h, depthOrArrayLayers: 1 });
    });
    image.close(); await this.turn(() => be.generateMipmaps(t)); return t;
  }
}
const look = (t: THREE.Texture, repeat: boolean) => { t.flipY = false; t.anisotropy = 8; t.colorSpace = THREE.NoColorSpace; t.premultiplyAlpha = false; t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true; return t; };
/** Data textures decoded off the main thread, without colour conversion or premultiplied alpha. */
export const loadTexture = async (url: string, repeat = false) => {
  const r = await fetchAsset(url); if (!r.ok) throw new Error(url + ' missing');
  const img = await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'flipY' });
  return look(new THREE.Texture(img as any), repeat);
};
