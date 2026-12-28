import * as THREE from 'three/webgpu';
import type { Ctx, Module, Services, TissueId } from '../core/contracts';
import { BodyMaterial, G, bindStateTexture, bodySkeleton } from './shared';
import { Graph, TIERS, type View } from './graph';
import { makeEnvironment, trod, type Env } from './lights';

/** src/render/tissue/index.ts (opus-tissue) default-exports this. */
export interface TissueLibrary { init(ctx: Ctx): Promise<void>; material(t: TissueId, o: { skinned?: boolean; doubleSided?: boolean }): THREE.Material; update?(dt: number, t: number): void }
/** src/render/skin/index.ts (this role) */
export interface SkinPart { init(ctx: Ctx, graph: Graph): Promise<void>; update?(dt: number, t: number): void }

let ctx: Ctx, graph: Graph, env: Env, tissue: TissueLibrary | null = null, skin: SkinPart | null = null, paused = false;
const fallback: Partial<Record<TissueId, [number, number, number]>> = {
  muscle: [0x8c2f26, 0.45, 1.2], fat: [0xe0b865, 0.4, 2], tendon: [0xd9cfbd, 0.35, 1], ligament: [0xd3c8b2, 0.4, 1], cartilage: [0xcfd6d6, 0.25, 2], bone_cortical: [0xd8cab0, 0.5, 0.8], bone_cancellous: [0xc79a82, 0.6, 0.8],
  artery: [0xa3271f, 0.3, 1], vein: [0x4a3550, 0.3, 1], nerve: [0xd9c88f, 0.35, 1], brain_grey: [0xc39a90, 0.35, 1.5], lung: [0xc98a86, 0.4, 1.5], liver: [0x5f231c, 0.28, 1], skin: [0xc08d72, 0.45, 1.5],
};
const cache = new Map<string, THREE.Material>();
function material(t: TissueId, o: { skinned?: boolean; doubleSided?: boolean } = {}): THREE.Material {
  const k = `${t}|${!!o.skinned}|${!!o.doubleSided}`; let m = cache.get(k); if (m) return m;
  if (tissue) try { m = tissue.material(t, o); } catch (e) { console.error('[render] tissue material failed', t, e); }
  if (!m) { const [c, r, s] = fallback[t] ?? [0xb98a7a, 0.4, 1]; const b = new BodyMaterial({ color: c, roughness: r, side: o.doubleSided ? THREE.DoubleSide : THREE.FrontSide }); b.scatterMm = s; m = b; }
  cache.set(k, m); return m;
}

