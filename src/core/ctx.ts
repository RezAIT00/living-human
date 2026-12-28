import type { Command, Ctx, Events, Services } from './contracts';
import type * as THREE from 'three/webgpu';

/** Command bus, event bus and service registry. A throwing listener is reported and never stops the others. */
export function createCtx(base: { renderer: THREE.WebGPURenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; canvas: HTMLCanvasElement }): Ctx {
  const cmds = new Map<string, Set<(c: any) => void>>();
  const evts = new Map<string, Set<(v: any) => void>>();
  const waiting = new Map<string, ((v: any) => void)[]>();
  const services: Partial<Services> = {};
  const add = (m: Map<string, Set<any>>, k: string, f: any) => { let s = m.get(k); if (!s) m.set(k, (s = new Set())); s.add(f); return () => void s!.delete(f); };
  const fire = (m: Map<string, Set<any>>, k: string, v: unknown) => m.get(k)?.forEach((f) => { try { f(v); } catch (e) { console.error(`[${k}]`, e); } });
  return {
    ...base, services,
    need: (k) => (services[k] ? Promise.resolve(services[k] as any) : new Promise((r) => waiting.set(k, [...(waiting.get(k) ?? []), r]))),
    provide: (k, v) => { services[k] = v; waiting.get(k)?.forEach((r) => r(v)); waiting.delete(k); fire(evts, 'ready', { module: k }); },
    cmd: (c: Command) => fire(cmds, c.type, c),
    onCmd: (t, f) => add(cmds, t, f),
    emit: <K extends keyof Events>(k: K, v: Events[K]) => fire(evts, k, v),
    on: (k, f) => add(evts, k, f),
  };
}
