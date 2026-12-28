/** Compiles tissue shaders in the background, before anybody needs them. Without this the first look under the skin builds some fifty materials inside one frame (41 s measured on a busy PC).
 *  A stand-in has the vertex layout of the real mesh (names, number types, sizes), which is all three compares, so it finds the finished pipeline when the real one is drawn. Its buffers hold three vertices. Every name needs a buffer of its own: attributes that share one get another vertex layout, and with it another pipeline. */
import * as THREE from 'three/webgpu';
import type { Ctx } from '../../core/contracts';

/** without `target` it is prepared for the main picture */
export interface WarmItem { name: string; make: () => THREE.Object3D; target?: THREE.RenderTarget; camera?: THREE.Camera; scene?: THREE.Scene }
const layout = (g: THREE.BufferGeometry) => Object.keys(g.attributes).sort().map((k) => { const a = g.attributes[k] as any; return k + a.array.constructor.name + a.itemSize + (a.normalized ? 'n' : ''); }).join();

const small = new Map<string, THREE.BufferAttribute>();
export const standIn = (src: THREE.BufferGeometry) => { const g = new THREE.BufferGeometry(); for (const k of Object.keys(src.attributes)) g.setAttribute(k, tiny(k, src.attributes[k])); g.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1)); return g; };
const tiny = (name: string, a: any): any => { if (a.isInterleavedBufferAttribute || a.isStorageBufferAttribute) return a; const k = name + a.array.constructor.name + a.itemSize + (a.normalized ? 'n' : ''); let t = small.get(k); if (!t) small.set(k, (t = new (a.constructor === THREE.BufferAttribute ? THREE.BufferAttribute : a.constructor)(new a.array.constructor(3 * a.itemSize), a.itemSize, a.normalized))); return t; };

/** A BodyMaterial hangs its motion and occlusion outputs on itself while it is built for the first time (`setup` in shared.ts). Both are part of the key under which three keeps the finished shader text, so whatever was prepared lay under a key nobody asked for again, and the text was written once more at the first look (0.2 s for the first cut).
 *  This lets it do so beforehand: a builder that knows only the renderer gets as far as those two lines and no further. */
