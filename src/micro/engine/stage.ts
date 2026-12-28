// The micro world: its own scene, a camera that never changes scale, and the passes that finish the picture.
// Everything is drawn in "view units": the focus point is the origin and the camera is always 10 units away, so light, blur, occlusion and precision
// are the same at a millimetre and at a nanometre. Levels keep their own units; only their matrices change.
import { prepare, choose, type Lod, SHADOW_LAYER } from './lod';
import * as THREE from 'three/webgpu';
import { pass, mrt, output, normalView, directionToColor, colorToDirection, velocity, uniform, texture, vec4, float, mix, screenUV, Fn, vec3, fract, sin, dot, vec2, saturate, smoothstep, sample, max } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { bio, initLook, lookReady, light, shadowOf, LevelUniforms, WIDE, U, type BioOpts, type N, type Part } from './look';
import { loadMesh, forget } from './assets';
import { stained } from './stains';
import type { MicroSiteId } from '../../core/contracts';
export type V3 = [number, number, number];
export const VIEW = 10, FOV = 30, TAN = Math.tan((FOV * Math.PI) / 360);

export interface LevelDef {
  /** picture height of the widest stop on this level; and where its middle is; sites.ts fills them in */ wide?: number; wideAt?: number; wideDown?: number;
  id: string; unitM: number; at?: V3; rot?: V3;                     // place in the parent's units (euler degrees)
  parent?: string; show?: [number, number]; hide?: [number, number]; // field-of-view heights in metres: [starts, complete]
  box?: { c: V3; h: V3; soft: number };                               // window of the parent that this level replaces, in this level's units
  notch?: boolean;                                                   // the box only clears the parent away; this level itself is not trimmed to it
  uneven?: boolean;                                                   // the cut is not one plane (teased fibres): judge a section by facing only
  near?: number; /** what lies far behind, out of focus: two colours; without it, warm tissue */ back?: [number, number]; build(k: Kit): Promise<void> | void;
}
export class Level {lods: Lod[] = []; 
  group = new THREE.Group(); u = new LevelUniforms(); abs = new THREE.Matrix4(); ticks: ((c: Tick) => void)[] = []; ready = false; fade = 0; /** share of its window that counts */ seen = 0; building?: Promise<void>; /** picture height of its own first stop, metres */ own = 0; /** settles when the browser has been handed everything there is to compile */ sent?: Promise<void>; handed?: () => void; rotE: number[]; slack = 1;
  constructor(public def: LevelDef, public parent: Level | null) { const re = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...((def.rot ?? [0, 0, 0]).map((x) => (x * Math.PI) / 180) as V3))); this.rotE = re.elements; this.slack = Math.max(0.7, 1 - 0.5 * Math.max(...[0, 1, 2].map((i) => Math.max(Math.abs(re.elements[i]), Math.abs(re.elements[i + 4]), Math.abs(re.elements[i + 8]))).map((q) => 1 - q)) * 2); this.group.name = def.id; this.group.matrixAutoUpdate = false; this.group.visible = false; const b = def.box; if (b && !def.notch) { this.u.self.value.set(b.c[0], b.c[1], b.h[0], b.h[1]); this.u.selfZ.value.set(b.c[2] - b.h[2], b.c[2] + b.h[2], b.soft, 1); } if (def.near !== undefined) this.u.near.value = def.near; }
  local() { const d = this.def, m = new THREE.Matrix4(); const r = (d.rot ?? [0, 0, 0]).map((x) => (x * Math.PI) / 180) as V3; const s = this.parent ? d.unitM / this.parent.def.unitM : d.unitM; return m.compose(new THREE.Vector3(...(d.at ?? [0, 0, 0])), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), new THREE.Vector3(s, s, s)); }
}
export interface Tick { dt: number; t: number; level: Level; h: number; /** the camera, in view units, and the shape of the picture */ eye: THREE.Vector3; aspect: number }
/** Handed to each level's build(). */
export class Kit {
  constructor(public level: Level, public stage: Stage) {}
  get u() { return this.level.u; }
  bio(o: Omit<BioOpts, 'level'>) { return bio({ level: this.level.u, ...o }); }
  add<T extends THREE.Object3D>(o: T): T { o.traverse((q: any) => { if (q.isMesh) { q.castShadow = q.receiveShadow = !q.material.transparent; q.frustumCulled = false; } }); this.level.group.add(o); return o; }
  async mesh(scene: string, part: string, palette: Record<number, Part>, o: Partial<BioOpts> = {}, move: V3 = [0, 0, 0]) {
    const b = await loadMesh(scene, part); const m = new THREE.Mesh(b.geometry, this.bio({ palette: stained(scene, part, palette), baked: true, unit: b.ext, origin: [b.lo[0] + move[0], b.lo[1] + move[1], b.lo[2] + move[2]], ...o })); m.scale.setScalar(b.ext); m.position.set(b.lo[0] + move[0], b.lo[1] + move[1], b.lo[2] + move[2]); m.name = `${scene}.${part}`; return this.add(m);
  }
  /** Work on shapes that nothing else in build() needs: done after it, in slices. */
  private later: (() => Promise<void>)[] = []; async rest() { while (this.later.length) await this.later.shift()!(); }
  sides(m: THREE.Mesh, at: number, w: number, narrow = 0) { this.later.push(() => this.copySides(m, at, w, narrow)); }
  /** Carries a flat block on past x = -at and x = +at: its own outer strips once more, mirrored, so that every layer joins up. `w` = width of the strips. */
  private async copySides(m: THREE.Mesh, at: number, w: number, narrow: number) {
    const add = (c: THREE.Mesh) => { this.add(c); c.userData.wide = (at + narrow) * 2; };
    if ((m as THREE.InstancedMesh).isInstancedMesh) { const im = m as THREE.InstancedMesh, d = new THREE.Matrix4(); for (const e of [1, -1]) { const l: number[] = []; for (let i = 0; i < im.count; i++) if (im.instanceMatrix.array[i * 16 + 12] * e > at - w) l.push(i); if (!l.length) continue; const c = new THREE.InstancedMesh(im.geometry, im.material, l.length); l.forEach((i, j) => { im.getMatrixAt(i, d); c.setMatrixAt(j, d); }); c.scale.x = -1; c.position.x = 2 * e * at; c.name = 'block.side'; add(c); } return; }
    const g = m.geometry, I = g.index!.array, P = g.attributes.position as THREE.BufferAttribute, A = P.array, st = P.itemSize, q = m.scale.x / (A instanceof Uint16Array ? 65535 : A instanceof Int16Array ? 32767 : 1), o = m.position.x;
    for (const e of [1, -1]) { const lim = (e * (at - w) - o) / q; let n = 0; const keep = (i: number) => (A[I[i] * st] - lim) * e > 0; for (let i = 0; i < I.length; i += 3) { if (i % 49152 === 0) await this.breathe(); if (keep(i)) n += 3; } if (!n) continue; const ix = new Uint32Array(n); n = 0; for (let i = 0; i < I.length; i += 3) { if (i % 49152 === 0) await this.breathe(); if (keep(i)) { ix[n++] = I[i]; ix[n++] = I[i + 1]; ix[n++] = I[i + 2]; } }
      const h = new THREE.BufferGeometry(); for (const [k, v] of Object.entries(g.attributes)) h.setAttribute(k, v as THREE.BufferAttribute); h.setIndex(new THREE.BufferAttribute(ix, 1)); const c = new THREE.Mesh(h, m.material); c.scale.set(-m.scale.x, m.scale.y, m.scale.z); c.position.set(2 * e * at - o, m.position.y, m.position.z); c.name = `${m.name}.side`; add(c); }
  }
  /** Instanced props. place(i, matrixDummy) sets position, quaternion and scale. */
  swarm(geo: THREE.BufferGeometry, n: number, place: (i: number, d: THREE.Object3D) => void, o: Omit<BioOpts, 'level'>) { const m = new THREE.InstancedMesh(geo, this.bio(o), n); const d = new THREE.Object3D(); for (let i = 0; i < n; i++) { d.position.set(0, 0, 0); d.quaternion.identity(); d.scale.set(1, 1, 1); place(i, d); d.updateMatrix(); m.setMatrixAt(i, d.matrix); } m.instanceMatrix.needsUpdate = true; m.userData.still = o.still; return this.add(m); }
  /** Swarm of a baked part, normalised so that scale 1 = its real size and its own origin. */
  async bakedSwarm(scene: string, part: string, n: number, place: (i: number, d: THREE.Object3D) => void, palette: Record<number, Part>, o: Partial<BioOpts> = {}) { const b = await loadMesh(scene, part); const off = new THREE.Matrix4().makeTranslation(...b.lo).multiply(new THREE.Matrix4().makeScale(b.ext, b.ext, b.ext)); const m = new THREE.InstancedMesh(b.geometry, this.bio({ palette, baked: true, ...o }), n); const d = new THREE.Object3D(), M = new THREE.Matrix4(); const set = (i: number) => { d.updateMatrix(); m.setMatrixAt(i, M.multiplyMatrices(d.matrix, off)); }; for (let i = 0; i < n; i++) { d.position.set(0, 0, 0); d.quaternion.identity(); d.scale.set(1, 1, 1); place(i, d); set(i); } m.userData.still = o.still; this.add(m); return { mesh: m, update(f: (i: number, d: THREE.Object3D) => void, k = n) { for (let i = 0; i < k; i++) { f(i, d); set(i); } m.instanceMatrix.needsUpdate = true; } }; }
  private since = performance.now();
  /** Long work on the page's own thread stops here for a frame whenever it has taken 7 ms: `await k.breathe()` in every loop that can take longer. */
  breathe(): Promise<void> | undefined { if (performance.now() - this.since < 7) return undefined; return frame().then(() => { this.since = performance.now(); }); }
  tick(f: (c: Tick) => void) { this.level.ticks.push(f); }
}

