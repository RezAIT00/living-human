/**
 * Pipelines are compiled by the browser's worker threads instead of one after the other while the page stands still. three can do that only through
 * `compileAsync`, which draws nothing and builds everything a second time; here an ordinary picture asks for its pipelines, objects whose pipeline is
 * not there yet are left out of it by the renderer, and the graph keeps showing the last whole picture until nothing is missing.
 */
export const late = (o: any) => !!o && (o.userData?.later || o.name === 'tissue/warm');
export class Pipelines {
  /** switched on only while the graph draws: whoever renders something once (environment, bakes, the micro world) must get it at once */
  on = false;
  /** draws left out since the last call of `begin` */
  missing = 0;
  /** names of the objects that were left out last */
  who = new Set<string>();
  /** of these, objects without which nothing may be shown at all (`userData.must`: the shorts) */
  vital = 0;
  /** small parts that may join late without anybody waiting (`userData.later`, warm-up specks) */
  soft = 0;
  /** of these, objects that were in the picture before and would now vanish from it */
  lost = 0; private seen = new WeakSet<object>();
  /** pipelines still being compiled */
  open = 0; private wait: (() => void)[] = [];
  constructor(renderer: any) {
    const be = renderer.backend, make = be?.createRenderPipeline?.bind(be); if (!make || !be.get) return;
    be.createRenderPipeline = (ro: any, promises: any) => {
      if (promises || !this.on) return make(ro, promises ?? null);
      const list: Promise<void>[] = []; make(ro, list); if (!list.length) return; this.open++;
      void Promise.allSettled(list).then(() => { this.open--; if (!this.open) { const w = this.wait; this.wait = []; w.forEach((f) => f()); } });
    };
    /* the renderer leaves an object out by itself while its pipeline is not ready; here it is only counted */
    const P = renderer._pipelines, ready = P?.isReady?.bind(P); if (ready) P.isReady = (ro: any) => { const ok = ready(ro); if (!ok && this.on) { const q = P.get(ro)?.pipeline; if (!q || !be.get(q).error) { if (late(ro.object)) this.soft++; else this.missing++; if (ro.object && this.seen.has(ro.object)) this.lost++; this.who.add(`${ro.object?.name || ro.object?.type}/${ro.material?.name || ro.material?.type}`); } if (ro.object?.userData?.must) this.vital++; } else if (ok && this.on && ro.object) this.seen.add(ro.object); return ok; }; else console.warn('[render] pipelines cannot be watched');
  }
  begin() { this.on = true; this.missing = this.vital = this.lost = this.soft = 0; this.who.clear(); }
  end() { this.on = false; }
  /** resolves when no pipeline is being compiled any more */
  idle() { return this.open ? new Promise<void>((ok) => this.wait.push(ok)) : Promise.resolve(); }
}