export const prime = (m: any, renderer: any) => { if (m.mrtNode !== null || typeof m.setup !== 'function' || !('motionNode' in m)) return; try { m.setup({ renderer }); } catch { /* expected: there is no real builder */ } };
const pieceOf = (material: THREE.Material, sk: THREE.Skeleton, attributes: string) => { const g = new THREE.BufferGeometry(); for (const a of attributes.split(' ')) { const q = /^(.+?)(\d)(u|sn)?$/.exec(a)!, n = +q[2]; g.setAttribute(q[1], tiny(q[1], new THREE.BufferAttribute(new (q[3] === 'u' ? Uint32Array : q[3] === 'sn' ? Int16Array : Float32Array)(3 * n), n, q[3] === 'sn'))); } g.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1)); const s = new THREE.SkinnedMesh(g, material); s.bind(sk, new THREE.Matrix4()); s.receiveShadow = true; s.frustumCulled = false; s.updateMatrixWorld(); return s; };
export class Warm {
  done = 0; total = 0; js = 0; all = 0; private jobs: WarmItem[] = []; private busy = false; private seen = new Set<string>();
  constructor(private ctx: Ctx) {}
  /** every combination of material and vertex layout among these meshes, the most likely first */
  meshes(list: THREE.SkinnedMesh[], rank: (m: THREE.SkinnedMesh) => number = () => 0, front = false) {
    for (const m of [...list].sort((a, b) => rank(a) - rank(b))) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
      const key = mat.uuid + '|' + layout(m.geometry) + '|' + m.receiveShadow; if (this.seen.has(key)) continue; this.seen.add(key);
      (front ? this.early : this.jobs).push({ name: mat.name, make: () => { const s = new THREE.SkinnedMesh(standIn(m.geometry), mat); s.bind(m.skeleton, m.bindMatrix); s.receiveShadow = m.receiveShadow; s.frustumCulled = false; s.updateMatrixWorld(); return s; } });
    }
    return this.run();
  }
  mb = 0; upMs = 0; upMax = 0; private fed = false;
  /** Then the geometry itself goes to the graphics card, about 4 MB per quiet frame, so that the first look under the skin finds everything in place (it froze for 12 s when all of it was sent in one frame). */
  async upload(list: THREE.SkinnedMesh[], rank: (m: THREE.SkinnedMesh) => number = () => 0) {
    const r = this.ctx.renderer as any, A = r._attributes; if (r.backend?.isWebGLBackend) this.sent = true; if (this.fed || !A?.update || !r.backend?.isWebGPUBackend) return; this.fed = true; let some = 9e9;
    while (this.busy || this.early.length || this.jobs.length) await new Promise((f) => setTimeout(f, 250));
    for (const m of [...list].sort((a, b) => rank(a) - rank(b))) { const g = m.geometry; for (const x of [...Object.values(g.attributes), g.index] as any[]) {
      if (!x || x.isStorageBufferAttribute || x.isInterleavedBufferAttribute || (A.has(x) && A.get(x).version !== undefined)) continue; if (some > 4) { await this.calm(); some = 0; } if (g.index !== x && !Object.values(g.attributes).includes(x)) continue;
      const a = performance.now(); try { A.update(x, x === g.index ? 2 : 1); } catch (e) { console.warn('[tissue] could not send', m.name, e); return; } const t = performance.now() - a; this.upMs += t; this.upMax = Math.max(this.upMax, t); const mb = x.array.byteLength / 1048576; this.mb += mb; some += mb + t / 4;
    } }
    this.sent = true;
  }
  sent = false;
  /** Programs the first press needs ("Cut open", "Eat", "Walk"): ahead of all others and eight at a time, for the driver compiles eight in little more than the time of one. They start while the still picture covers the screen; there the page has nothing else to do than wait. */
  private early: WarmItem[] = [];
  first(...items: WarmItem[]) { this.early.push(...items); return this.run(); }
  /** a piece that is not in the scene yet, by the names, types and sizes of its attributes: `position3 skinIndex4u fibre4sn` (u = Uint32, sn = Int16 normalised, otherwise Float32) */
  static piece(name: string, material: THREE.Material, sk: THREE.Skeleton, attributes: string): WarmItem { return { name, make: () => pieceOf(material, sk, attributes) }; }
  /** Organs whose files are still on their way: their attributes are known beforehand, so their programs need not wait for them. */
  known(list: [THREE.Material, string][], sk: THREE.Skeleton) {
    for (const [mat, attributes] of list) { const o = pieceOf(mat, sk, attributes), key = mat.uuid + '|' + layout(o.geometry) + '|true'; if (this.seen.has(key)) continue; this.seen.add(key); this.early.push({ name: mat.name, make: () => o }); }
    return this.run();
  }
  /** The shadows of a piece have a program of their own, and only the shadow pass itself can ask for it: a speck nobody can see, for a moment. Its geometry is kept: disposing of it would give the program back. */
  shade(make: () => THREE.Object3D) { try { const o = make(); o.name = 'tissue/warm'; o.castShadow = true; this.ctx.scene.add(o); setTimeout(() => o.removeFromParent(), 2500); } catch (e) { console.warn('[tissue] could not prepare a shadow', e); } }
  /** has the live picture been uncovered? */
  static get live() { return performance.getEntriesByName('main:visible').length > 0; }
  /** `at` = place in the queue */
  add(item: WarmItem, at = 6) { this.jobs.splice(at, 0, item); return this.run(); }
  /** The next one waits until the picture runs again: two frames, more while they come slowly, never longer than a seventh of a second. */
  async calm() { const t0 = performance.now(); let l = t0, good = 0; while (good < 2 && performance.now() - t0 < 140) { await new Promise((f) => { const id = setTimeout(f, 60); requestAnimationFrame(() => { clearTimeout(id); f(0); }); }); const n = performance.now(); if (n - l < 34) good++; l = n; } }
  /** one material at a time, a frame or two between them; the driver works on its own threads */
  private async run() {
    if (this.busy) return; this.busy = true; this.total = this.done + this.early.length + this.jobs.length; const t0 = performance.now();
    const r = this.ctx.renderer as any, waiting = new Set<Promise<unknown>>();
    while (this.early.length || this.jobs.length) {
      const g = (this.ctx.services.render as any)?.graph; if (!g?.scenePass || !g.mrtNode) { await new Promise((f) => setTimeout(f, 200)); continue; }
      const front = this.early.length > 0, job = (front ? this.early : this.jobs).shift()!, a = performance.now(); let p: Promise<unknown> = Promise.resolve();
      try { const o = job.make(), rt = r.getRenderTarget(), mrt = r.getMRT(), deep = [r.depth, r.stencil], shadows = r.shadowMap.enabled; try { if (job.target) { r.shadowMap.enabled = false; r.depth = job.target.depthBuffer; r.stencil = job.target.stencilBuffer; }      // compileAsync asks the renderer, not the target, whether there is a depth buffer
        r.setRenderTarget(job.target ?? g.scenePass); r.setMRT(job.target ? null : g.mrtNode); if (!job.target) prime((o as any).material, r); p = r.compileAsync(o, job.camera ?? this.ctx.camera, job.target ? job.scene ?? null : this.ctx.scene); } finally { r.shadowMap.enabled = shadows; r.depth = deep[0]; r.stencil = deep[1]; r.setRenderTarget(rt); r.setMRT(mrt); } } catch (e) { console.warn('[tissue] could not prepare', job.name, e); }
      const q: Promise<unknown> = p.catch((e) => console.warn('[tissue] could not prepare', job.name, e)).then(() => { waiting.delete(q); this.done++; }); waiting.add(q);
      if (waiting.size >= (front ? 8 : 3)) await Promise.race(waiting);
      this.js += performance.now() - a; if (front && !Warm.live) await new Promise((f) => setTimeout(f, 0)); else if (front) await new Promise((f) => { const id = setTimeout(f, 60); requestAnimationFrame(() => { clearTimeout(id); f(0); }); }); else await this.calm(); this.total = this.done + waiting.size + this.early.length + this.jobs.length;
    }
    await Promise.all(waiting); this.all = performance.now() - t0; this.busy = false;
    if (this.early.length || this.jobs.length) void this.run();      // added while the last ones were still with the driver: on WebGL2 that takes seconds, and 66 of them were never prepared
  }
}