/** The next picture, or 60 ms when the page is not being drawn. */
const frame = () => new Promise<void>((f) => { const id = setTimeout(f, 60); globalThis.requestAnimationFrame?.(() => { clearTimeout(id); f(); }); });
export class Stage {
  scene = new THREE.Scene(); camera = new THREE.PerspectiveCamera(FOV, 1, 0.12, 900); levels = new Map<string, Level>();
  /** for comparisons at run time */ film = U.film; dry = typeof location !== 'undefined' && /[?&]look=dry/.test(location.search); outer = 0; rt = new THREE.RenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }); output: N = texture(this.rt.texture);
  /** strength of the blur and depth of the sharp zone, times what each stop asks for */ soft: [number, number] = [1, 1]; blur = uniform(2.2); range = uniform(5.5); aoAmt = uniform(0.85); histo = uniform(0); private pipe?: any; private scenePass?: any; private aoNode?: any; private size = new THREE.Vector2(); private tmp = new THREE.Vector3();
  constructor(public renderer: THREE.WebGPURenderer) { initLook(); this.scene.add(light, light.target, this.camera); light.shadow.camera.layers.enable(SHADOW_LAYER); this.scene.background = new THREE.Color(0x1a0f0d); this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFSoftShadowMap; this.backdrop(); }
  /** Far out-of-focus tissue behind everything: warm, uneven, never a black void. */
  private bg = { a: uniform(new THREE.Color(0x3a1c17)), b: uniform(new THREE.Color(0x8a4a3c)) };
  private c0 = new THREE.Color();
  private backdrop() { const s = Fn(() => { const p = screenUV.sub(0.5); const n = sin(p.x.mul(7).add(p.y.mul(3))).mul(sin(p.y.mul(6).sub(p.x.mul(2)).add(1.3))).mul(0.5).add(0.5); const c = mix(this.bg.a, this.bg.b, n.mul(0.45).add(smoothstep(0.75, 0, dot(p, p).mul(2.2)).mul(0.35))); return mix(mix(vec4(c, 1), vec4(vec3(0.045), 1), U.sem), vec4(mix(vec3(0.93, 0.915, 0.93), vec3(0.62), U.tem), 1), U.slide); })(); this.scene.backgroundNode = s as any; }
  build() {
    const p: any = (this.scenePass = pass(this.scene, this.camera)); p.setMRT(mrt({ output, normal: directionToColor(normalView), velocity })); const nt = p.getTexture('normal'); nt.type = THREE.UnsignedByteType;
    const col: N = p.getTextureNode('output'), dep: N = p.getTextureNode('depth'), nor: N = p.getTextureNode('normal'), vel: N = p.getTextureNode('velocity'); const nrm: N = sample((uv: N) => colorToDirection(nor.sample(uv)));
    const g: any = (this.aoNode = ao(dep, nrm, this.camera)); g.resolutionScale = 0.5; g.radius.value = 0.55; g.thickness.value = 0.8; g.samples.value = 12; g.useTemporalFiltering = true;
    const shaded: N = Fn(() => { const c = col.sample(screenUV).toVar(); const a = saturate(mix(float(1), g.getTextureNode().sample(screenUV).r, this.aoAmt)); const lum = dot(c.rgb, vec3(0.3, 0.5, 0.2)); return vec4(c.rgb.mul(mix(vec3(a), vec3(1), saturate(c.rgb.div(lum.add(0.05)).mul(a.oneMinus()).mul(0.28)))), 1); })();
    const taa: N = traa(shaded, dep, vel, this.camera); const d: N = dof(taa, p.getViewZNode(), float(VIEW), this.range, this.blur);
    const hash = (q: N) => fract(sin(dot(q, vec2(12.9898, 78.233)).add(U.time.mul(7.13).mod(50))).mul(43758.5453));
    this.pipe = new (THREE as any).RenderPipeline(this.renderer); this.pipe.outputColorTransform = false; this.pipe.outputNode = Fn(() => { const c = d.toVar(); const px = screenUV.mul(vec2(1600, 1000)); const line = hash(vec2(1.7, px.y.floor())).sub(0.5).mul(0.012), gr = hash(px.floor()).sub(0.5).mul(0.05); return vec4(c.rgb.add(vec3(line.mul(U.sem).add(gr.mul(max(U.sem, U.slide.mul(U.tem).mul(0.8)))))), 1); })();
  }
  register(defs: LevelDef[]) { for (const d of defs) if (!this.levels.has(d.id)) { const l = new Level(d, d.parent ? this.levels.get(d.parent)! : null); this.levels.set(d.id, l); this.scene.add(l.group); } }
  /** how long each level took to build and to compile, milliseconds */ timing: Record<string, [number, number]> = {};
  load(id: string) { const l = this.levels.get(id)!; return (l.building ??= (l.sent = new Promise((ok) => (l.handed = ok)), (async () => { const t0 = performance.now(); const kit = new Kit(l, this); await lookReady(); await l.def.build(kit); await kit.rest(); l.lods = await prepare(l.group, /[?&]lod=off/.test(globalThis.location?.search ?? '')); const t1 = performance.now(); try { await this.feed(l); const jobs = await this.oneByOne(l.group, (o) => this.compile(o)); jobs.push(...(await this.compileShadow(l))); l.handed?.(); /* a compiler that never answers must not lock the way in */ await Promise.race([Promise.all(jobs), new Promise<void>((ok) => setTimeout(ok, 15000))]); } catch (e) { console.warn('[micro] compile', l.def.id, e); /* compiled on first draw instead */ } l.ready = true; this.timing[id] = [Math.round(t1 - t0), Math.round(performance.now() - t1)]; })().finally(() => l.handed?.()))); }
  /** Sends the corners and triangles of a new level to the graphics card a few megabytes at a time; all at once would hold up the picture for up to half a second. */
  private async feed(l: Level) {
    const r = this.renderer as any, A = r._attributes; if (!A?.update || !A.has || !r.backend?.isWebGPUBackend) return; const seen = new Set<any>(); let mb = 0, t = performance.now();
    for (const g of this.geos(l)) for (const x of [...Object.values(g.attributes), g.index] as any[]) { if (!x || seen.has(x) || x.isInterleavedBufferAttribute || x.isInstancedBufferAttribute || x.isStorageBufferAttribute) continue; seen.add(x); if (A.has(x) && A.get(x).version !== undefined) continue; A.update(x, x === g.index ? 2 : 1); mb += x.array.byteLength / 1048576; if (mb > 5 || performance.now() - t > 6) { await frame(); mb = 0; t = performance.now(); } }
  }
  /** bytes of meshes that may stay loaded; the sites visited longest ago go first */ budget = 450e6; private seen = new Map<string, number>(); private visit = 0;
  private geos(l: Level) { const s = new Set<THREE.BufferGeometry>(); l.group.traverse((o: any) => { if (o.isMesh) s.add(o.geometry); }); return s; }
  /** Bytes of all meshes held by the loaded levels. */
  held() { const s = new Set<THREE.BufferGeometry>(); for (const l of this.levels.values()) if (l.ready) for (const g of this.geos(l)) s.add(g); const all = new Set<any>(); for (const g of s) { for (const a of Object.values(g.attributes)) all.add(a); if (g.index) all.add(g.index); } let n = 0; for (const a of all) n += a.array?.byteLength ?? 0; return n; }
  /** Let go of what was visited long ago. A level that is let go is simply built again when somebody comes back; its shaders stay compiled. */
  trim(keep: Level[]) {
    this.visit++; for (const l of keep) this.seen.set(l.def.id, this.visit); const old = [...this.levels.values()].filter((l) => l.ready && !keep.includes(l)).sort((a, b) => (this.seen.get(a.def.id) ?? 0) - (this.seen.get(b.def.id) ?? 0));
    for (const l of old) { if (this.held() <= this.budget) return; const mine = this.geos(l); l.ready = false; l.building = undefined; this.warm.delete(l.def.id); this.todo.delete(l.def.id); l.fade = 0; l.group.visible = false; for (const o of this.levels.values()) if (o.ready || o.building) for (const g of this.geos(o)) mine.delete(g); l.ticks.length = 0; l.group.traverse((o: any) => { if (o.isInstancedMesh) o.dispose(); }); l.group.clear(); (l as any).standIns = undefined; for (const g of mine) { g.dispose(); forget(g); } }
  }
  /** Compile for the pass the level is really drawn in (three targets, half float): the renderer takes the target and the visible objects down at the call, so both can be put back at once. */
  /** Writing the shader text of a whole level in one go takes up to half a second. One object at a time, and a frame in between, nobody notices it. */
  private async oneByOne(g: THREE.Object3D, compile: (o: THREE.Object3D) => Promise<void>) {
    const jobs: Promise<void>[] = [], list: THREE.Object3D[] = []; g.updateMatrixWorld(true); g.traverse((o: any) => { if (o.isMesh) list.push(o); }); let t = performance.now();
    for (const o of list) { jobs.push(compile(o)); if (performance.now() - t > 9) { await frame(); t = performance.now(); } } for (const j of jobs) j.catch(() => {}); return jobs;
  }
  private compile(g: THREE.Object3D) {
    if (!this.pipe) this.build(); const r: any = this.renderer, p = this.scenePass, rt = r.getRenderTarget(), mrt0 = r.getMRT(); p._setupRenderTarget?.(r); r.getDrawingBufferSize(this.size); p.setSize(this.size.x, this.size.y); const v = g.visible; g.visible = true; r.setRenderTarget(p.renderTarget); r.setMRT(p._mrt); const job = r.compileAsync(g, this.camera, this.scene); r.setRenderTarget(rt); r.setMRT(mrt0); g.visible = v; return job as Promise<void>;
  }
  /** The same for the shadow pass, which draws every mesh with a shader of its own that three.js would otherwise compile, and wait for, when the level first appears. Stand-ins with the same nodes give the same code, so the real pass finds its pipelines ready. */
  private async compileShadow(l: Level): Promise<Promise<void>[]> {
    const r: any = this.renderer, sn = shadowOf() as any; if (!sn.shadowMap || !r._getShadowNodes) return []; const G = new THREE.Group();
    l.group.traverse((o: any) => { if (!o.isMesh || !o.castShadow || o.material.transparent) return; const M = o.material, q = r._getShadowNodes(M), m: any = new THREE.NodeMaterial(); m.name = 'ShadowMaterial'; m.isShadowPassMaterial = true; m.blending = THREE.NoBlending; m.fog = false; m.colorNode = q.colorNode ?? vec4(0, 0, 0, 1); m.depthNode = q.depthNode ?? null; m.positionNode = q.positionNode ?? M.positionNode; m.side = M.shadowSide ?? (M.side === THREE.FrontSide ? THREE.BackSide : M.side === THREE.BackSide ? THREE.FrontSide : THREE.DoubleSide);
      const c: any = o.isInstancedMesh ? new THREE.InstancedMesh(o.geometry, m, 0) : new THREE.Mesh(o.geometry, m); if (o.isInstancedMesh) { c.instanceMatrix = o.instanceMatrix; c.count = o.count; } c.frustumCulled = false; c.matrixAutoUpdate = false; c.matrix.copy(o.matrixWorld); G.add(c); });
    if (!G.children.length) return []; (l as any).standIns = G; return this.oneByOne(G, (o) => { const rt = r.getRenderTarget(), mrt0 = r.getMRT(); r.setRenderTarget(sn.shadowMap); r.setMRT(null); const job = r.compileAsync(o, light.shadow.camera, this.scene) as Promise<void>; r.setRenderTarget(rt); r.setMRT(mrt0); return job; });
  }
  /** Levels whose every part has been drawn once, and whether the full-screen passes have. Only then may they appear. */
  private warm = new Set<string>(); private passes = false; private eye = new THREE.PerspectiveCamera(); private todo = new Map<string, { list: THREE.Object3D[]; t: number }>(); private passT = 0;
  /** What took longer than 30 ms in a rehearsal, and what was missing in a real picture: for finding hitches. */ slow: [string, number][] = []; late = new Set<string>();
  open(l: Level) { return l.ready && this.passes && this.warm.has(l.def.id); }
  /** The first drawing of anything costs time that compiling ahead cannot take over: shadow shaders, instance uploads, bindings, and everything the full-screen passes need. All of it in one picture stood still for 1.5 s. So each part is drawn once, unseen and a few per frame, into the target of the scene pass after the frame's own picture is finished; the next frame overwrites it. `pipes` (opus-skin's) lets the browser compile on its own threads: a part that is not ready is left out and tried again. Returns true when nothing is left to do. */
  rehearse(chain: Level[], pipes?: any, ms = 4) {
    const l = chain.find((q) => q.ready && !this.warm.has(q.def.id)); if (this.passes && !l) return true; const r: any = this.renderer, t0 = performance.now(), seen = [...this.levels.values()].map((q) => [q, q.group.visible] as const);
    if (!this.pipe) this.build(); for (const [q] of seen) q.group.visible = false; const old = r.getRenderTarget(), mrt0 = r.getMRT();
    const draw = (f: () => void) => { pipes?.begin?.(); try { f(); } finally { pipes?.end?.(); r.setRenderTarget(old); r.setMRT(mrt0); } return (pipes?.missing ?? 0) + (pipes?.soft ?? 0); };
    try {
      if (!this.passes) { this.passT ||= t0; if (!draw(() => this.render()) || t0 - this.passT > 15000) this.passes = true; this.note('passes', t0); return false; }
      const id = l!.def.id; let q = this.todo.get(id); if (!q) { const list: THREE.Object3D[] = []; l!.group.traverse((o: any) => { if (o.isMesh || o.isPoints || o.isLine) list.push(o); }); this.todo.set(id, (q = { list, t: t0 })); }
      const p = this.scenePass, all: THREE.Object3D[] = []; l!.group.traverse((o) => { all.push(o); }); const masks = all.map((o) => o.layers.mask), vis = all.map((o) => o.visible); this.eye.copy(this.camera, false); this.eye.layers.mask = this.camera.layers.mask; for (const o of all) { o.layers.mask = 0; o.visible = true; } l!.group.visible = true;
      try {
        for (let n = q.list.length; n > 0; n--) { const o = q.list.shift()!, i = all.indexOf(o), cull = o.frustumCulled, t1 = performance.now(); if (i < 0) continue; o.layers.mask = masks[i]; o.frustumCulled = false; let miss = 0; try { miss = draw(() => { r.setRenderTarget(p.renderTarget); r.setMRT(p._mrt); r.render(this.scene, this.eye); }); } finally { o.layers.mask = 0; o.frustumCulled = cull; } if (miss) q.list.push(o); this.note(`${id}/${o.name || (o as any).material?.name || o.type}`, t1); if (performance.now() - t0 > ms) break; }
      } finally { all.forEach((o, i) => { o.layers.mask = masks[i]; o.visible = vis[i]; }); }
      if (!q.list.length || t0 - q.t > 15000) { this.warm.add(id); this.todo.delete(id); }
    } catch (e) { console.warn('[micro] rehearsal', e); if (l) { this.warm.add(l.def.id); this.todo.delete(l.def.id); } this.passes = true; /* drawn for the first time when it appears, as before */ }
    finally { for (const [q, v] of seen) q.group.visible = v; }
    return false;
  }
  private note(what: string, t: number) { const d = performance.now() - t; if (d > 30 && this.slow.length < 200) this.slow.push([what, Math.round(d)]); }
  /** Absolute matrices (metres, double precision) for a chain of levels standing on `anchor`. */
  place(chain: Level[], anchor: THREE.Matrix4) { for (const l of chain) { l.abs.copy(l.parent ? l.parent.abs : anchor).multiply(l.local()); } }
  /** Draw state for a focus point, viewing direction and field-of-view height, all in world metres. */
  update(chain: Level[], target: THREE.Vector3, dir: THREE.Vector3, up: THREE.Vector3, h: number, dt: number, t: number) {
    { const z = this.renderer.getDrawingBufferSize(this.size), a = z.x / z.y; if (Math.abs(this.camera.aspect - a) > 1e-4) { this.camera.aspect = a; this.camera.updateProjectionMatrix(); } }
    const dist = h / (2 * TAN), s = VIEW / dist; this.camera.position.copy(dir).multiplyScalar(VIEW); this.camera.up.copy(up); this.camera.lookAt(0, 0, 0); this.camera.updateMatrixWorld(); const e = this.camera.matrixWorld.elements; U.right.value.set(e[0], e[1], e[2]); U.up.value.set(e[4], e[5], e[6]); U.fwd.value.set(-e[8], -e[9], -e[10]);
    U.key.value.copy(U.right.value).multiplyScalar(-0.62).addScaledVector(U.up.value, 0.62).addScaledVector(U.fwd.value, -0.52).normalize(); light.position.copy(U.key.value).multiplyScalar(24); light.target.position.set(0, 0, 0); light.updateMatrixWorld(); light.target.updateMatrixWorld(); U.time.value = t; U.frame.value++; /* molecules are already in water: hardly any film on them, and they have their own unrest */ { const big = Math.max(0, Math.min(1, (Math.log(h) - Math.log(6e-8)) / (Math.log(6e-7) - Math.log(6e-8)))); U.wet.value = this.dry ? 0 : 0.35 + 0.65 * big; U.sway.value = this.dry ? 0 : 0.0085 * big * (1 - U.sem.value) * (1 - U.slide.value); }
    const R = new THREE.Matrix4().makeScale(s, s, s).multiply(new THREE.Matrix4().makeTranslation(-target.x, -target.y, -target.z)); const lh = Math.log(h), ramp = (a: number, b: number) => { const x = Math.max(0, Math.min(1, (lh - Math.log(a)) / (Math.log(b) - Math.log(a)))); return x * x * (3 - 2 * x); };
    const H = this.renderer.getDrawingBufferSize(this.size).y;
    for (const l of this.levels.values()) { if (!chain.includes(l)) l.group.visible = false; l.u.holeZ.value.w = 0; l.u.rag.value.set(0, 0, WIDE, WIDE); }
    for (const l of chain) { const d = l.def; const hidden = d.hide ? 1 - ramp(d.hide[0], d.hide[1]) : 1; let near = 1; l.fade = !this.open(l) ? 0 : (d.show ? ramp(d.show[0], d.show[1]) : 1) * hidden; if (l.parent && l.def.box && chain.some((q) => q !== l && q.parent === l.parent)) { /* siblings: only the one we are looking at, a level has room for one window */ const b = l.def.box, e = l.def.unitM, c = this.tmp.set(...b.c).applyMatrix4(l.abs), far = (c.distanceTo(target) - 1.3 * Math.hypot(...b.h) * e) / (0.7 * h); near = 1 - Math.max(0, Math.min(1, far)); l.fade *= near; }
      let win = l.fade; if (l.parent && d.box && !d.notch && this.open(l)) { const w = opening(l, h); win = w > 0 ? hidden * near : 0; l.fade = win * Math.max(0, Math.min(1, (w - 0.5) / 0.6)); l.u.rag.value.z = w; } l.u.selfZ.value.w = win; l.seen = win; l.u.fade.value = l.fade; l.group.visible = Math.max(win, l.fade) > 0.002; l.group.matrix.multiplyMatrices(R, l.abs); l.group.matrixWorldNeedsUpdate = true; l.u.scale.value = l.group.matrix.getMaxScaleOnAxis(); l.u.px.value = h / H / d.unitM; const e2 = l.group.matrix.elements, q = l.u.scale.value; l.u.cut.value.set(e2[8] / q, e2[9] / q, e2[10] / q, (e2[8] * e2[12] + e2[9] * e2[13] + e2[10] * e2[14]) / q); l.u.flat.value = d.uneven ? 0 : 1; }
    for (const l of chain) if (l.parent && l.def.box && (l.seen > 0.002 || !chain.some((q) => q !== l && q.parent === l.parent))) { const b = l.def.box, k = l.def.unitM / l.parent.def.unitM, a = l.def.at ?? [0, 0, 0], e = l.rotE; const m = (i: number, v: V3, f: (x: number) => number) => f(e[i]) * v[0] + f(e[i + 4]) * v[1] + f(e[i + 8]) * v[2], id = (x: number) => x; const c = [0, 1, 2].map((i) => a[i] + m(i, b.c, id) * k), h2 = [0, 1, 2].map((i) => m(i, b.h, Math.abs) * k * l.slack); l.parent.u.hole.value.set(c[0], c[1], h2[0], h2[1]); l.parent.u.holeZ.value.set(c[2] - h2[2], c[2] + h2[2], b.soft * k, l.seen); l.parent.u.rag.value.w = l.def.notch ? WIDE : l.u.rag.value.z; /* ragged while the window is smaller than the picture, straight again once its edges have left it */ const fit = Math.min(b.h[0] / 0.8, b.h[1] * 2) * l.def.unitM, r = d3(h / fit); if (!l.def.notch) l.u.rag.value.x = r; l.parent.u.rag.value.y = r; }
    { const a = this.bg.a.value.setHex(0x3a1c17), c = this.bg.b.value.setHex(0x8a4a3c); /* still outside: the room the body stands in */ a.lerp(this.c0.setHex(0x1d2024), this.outer); c.lerp(this.c0.setHex(0x34383d), this.outer); for (const l of chain) if (l.def.back && l.fade > 0) { a.lerp(this.c0.setHex(l.def.back[0]), l.fade); c.lerp(this.c0.setHex(l.def.back[1]), l.fade); } }
    for (const l of chain) if (l.group.visible) { for (const f of l.ticks) f({ dt, t, level: l, h, eye: this.camera.position, aspect: this.camera.aspect }); choose(l.lods, l.u.px.value, this.camera.position, VIEW); }
  }
  render() { if (!this.pipe) this.build(); const r = this.renderer; r.getDrawingBufferSize(this.size); if (this.rt.width !== this.size.x || this.rt.height !== this.size.y) this.rt.setSize(this.size.x, this.size.y); const old = r.getRenderTarget(); r.setRenderTarget(this.rt); this.pipe.render(); r.setRenderTarget(old); }
}
/** Share of a window's size its edge may wander: none when the window fills the picture. */
/** How far the window of a level has opened at this picture height. It starts as a patch in the middle when its box would fill about half of the picture, and has reached every edge when the box leaves the picture, or at the level's own first stop if that shows the whole box. */
function opening(l: Level, h: number) {
  const { fit, v, own, big, last, first } = sizes(l, h);
  const t = Math.max(0, Math.min(1, Math.log(first / v) / Math.log(first / last))); if (big && v < last) return v < 1.03 ? WIDE : 1.3 + (WIDE - 1.3) * Math.max(0, Math.min(1, Math.log(1.12 / v) / Math.log(1.12 / 1.03)));
  return t < 0.56 ? (t / 0.56) * 0.75 : t < 0.87 ? 0.75 + ((t - 0.56) / 0.31) * 0.4 : big ? 1.15 + ((t - 0.87) / 0.13) * 0.15 : 1.15 + ((t - 0.87) / 0.13) * (WIDE - 1.15);
}
function sizes(l: Level, h: number) { const b = l.def.box!, fit = Math.min(b.h[0] / 0.8, b.h[1] * 2) * l.def.unitM, v = h / fit, own = l.own / fit, big = own > 1.1, last = big ? own * 1.04 : 1.03 * Math.max(1, own * 1.01), first = Math.max(last * 1.5, Math.min(big ? own * 2.2 : 2.45, (l.def.show?.[0] ?? 1e9) / fit)); return { fit, v, own, big, last, first }; }
/** Picture height at which a level begins to show; Infinity where that is not known, so nobody rides past it before it is ready. */
export const startsAt = (l: Level): number => { if (!l.parent || !l.def.box || l.def.notch) return Infinity; const q = sizes(l, 1); return q.first * q.fit; };
const d3 = (x: number) => 0.34 * Math.max(0, Math.min(1, (x - 1.02) / 0.5));
export type SiteList = MicroSiteId[];
