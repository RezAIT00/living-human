/** Everything under the skin: tissue materials, section caps, photographic sections, wound walls, blood and clinical looks. Owner: opus-tissue. */
import * as THREE from 'three/webgpu';
import type { Ctx, TissueId } from '../../core/contracts';
import { StructureTable, W, loadFibres, loadTextures } from './lib';
import { LITE, surfaceMaterial } from './surfaces';
import { Sections } from './section';
import { Wounds, cavityMask, behindBelly, besideMeal, isDeep } from './wounds';
import { Looks } from './looks';
import { IMPULSES } from './overlay';
import { loadLabels, publishLabels } from './labels';
import { epicardium, reserveEpi } from './epi';
import { aoTexture, bodySkeleton } from '../shared';
import { Warm, standIn } from './warm';
import { cutBoneMaterial } from './cutbone';
import { scalpMaterial } from './scalp';
import { vesselCutMaterial } from './vessel';
import { innerMaterial } from './inner';
import { bool, float, select } from '../tsl';

const table = new StructureTable(), cache = new Map<string, THREE.Material>();
const OVERLAY: Record<string, number> = { none: 0, activation: 1, perfusion: 2, temperature: 3, stress: 4, oxygen: 5 };
let eyeTick = 0, sections: Sections | null = null, wounds: Wounds | null = null, ctx0: Ctx;
const BONE = new Set<TissueId>(['bone_cortical', 'bone_cancellous', 'marrow', 'tooth']);
/** Everything sits at the origin, so nothing sorts by distance. Drawn from the outside in, hidden organs fail the depth test before they are shaded. */
const ORDER = ['skin', 'fat', 'muscle', 'tendon', 'bone_cortical', 'ligament', 'cartilage', 'lung', 'liver', 'myocardium', 'stomach', 'large_bowel', 'small_bowel', 'brain_grey'];
/** what a user meets first when he looks under the skin */
const WARM = ['bone_cortical', 'cartilage', 'myocardium', 'lung', 'muscle', 'tendon', 'fascia', 'vein', 'artery', 'airway', 'gland', 'liver', 'valve', 'capillary', 'tooth', 'mucosa', 'ligament', 'nerve', 'stomach', 'small_bowel', 'large_bowel', 'brain_grey', 'meninges', 'brain_white', 'csf'];
/** seen in the first second after "Cut open" or "Eat" */
const FIRST = new Set(WARM.slice(0, 16));
/** What these tissues carry at the first press besides the common attributes (the soft-tissue module adds the rest shape). A wrong entry costs nothing but the head start. */
const ATTR: Record<string, string> = { muscle: ' _clearance1 fibre4sn restPosition3 restNormal3', tendon: ' _clearance1 fibre4sn restPosition3 restNormal3', myocardium: ' epi1 restPosition3 restNormal3', lung: ' epi1', valve: ' restPosition3 restNormal3', capillary: ' restPosition3 restNormal3', artery: ' _radius1 restPosition3', vein: ' _radius1 restPosition3', airway: ' restPosition3', mucosa: ' restPosition3' };
const orderDraws = (ctx: Ctx) => ctx.scene.traverse((o: any) => { if (!o.isSkinnedMesh || o.renderOrder) return; if (o.userData.envelope) o.renderOrder = -40; else if (o.userData.chunk) { const i = ORDER.indexOf(o.userData.chunk.tissueClass); o.renderOrder = i < 0 ? -10 : i - 30; } });
/** the same tissue for a piece that has been cut free and moves on its own: no wound takes anything out of it, its edge is real geometry */
const fragmentMaterial = (t: TissueId) => { const k = `${t}|piece`; let m = cache.get(k); if (!m) cache.set(k, (m = surfaceMaterial(t, { piece: true }, bool(true)))); return m; };
export default {
  async init(ctx: Ctx) {
    ctx0 = ctx; LITE.on = !!(ctx.renderer as any)?.backend?.isWebGLBackend; sections = new Sections(ctx, table); ctx.scene.userData.sections = sections; publishLabels(ctx); wounds = new Wounds(ctx); ctx.scene.userData.looks = new Looks(ctx, table, () => sections); ctx.scene.userData.wounds = wounds; ctx.scene.userData.cutBoneMaterial = cutBoneMaterial; ctx.scene.userData.scalpMaterial = scalpMaterial; ctx.scene.userData.fragmentMaterial = fragmentMaterial; ctx.scene.userData.vesselCutMaterial = (kind: 'wall' | 'intima') => { try { return vesselCutMaterial(kind); } catch (e) { ctx.emit('error', { module: 'tissue', message: `cut vessel: ${String((e as Error)?.message ?? e)}` }); return null; } }; ctx.scene.userData.innerCutMaterial = (id: number) => { try { const s = ctx.services.anatomy?.byId(id); return s ? innerMaterial(s) : null; } catch (e) { ctx.emit('error', { module: 'tissue', message: `cut face of structure ${id}: ${String((e as Error)?.message ?? e)}` }); return null; } }; ctx.scene.userData.vesselPulseShader = true; ctx.on('ready', () => orderDraws(ctx));
    // astra-atlas waits for this before it adds a chunk to the scene, so each is first drawn with its final attributes
    const fib = loadFibres(); fib.catch(() => null); ctx.scene.userData.prepareAnatomy = async (file: string, g: THREE.BufferGeometry) => { const f = await fib.catch(() => null); f?.(file, g); reserveEpi(file, g);
      // WebGPU widens the bone indices to 32 bits when a mesh is sent, and three then takes it for another layout and writes every shader again: widen them before anybody looks
      const j = g.getAttribute('skinIndex'); if (j?.array instanceof Uint16Array && (ctx.renderer as any).backend?.isWebGPUBackend) g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint32Array(j.array), j.itemSize)); };
    ctx.onCmd('reset', () => { W.overlay.value = 0; if (sections) { sections.photo = false; sections.set(null); } });
    ctx.onCmd('section', (s) => { sections!.photo = !!s.photo; sections!.set(s.plane, s.offset, s.normal); });
    const guard = (name: string, p: Promise<unknown>) => p.catch((e) => { console.error(`[tissue] ${name} failed`, e); ctx.emit('error', { module: 'tissue', message: `${name}: ${String(e?.message ?? e)}` }); });
    const textures = guard('textures', loadTextures()), warm = (ctx.scene.userData.tissueWarm = new Warm(ctx));
    // the first press must find its programs ready: as soon as the picture has asked for its own (its eyes alone take three seconds), these follow
    const begun = (async () => { await ctx.need('render'); await textures; for (;;) { const g = (ctx.services.render as any)?.graph; if (g?.boot || g?.pipes?.open && (aoTexture.value as THREE.Texture).format === THREE.RedFormat) return;      /* three writes another shader for a texture of one channel than for one of four: whatever is built while the occlusion still has a white stand-in of four channels is built again later */ await new Promise((f) => setTimeout(f, 30)); } })();
    void guard('labels', begun.then(() => loadLabels()));      // the wall and the packing of the first cut are read from them
    void guard('programs of the first cut', begun.then(async () => { const sk = await bodySkeleton(ctx), P = wounds!.pieces(sk); void warm.first(...P.map(([name, m, a]) => Warm.piece(name, m, sk, a))); await tabled; await warm.known([...FIRST].map((t) => [(ctx.services.render as any).material(t, { skinned: true, doubleSided: true }), 'position3 normal3 tangent4 _structureid1 skinIndex4u skinWeight4' + (ATTR[t] ?? '')]), sk); while (!Warm.live && performance.now() < 60000) await new Promise((f) => setTimeout(f, 100)); for (const [name, m, a, casts] of P) if (casts) warm.shade(Warm.piece(name, m, sk, a).make); }));
    const chunkMeshes = () => { const l: THREE.SkinnedMesh[] = []; ctx.scene.traverse((o: any) => { if (o.isSkinnedMesh && o.userData.chunk) l.push(o); }); return l; }, rank = (m: THREE.SkinnedMesh) => { const i = WARM.indexOf(m.userData.chunk.tissueClass); return i < 0 ? 99 : i; };
    ctx.onCmd('overlay', (o) => { W.overlay.value = o.on ? OVERLAY[o.name] ?? 0 : 0; });
    const tabled = guard('anatomy', ctx.need('anatomy').then(async (a) => { await table.build(a.atlas, a.byKey('skin')?.id ?? 0); }));
    // organs may arrive one by one after the start (`loading`, `loaded`): give each its fibres as it comes, the rest once all are there
    const full = ctx.need('anatomy').then(async (a: any) => {
      const f = await fib.catch((e) => { console.warn('[tissue] no fibres', e); return null; }); let n = 0; const dress = () => { const from = n; for (; n < a.chunks.length; n++) f?.(a.chunks[n].chunk.file, a.chunks[n].geometry); if (n > from) orderDraws(ctx); };
      dress(); while (a.loading) { await new Promise((r) => setTimeout(r, 80)); dress(); } await a.loaded; dress(); if (f) { const bare = a.chunks.filter((c: any) => ['muscle', 'tendon'].includes(c.chunk.tissueClass) && !c.geometry.getAttribute('fibre')).map((c: any) => c.chunk.file); if (bare.length) ctx.emit('error', { module: 'tissue', message: 'muscle without fibre directions: ' + bare.join(', ') }); } return a;
    }); void guard('fibres', full);
    const epi = guard('heart fat', full.then((a) => epicardium(a)));
    // organs first asked for are seldom the last: build all their shaders in the background as soon as their final attributes are there
    void guard('shaders', Promise.all([full, ctx.need('render'), epi]).then(async () => {
      await new Promise((f) => setTimeout(f, 0)); const list = chunkMeshes(); void warm.meshes(list, rank);
      void (async () => { while (!Warm.live && performance.now() < 60000) await new Promise((f) => setTimeout(f, 100)); const seen = new Set<string>(); for (const m of list) { const t = m.userData.chunk.tissueClass, k = t + Object.keys(m.geometry.attributes).sort().join(); if (!['lung', 'liver', 'myocardium', 'stomach'].includes(t) || seen.has(k)) continue; seen.add(k); warm.shade(() => { const s = new THREE.SkinnedMesh(standIn(m.geometry), m.material); s.bind(m.skeleton, m.bindMatrix); s.receiveShadow = true; s.frustumCulled = false; s.updateMatrixWorld(); return s; }); } })(); await sections!.warm(warm); void warm.upload(list, rank);
    }));
  },
  material(t: TissueId, o: { skinned?: boolean; doubleSided?: boolean } = {}): THREE.Material {
    const k = `${t}|${o.doubleSided !== false}`; let m = cache.get(k); if (!m) cache.set(k, (m = surfaceMaterial(t, o, t === 'fascia' || t === 'fat' ? (kind: any) => cavityMask(false, kind.greaterThan(2.5).and(kind.lessThan(3.05)), kind.greaterThan(3.2).and(kind.lessThan(4.5)).or(kind.greaterThan(13.5)), t === 'fascia' ? kind.lessThan(2.5) : null, 0.012, t === 'fascia' ? select(kind.greaterThan(13.5), float(0.66), float(1)) : null, t === 'fascia' ? kind.greaterThan(3.05).and(kind.lessThan(3.15)) : null) : t === 'ligament' ? (kind: any) => cavityMask(false, isDeep(t), null, kind.greaterThan(12.5).and(kind.lessThan(13.5))) : t === 'muscle' || t === 'tendon' ? (kind: any) => cavityMask(false, false, null, null, 0.012, null, null, kind.lessThan(6.5).or(kind.greaterThan(7.5))) : t === 'cartilage' ? (kind: any) => cavityMask(false, false, null, null, 0.012, null, null, kind.lessThan(0.5)) : t === 'liver' ? cavityMask(false, isDeep(t)).and(behindBelly()).and(besideMeal()) : t === 'spleen' ? cavityMask(false, isDeep(t)).and(besideMeal()) : t === 'stomach' ? cavityMask(false, isDeep(t)).and(behindBelly()) : cavityMask(BONE.has(t), isDeep(t))))); return m;
  },
  update(dt: number, t: number) { W.t.value = t; if ((eyeTick = (eyeTick + 1) % 15) === 0) { const A = ctx0.services.anatomy, on = (k: string) => { const s = A?.byKey(k); return !s || A!.state.get(s.id).opacity > 0.5; }; W.eye.value = !A || ['left', 'right'].some((q) => on(q + '_iris') && (on(q + '_sclera') || on(q + '_choroid') || on(q + '_retina'))) ? 1 : 0; } const vp = +ctx0.scene.userData.vesselPulse; W.pulse.value = Number.isFinite(vp) ? Math.max(-0.0005, Math.min(0.0005, vp)) : 0; if (W.overlay.value === 1) { const im = (ctx0.services.physio?.state.neuro as any)?.impulses as { at: [number, number, number]; strength: number }[] | undefined; IMPULSES.forEach((v, i) => { const q = im?.[i]; if (q?.at) v.set(q.at[0], q.at[1], q.at[2], q.strength ?? 1); else v.set(0, -9, 0, 0); }); } try { sections?.update(ctx0.camera); } catch (e) { console.error('[tissue] section failed', e); sections = null; } try { wounds?.update(dt, t); } catch (e) { console.error('[tissue] wounds failed', e); wounds?.clear(); wounds = null; } },
};