const headPos = new THREE.Vector3(0, 1.6, 0.09);
/** Focus follows what is in the middle of the picture. The lens opens like a portrait lens on the whole man and closes for anatomy, sections and overlays. */
const lens = { ok: false, focus: 3, want: 3, open: 0, busy: false, next: 0, pos: new THREE.Vector3(), fwd: new THREE.Vector3(), p: new THREE.Vector3() };
function autofocus(dt: number, t: number) {
  const cam = ctx.camera, moved = lens.pos.distanceToSquared(cam.position) > 1e-8; lens.pos.copy(cam.position); if (moved) lens.next = Math.min(lens.next, t + 0.03);                // look again as soon as the view changes
  if (!lens.busy && t > lens.next && graph.boot > 3) {
    lens.busy = true; lens.next = t + 0.5;
    void Promise.all([[0.5, 0.45], [0.5, 0.55]].map(([x, y]) => graph.pick(x, y))).then((h) => { cam.getWorldDirection(lens.fwd); const d = h.filter(Boolean).map((q) => lens.p.set(...q!.point).sub(cam.position).dot(lens.fwd)).filter((z) => z > 0.02 && z < 12); if (d.length) { lens.want = Math.min(...d); if (!lens.ok || Math.abs(lens.want / lens.focus - 1) > 0.35) lens.focus = lens.want; lens.ok = true; } }).catch(() => {}).finally(() => { lens.busy = false; });
  }
  lens.focus += (lens.want - lens.focus) * (1 - Math.exp(-dt / 0.12));
  const a = ctx.services.anatomy, r = a?.byKey('skin'), whole = (!r || a!.state.get(r.id).opacity > 0.6) && G.sectionOn.value < 0.5 && G.xray.value < 0.01 && !(graph.micro && graph.micro.blend > 0) && !((ctx.services as any).body?.wounds ?? []).some((w: any) => (w.open ?? 0) > 0.05);                    // an operation is a working picture: everything sharp
  lens.open += ((whole && lens.ok ? 0.0052 * Math.min(lens.focus, 1.34) * (1 - THREE.MathUtils.smoothstep(lens.focus, 1.7, 2.8)) : 0) - lens.open) * (1 - Math.exp(-dt / 0.15)); if (!whole && lens.open < 1e-4) lens.open = 0;
}
/** The lights go round with the viewer, as if he stood on a turntable: up to 11 degrees they stay, beyond that they follow, so his back is lit like his front. */
const rig = { side: 1, a: 0, back: new THREE.Vector3() };
function turnLights(dt: number) {
  /* The angle is that of a point 1.5 m behind the camera on its line of sight: from afar the same as the camera's own, but a few centimetres from a hanging arm (a dive, a close look) it is the direction of view that counts, not where the arm happens to hang. */
  ctx.camera.getWorldDirection(rig.back); const g = env.group, dx = ctx.camera.position.x - rig.back.x * 1.5 - g.position.x, dz = ctx.camera.position.z - rig.back.z * 1.5 - g.position.z; if (dx * dx + dz * dz < 0.01) return; const PI = Math.PI, lim = 0.2; let az = Math.atan2(dx, dz);
  if (Math.abs(az) < 2.6) rig.side = az < 0 ? -1 : 1; else if (Math.sign(az) !== rig.side) az += rig.side * 2 * PI;                       // no flicker straight behind him
  const want = rig.side * Math.max(0, Math.abs(az) - lim); let d = want - rig.a; d -= Math.round(d / (2 * PI)) * 2 * PI; if (Math.abs(d) < 1e-3) return;
  rig.a += Math.abs(d) < 4e-3 ? d : d * (1 - Math.exp(-dt / 0.22)); rig.a -= Math.round(rig.a / (2 * PI)) * 2 * PI; g.rotation.y = rig.a; graph.hold();
}
/** When frames get long (an opened body), the key light and the rim light draw their shadow maps in turns; one frame of delay in a soft shadow does not show. */
const pace = { ms: 8, turns: false, n: 0 };
function shadowTurns(dt: number) {
  pace.ms += (Math.min(dt, 0.1) * 1000 - pace.ms) * 0.06; pace.turns = pace.ms > (pace.turns ? 11 : 14); pace.n++;
  env.group.children.filter((l: any) => l.isLight && l.castShadow && l.intensity > 0).forEach((l: any, i, a) => { l.shadow.autoUpdate = !pace.turns || a.length < 2; if (!l.shadow.autoUpdate && pace.n % a.length === i) l.shadow.needsUpdate = true; });
}
const hip = { i: -1, rest: new THREE.Vector3(), p: new THREE.Vector3(), m: new THREE.Matrix4() };
const mod: Module = {
  id: 'render',
  async init(c) {
    ctx = c; const r = ctx.renderer; performance.mark('render:init');
    r.toneMapping = THREE.NoToneMapping; r.outputColorSpace = THREE.LinearSRGBColorSpace;            // the film pass writes display-encoded values itself
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap;
    graph = new Graph(r);
    let envName = ''; const setEnv = (n: string) => { envName = n; env?.dispose(); env = makeEnvironment(r, ctx.scene, n); env.group.rotation.y = rig.a; graph.exposure.value = env.exposure; graph.reset(); };
    setEnv('studio');
    /* the small programs that shrink textures are made at once and in line; asked for later they would wait behind all the large ones, and the page with them */
    for (const [many, srgb] of [[false, false], [true, false], [true, true]]) { const d = new Uint8Array(64).fill(128), t: any = many ? new THREE.DataArrayTexture(d, 4, 4, 1) : new THREE.DataTexture(d, 4, 4); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = t.needsUpdate = true; try { r.initTexture(t); } catch { /* only a head start */ } t.dispose(); }
    graph.warm(); performance.mark('render:env');
    const dof = { auto: true, aperture: 0, focus: 0 }, bones = await bodySkeleton(ctx); hip.i = bones.bones.findIndex((b) => b.name === 'pelvis'); if (hip.i >= 0) hip.rest.setFromMatrixPosition(hip.m.copy(bones.boneInverses[hip.i]).invert());
    const service: Services['render'] & Record<string, unknown> = {
      material, quality: 'high', graph, G, exposure: graph.exposure, dof, skeleton: await bodySkeleton(ctx),
      pick: async (x, y) => {
        const b = ctx.canvas.getBoundingClientRect(), h = await graph.pick((x - b.left) / b.width, (y - b.top) / b.height), g = env?.group.position;
        return (h && h.id === 0 && g && (h.point[1] < 0.004 || Math.hypot(h.point[0] - g.x, h.point[2] - g.z) > 1.9) ? null : h) as any;          /* floor and wall of the studio are nothing to select */
      },
      addPass: (name, pass) => { graph.views.set(name, pass as View); },
    };
    const tl = import.meta.glob<{ default: TissueLibrary }>('./tissue/index.ts'), sk = import.meta.glob<{ default: SkinPart }>('./skin/index.ts');
    /* the skin shares nothing with the tissue library, so both load side by side */
    const skinJob = Promise.all(Object.values(sk).map(async (f) => { try { const m = (await f()).default; await m.init(ctx, graph); skin = m; } catch (e: any) { console.error('[render] skin failed', e); ctx.emit('error', { module: 'skin', message: String(e?.message ?? e) }); } })); performance.mark('render:start');
    for (const f of Object.values(tl)) try { const m = (await f()).default; await m.init(ctx); tissue = m; } catch (e: any) { console.error('[render] tissue library failed', e); ctx.emit('error', { module: 'tissue', message: String(e?.message ?? e) }); }
    ctx.provide('render', service); performance.mark('render:tissue');
    void ctx.need('micro').then((m: any) => { if (m?.output && m?.render) graph.attachMicro(m); });
    void ctx.need('anatomy').then((a) => bindStateTexture(a.state));
    ctx.onCmd('environment', (e) => setEnv(e.name)); const setTier = (t: string) => { if (TIERS[t]) { service.quality = t as any; graph.setTier(t); } }; ctx.onCmd('quality', (q) => setTier(q.tier));
    ctx.onCmd('pause', (p) => { paused = p.on; }); ctx.onCmd('xray', (x) => { G.xray.value = x.amount; });
    ctx.onCmd('reset', () => { G.sectionOn.value = G.sectionPhoto.value = G.xray.value = 0; if (envName !== 'studio') setEnv('studio'); if (service.quality !== 'high') setTier('high'); graph.reset(); });       // whole again: no plane, no x-ray, the room and quality of the start, no old frames
    ctx.onCmd('section', (s) => {
      const N = { axial: [0, 1, 0], coronal: [0, 0, 1], sagittal: [1, 0, 0], free: s.normal ?? [0, 1, 0] } as const;
      G.sectionOn.value = s.plane ? 1 : 0; G.sectionPhoto.value = s.photo ? 1 : 0;
      if (s.plane) { const n = new THREE.Vector3(...(N[s.plane] as [number, number, number])).normalize(); G.section.value.set(n.x, n.y, n.z, -(s.offset ?? (s.plane === 'axial' ? 1.3 : 0))); }
    });
    await skinJob; performance.mark('render:compile'); try { skin?.update?.(0, 0); await graph.first(ctx.scene, ctx.camera, 60000); } catch (e) { console.error('[render] first picture', e); } performance.mark('render:first');
  },
  update(dt, t) {
    G.time.value = t; G.dt.value = dt;
    const p = ctx.services.physio?.state;
    if (p) {
      const ph = p.heart.phase; G.heartPhase.value = ph; G.lungPhase.value = p.lungs.phase; G.spo2.value = p.blood.spo2;
      const k = (ph - 0.26 + 1) % 1; G.pulse.value = Math.exp(-Math.pow((k - 0.10) / 0.055, 2)) + 0.32 * Math.exp(-Math.pow((k - 0.36) / 0.07, 2));      // systolic peak and dicrotic wave
      /* blood flow through the skin: about 460 ml/min at rest, 850 on a warm walk, 60 in the cold */
      const fl = (p as any).organs?.skin?.flowMlMin as number | undefined, flow = fl && fl > 0 ? 0.5 + 0.56 * Math.log2(fl / 460) : 0.5 + (p.metabolic.skinTempC - 33.5) * 0.14 - (p.neuro.sympathetic - 0.35) * 0.25 + Math.min(0.35, p.exerciseW / 500), ease = 1 - Math.exp(-dt / 1.5);
      G.skinFlow.value += (THREE.MathUtils.clamp(flow, 0, 1.4) - G.skinFlow.value) * ease;
      G.pallor.value += (THREE.MathUtils.clamp(Math.max(0, 75 - p.heart.map) / 35 + Math.max(0, 11 - p.blood.hb) / 8 + (fl ? 0.35 * Math.max(0, 1 - fl / 180) : 0), 0, 1) - G.pallor.value) * ease; G.sweat.value = THREE.MathUtils.clamp(p.metabolic.sweatMlMin / 12, 0, 1); G.skinTemp.value = p.metabolic.skinTempC;
      G.goose.value = THREE.MathUtils.clamp((31.5 - p.metabolic.skinTempC) / 3, 0, 1);
    }
    const sv = ctx.services.render as any;
    if (sv?.dof) { if (sv.dof.auto && graph.tier.dof) autofocus(dt, t); graph.aperture.value = sv.dof.aperture || (sv.dof.auto ? lens.open : 0); graph.focus.value = sv.dof.focus || (sv.dof.auto ? lens.focus : headPos.distanceTo(ctx.camera.position)); }
    /* the studio stands around him: lights, shadows and paper sweep follow when he walks away */
    const bm = ctx.services.body?.state.boneMatrices; if (bm && env && hip.i >= 0) { hip.m.fromArray(bm as any, hip.i * 16); hip.p.copy(hip.rest).applyMatrix4(hip.m); if (Number.isFinite(hip.p.x)) { env.group.position.set(hip.p.x - hip.rest.x, 0, hip.p.z - hip.rest.z); trod.value += (THREE.MathUtils.smoothstep(Math.hypot(env.group.position.x, env.group.position.z), 0.7, 1.4) - trod.value) * (1 - Math.exp(-dt * 2.5)); } }
    if (env) { turnLights(dt); shadowTurns(dt); const near = THREE.MathUtils.clamp(ctx.scene.userData.window?.near ?? 0, 0, 1); for (const l of env.group.children as any[]) if (l.isLight && l.castShadow) l.shadow.intensity = 1 - 0.8 * near; }          // close to an organ in an opened body, as if someone held the operating lamp straight into the opening
    graph.frozen = paused; tissue?.update?.(dt, t); skin?.update?.(dt, t);
    graph.render(ctx.scene, ctx.camera, dt);
  },
};
export default mod;
