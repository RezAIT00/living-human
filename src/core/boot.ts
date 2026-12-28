import { showFallback } from '../app/compatibility';
import * as THREE from 'three/webgpu';
import { createCtx } from './ctx';
import type { Ctx, Module } from './contracts';

const ORDER = ['physio', 'body', 'anatomy', 'micro', 'app', 'render'];

/** Boots any subset of modules, so every role can run alone on its bench page. The render module draws the frame if present. */
export async function boot(canvas: HTMLCanvasElement, modules: Module[]): Promise<Ctx> {
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, stencil: true, powerPreference: 'high-performance' } as any);
  renderer.toneMapping = THREE.AgXToneMapping;
  await renderer.init();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 60);
  camera.position.set(0, 1.0, 4.2); camera.lookAt(0, 0.92, 0);
  const ctx = createCtx({ renderer, scene, camera, canvas });
  const size = () => { const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight; renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  addEventListener('resize', size); size();
  const LH = { ctx, cmd: ctx.cmd, ready: false, failed: [] as string[], frame: 0, ms: 0, step: null as null | number, backend: (renderer.backend as any)?.isWebGPUBackend ? 'webgpu' : 'webgl2' };
  (window as any).__LH = LH;
  if (LH.backend === 'webgl2') showFallback();
  const live: Module[] = [];
  await Promise.all(modules.map(async (m) => { try { await m.init(ctx); live.push(m); } catch (e: any) { console.error(`[${m.id}] init failed`, e); LH.failed.push(m.id); ctx.emit('error', { module: m.id, message: String(e?.message ?? e) }); } }));
  live.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  const drawsItself = live.some((m) => m.id === 'render');
  let last = performance.now(), t = 0;
  renderer.setAnimationLoop(() => {
    const now = performance.now(); const dt = LH.step ?? Math.min((now - last) / 1000, 0.05); last = now; t += dt;   // LH.step: fixed step for repeatable captures
    for (const m of live) try { m.update?.(dt, t); } catch (e) { if (!LH.failed.includes(m.id)) { LH.failed.push(m.id); console.error(`[${m.id}] update failed`, e); } }
    if (!drawsItself) renderer.render(scene, camera);
    LH.ms = performance.now() - now; LH.frame++;
  });
  LH.ready = true;
  return ctx;
}
