/** The outer human: skin, eyes, mouth, hair, shorts. */
import * as THREE from 'three/webgpu';
import { abs, attribute, cameraPosition, cross, dot, float, length, modelWorldMatrixInverse, select, mix, mx_noise_float, normalGeometry, normalLocal, normalViewGeometry, normalize, positionGeometry, positionLocal, positionPrevious, positionView, positionViewDirection, cameraProjectionMatrix, screenSize, uniform, uv, vec3, vec4, smoothstep } from '../tsl';
import type { Ctx } from '../../core/contracts';
import type { SkinPart } from '../index';
import { BodyMaterial, G, SHADOW_ONLY, bodySkeleton, fixedStructure, pixelNoise } from '../shared';
import { loadPack, loadTexture, Stream } from './load';
import { SkinMaterial, navelFlat, LIMBS, limb } from './material';
import { Face } from './face';
import { Eyes } from './eyes';
import { Hair, fetchHair } from './hair';
import { legBend, makeShorts, waistFold } from './shorts';
import type { Graph } from '../graph';
import { cavityMask } from '../tissue/wounds';
import { paned, stepPane } from './pane';
import { bindBones, boneTable, loadBones, skin8, skinHook, updateTwist, restBack } from './bones';

const I = new THREE.Matrix4(), P = './assets/skin/';
/** structure ids of the outer parts; 0 until the atlas is there */
export const ids = { skin: uniform(0), scalp_hair: uniform(0), eyebrows: uniform(0), eyelashes: uniform(0), facial_hair: uniform(0), nails: uniform(0) } as Record<string, any>;
const face = new Face(), headM = new THREE.Matrix4(), eyeM = new THREE.Matrix4(); let eyes: Eyes, hair: Hair, wet: THREE.Mesh, skel: THREE.Skeleton, ctx: Ctx, headI = 0, jawB = 0; const eyeI = [0, 0], hipB = [-1, 0, 0];
class WetMaterial extends BodyMaterial { deform: any; setupPosition(b: any) { this.deform?.apply(); if (b.needsPreviousData?.()) (positionPrevious as any).assign((positionLocal as any).add(restBack)); return super.setupPosition(b); } static get type() { return 'WetMaterial'; } }

/** layers and muscles under the shorts: while one of them is drawn, the skin there stays and covers it */
const inner: number[] = [], LAYERS = ['subcutaneous_fat', 'superficial_fascia', 'deep_fascia'];
/** `dressed`: 1 while whole, opaque shorts are drawn over nothing but skin: the skin deep inside them is then left out, so a thigh can never come through the cloth */
const rolling = uniform(0), dressed = uniform(0); let shorts: THREE.Mesh | undefined, look0: Graph | undefined, maps: Stream | undefined;
const outer: { mesh: THREE.Object3D; key: string }[] = []; let caster: THREE.SkinnedMesh, skinMesh: THREE.SkinnedMesh, castOf: THREE.BufferGeometry, castWhole: [THREE.BufferGeometry, THREE.BufferGeometry];
/** A cut gives the skin a geometry of its own, whose lips move apart. The caster has to move with it: left behind in its old shape, it shades whatever slides under it, such as the hollow of the navel beside a cut of the belly. */
const followCut = () => {
  const g = skinMesh.geometry; if (g === castOf) return; castOf = g; if (g === castWhole[0]) { caster.geometry = castWhole[1]; return; }
  const n = new THREE.BufferGeometry(); for (const k of ['position', 'normal', 'skinIndex', 'skinWeight', 'aux']) n.setAttribute(k, g.getAttribute(k)); n.setIndex(g.index); caster.geometry = n;          // the attributes belong to the skin, which also frees them
};
const part: SkinPart = {
  async init(c: Ctx, graph?: Graph) {
    ctx = c; look0 = graph; performance.mark('skin:start');
    /* everything is fetched at once; hair and shorts are only put together after the face is known */
    const faceP = face.load(P), hairP = fetchHair(P), bonesP = loadBones(P + 'skin_bones.bin');
    const [sk, { geometry }, extra, a0, b0, a1, b1, fm, bm] = await Promise.all([bodySkeleton(ctx), loadPack(P + 'skin'), loadPack(P + 'skin_attr'),
      ...['skin0_a', 'skin0_b', 'skin1_a', 'skin1_b'].map((f) => loadTexture(P + f + '_s.webp')), ...['micro_face', 'micro_body'].map((f) => loadTexture(P + f + '_s.webp', true))]); await Promise.all([faceP, bonesP]); bindBones(sk); performance.mark('skin:files');
    skel = sk; const bi = (n: string) => Math.max(0, sk.bones.findIndex((b) => b.name === n)); headI = bi('head'); eyeI[0] = bi('eye_L'); eyeI[1] = bi('eye_R'); jawB = bi('jaw'); hipB.splice(0, 3, sk.bones.findIndex((b) => b.name === 'pelvis'), bi('thigh_L'), bi('thigh_R'));
    for (const k of ['reg0', 'reg1']) geometry.setAttribute(k, extra.geometry.getAttribute(k));
    const so = extra.geometry.getAttribute('shut')?.array, rg = extra.geometry.getAttribute('ridge').array, vi = geometry.getAttribute('vid').array, aux = new Float32Array(rg.length * 3); for (let i = 0; i < rg.length; i++) { aux[3 * i] = rg[i]; const h = face.hid[i], o = so ? (so[i] / 255) * 0.45 : 0; aux[3 * i + 1] = h < 0 ? -1 : h + o; aux[3 * i + 2] = h < 0 ? vi[i] + o : vi[i]; } { const cv = extra.geometry.getAttribute('cover').array, y = geometry.getAttribute('position').array; for (let i = 0; i < rg.length; i++) if (cv[i] > 0.995 && y[3 * i + 1] > 0.71 + 0.12 * Math.abs(y[3 * i]) && y[3 * i + 1] < 0.895) aux[3 * i] = -1000; }         // no ridges there: marks skin that lies well inside the shorts         // at most 8 vertex buffers: ridge phase, head index and skin vertex share one; the fraction of the head index (elsewhere of the vertex) is how much of the sky is hidden there
    geometry.setAttribute('aux', new THREE.BufferAttribute(aux, 3)); geometry.userData.flat = ['vid', 'aux'];
    const mk = (a: THREE.Texture, b: THREE.Texture, f: boolean) => { const m = new SkinMaterial({ a, b, micro: { face: fm, body: bm }, size: [(a.image as any).width * 4, (a.image as any).height * 4] }, { face: f, deform: face.nodes((attribute('aux', 'vec3') as any).y) }); fixedStructure(m, ids.skin);
      /* skin faded to less than about 6 %: no veil over what is inside, only a faint glow along the outline that keeps the sense of the whole man */
      const op = m.st!.opacity, edge = abs(dot(normalize(normalViewGeometry), positionViewDirection)).oneMinus(), mpp = positionView.z.negate().mul(2).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y)), glass = edge.pow(mix(float(3.2), float(1.8), smoothstep(0.0002, 0.0012, mpp))).mul(0.5).mul(smoothstep(0.004, 0.045, op)); (m as any).emissiveNode = vec3(0.20, 0.235, 0.28).mul(smoothstep(0.06, 0.14, op).oneMinus()); (m.st as any).opacity = mix(glass, op, smoothstep(0.06, 0.14, op)); m.setMask(paned().and(dressed.lessThan(0.5).or((m as any).ridge.greaterThan(-990)))); return m; };
    /* skin under the shorts lies a little deeper, so nothing pokes through when he moves */
    const cv = extra.geometry.getAttribute('cover').array, ps = geometry.getAttribute('position'), nr = geometry.getAttribute('normal'); this_cover = { cv: cv as any, base: (ps.array as Float32Array).slice(), ps, nr }; setCover(0.0035);
    const mats = [mk(a0, b0, true), mk(a1, b1, false)];
    maps = new Stream(ctx.renderer, ([[fm, 'micro_face', true], [bm, 'micro_body', true], [a0, 'skin0_a', false], [b0, 'skin0_b', false], [a1, 'skin1_a', false], [b1, 'skin1_b', false]] as [THREE.Texture, string, boolean][]).map(([small, f, repeat]) => ({ small, url: P + f + '.webp', repeat })), (m) => { for (const q of mats) q.swap(m); performance.mark('skin:sharp'); }); if (graph) (graph as any).maps = maps;
    const mesh = new THREE.SkinnedMesh(geometry, mats as any); mesh.name = 'skin'; mesh.bind(sk, I); mesh.receiveShadow = true; mesh.castShadow = false; mesh.frustumCulled = false;
    mesh.userData.cuttable = mesh.userData.envelope = mesh.userData.forearmTwist = true; geometry.userData.skinBones = boneTable();      // the same weights for picking on the CPU
    /* For whoever draws the envelope a second time: before() and after(builder) round super.setupPosition. Wound walls and blood join in when their geometry carries `vid` of the skin vertex at the lip. */
    ctx.scene.userData.skinHook = () => { const h = skinHook(() => (attribute('aux', 'vec3') as any).z), f = face.nodes((attribute('aux', 'vec3') as any).y); return { before() { f.apply(); h.before(); }, after: h.after }; };
    ctx.scene.userData.woundSkinHook = (b: any) => (b?.geometry?.hasAttribute('vid') ? skinHook(() => attribute('vid', 'float')) : null);
    ctx.scene.add(mesh);                                 // the same for geometry that carries only `vid` (wound walls, blood)
    /* shadows from a quarter of the triangles: every four quads share their parent's corners. An opening is left out of it, so light falls into the wound. */
    const ix = geometry.index!.array, low = new Uint32Array(Math.floor(ix.length / 24) * 6); for (let i = 0, o = 0; i + 24 <= ix.length; i += 24, o += 6) { const a = ix[i], b = ix[i + 6], c = ix[i + 12], d = ix[i + 18]; low.set([a, b, c, a, c, d], o); }
    const lg = new THREE.BufferGeometry(); for (const k of ['position', 'normal', 'skinIndex', 'skinWeight', 'aux']) lg.setAttribute(k, geometry.getAttribute(k)); lg.setIndex(new THREE.BufferAttribute(low, 1));
    /* the caster smiles and opens its mouth with the skin, and lies 1 mm under it so that its coarser facets never shade the skin itself */
    const cast = (inset: number) => { const x = attribute('aux', 'vec3') as any, r = skin8(x.z, (positionGeometry as any).add(face.delta(x.y)).toVar(), (normalGeometry as any).toVar()); return r.position.sub(r.normal.mul(inset)); }, cm = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }); (cm as any).castShadowPositionNode = cast(0.001); (cm as any).maskShadowNode = (cavityMask(false) as any).and(paned()); (mesh.material as any)[0].castShadowPositionNode = cast(0);
    caster = new THREE.SkinnedMesh(lg, cm); caster.name = 'skin_shadow'; caster.layers.set(SHADOW_ONLY); caster.castShadow = true; caster.frustumCulled = false; caster.bind(sk, I); ctx.scene.add(caster); skinMesh = mesh; castOf = geometry; castWhole = [geometry, lg];
    eyes = new Eyes(face, (m) => fixedStructure(m, ids.skin)); ctx.scene.add(eyes.group);
    /* tear film along the lower lid */
    const w = face.meta.wet, g = new THREE.BufferGeometry(), f32 = (o: number, n: number) => new Float32Array(face.bin, o, n); g.setAttribute('position', new THREE.BufferAttribute(f32(w.position, w.n * 3), 3)); g.setAttribute('normal', new THREE.BufferAttribute(f32(w.normal, w.n * 3), 3)); g.setAttribute('hid', new THREE.BufferAttribute(f32(w.hid, w.n), 1)); g.setAttribute('uv', new THREE.BufferAttribute(f32(w.uv, w.n * 2), 2)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(face.bin, w.index, w.tris * 3), 1));
    const wm = new WetMaterial({ color: 0xffffff, roughness: 0.06, side: THREE.DoubleSide }, { structures: false }); /* inner corner: a paler, slightly yellow caruncle in deep pink, a redder fold (plica) at its outer end that runs into the white of the eye, fine vessels, shade between the lids */
    const wq = (positionGeometry as any).mul(1000).toVar(), wn = mx_noise_float(wq.mul(1.1)), wves = smoothstep(0.10, 0.0, abs(mx_noise_float(wq.mul(vec3(0.7, 1.5, 0.7)).add(5)))), sheet = smoothstep(-0.05, -0.6, uv().y).toVar(), wx = uv().x;
    let wc: any = mix(vec3(0.44, 0.165, 0.135), vec3(0.50, 0.265, 0.205), smoothstep(-1.1, -1.8, uv().y)); wc = mix(wc, vec3(0.47, 0.215, 0.18), smoothstep(0.62, 0.95, wx)); wc = mix(wc, vec3(0.36, 0.07, 0.055), wves.mul(0.45)).mul(wn.mul(0.16).add(1));
    wm.colorNode = vec4(mix(vec3(0.58, 0.47, 0.42), wc, sheet), 1); (wm as any).aoNode = mix(float(1), smoothstep(0.0, 0.5, wx).mul(0.35).add(0.45), sheet); wm.scatterMm = 0.6; wm.ior = 1.38; (wm as any).specularIntensityNode = mix(float(0.62), float(1), sheet);
    /* no hard ends: the sheet dissolves into the white of the eye, the film into both corners */
    /* and it is only seen before the ball: past the edge of the ball it hung in the lamp light as a white wedge beside the corner */
    const lc = face.lids.L.c, rc = face.lids.R.c, pw = positionGeometry as any, cb = select(pw.x.greaterThan(0), vec3(...(lc as [number, number, number])), vec3(...(rc as [number, number, number]))), ray = normalize(pw.sub((modelWorldMatrixInverse as any).mul(vec4(cameraPosition, 1)).xyz)), onBall = smoothstep(0.01225, 0.01195, length(cross(pw.sub(cb), ray)));
    wm.deform = face.nodes(); fixedStructure(wm, ids.skin); wm.setMask(mix(smoothstep(0.08, 0.20, wx).mul(smoothstep(0.97, 0.88, wx)).mul(onBall), smoothstep(0.92, 0.50, wx), sheet).greaterThan(pixelNoise(11).mul(0.98).add(0.01)));
    wet = new THREE.Mesh(g, wm); wet.name = 'tear_film'; wet.userData.later = true; wet.matrixAutoUpdate = false; wet.frustumCulled = false; wet.receiveShadow = true; ctx.scene.add(wet);
    const sh = await makeShorts(P, sk); fixedStructure(sh.material as BodyMaterial, ids.skin); (sh.material as BodyMaterial).setMask((cavityMask(false) as any).or(rolling.greaterThan(0.5)).and(paned())); sh.userData.must = true; ctx.scene.add(sh); shorts = sh; ctx.scene.userData.windowOk = true;     // the band is rolled down below the wound; until it is there it covers the first cut and is never cut itself
    hair = new Hair(); await hair.load(await hairP, sk, face, ids); performance.mark('skin:hair'); ctx.scene.add(hair.group);
    ctx.onCmd('expression', (e) => { if (e.name === 'tan') G.tan.value = THREE.MathUtils.clamp(e.amount, -1, 1); else face.command(e.name, e.amount); }); ctx.onCmd('reset', () => { G.tan.value = 0; }); ctx.onCmd('look', (l) => { face.lookAt = l.at ? new THREE.Vector3(...l.at) : null; });
    void ctx.need('anatomy').then((a) => { for (const k of ['fascia_lata', 'gluteus_maximus_muscle', 'sartorius_muscle', 'rectus_femoris_muscle'].flatMap((n) => ['left_' + n, 'right_' + n]).concat(LAYERS)) { const r = a.byKey(k); if (r) inner.push(r.id); } for (const k of Object.keys(ids)) { const r = a.byKey(k); if (r) ids[k].value = r.id; } });
    const jawI = [bi('jaw'), ...sk.bones.map((b, i) => (/tongue/.test(b.name) ? i : 0))].filter(Boolean), jp = jawI.length ? new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().copy(sk.boneInverses[jawI[0]]).invert()) : null;
    (sk as any).after = (m: Float32Array) => { ctx.scene.userData.mouthOpen = face.jaw; if (jp && face.jaw > 1e-3) { const r = (face.jaw * 15 * Math.PI) / 180; T1.makeTranslation(jp.x, jp.y - 0.001 * face.jaw, jp.z + 0.003 * face.jaw).multiply(RM.makeRotationX(r)).multiply(T2.makeTranslation(-jp.x, -jp.y, -jp.z)); jm.copy(headM).multiply(T1).multiply(T2.copy(headM).invert()); for (const i of jawI) { T1.fromArray(m as any, i * 16).premultiply(jm).toArray(m as any, i * 16); } } for (let i = 0; i < 2; i++) if (eyeI[i]) { eyeM.multiplyMatrices(headM, pivot(i)); eyeM.toArray(m as any, eyeI[i] * 16); } };
    for (const m of [mesh, eyes.group, wet, sh]) outer.push({ mesh: m, key: 'skin' }); for (const m of hair.group.children) outer.push({ mesh: m, key: m.userData.key });
    (window as any).face = face; performance.mark('skin:ready');
  },
  update(dt, t) {
    if (!eyes) return; if (look0 && look0.boot > 0) maps?.step(); const src = ctx.services.body?.state.boneMatrices ?? skel.boneMatrices!; headM.fromArray(src as any, headI * 16); if (!Number.isFinite(headM.elements[0]) || headM.elements[15] === 0) headM.identity(); updateTwist(src as any);
    const p = ctx.services.physio?.state; face.meal = (ctx.scene.userData.mealGaze as THREE.Vector3 | undefined) ?? null; face.update(Math.min(dt, 0.05), t, { head: headM, cam: ctx.camera.position, light: 0.55, symp: p?.neuro.sympathetic ?? 0.35, awake: p ? p.consciousness * THREE.MathUtils.smoothstep(p.neuro.arousal, 0.08, 0.3) : 1 });        /* arousal is at least 0.4 in a waking man and about 0 in sleep */
    if (hipB[0] >= 0) { const pI = T2.fromArray(src as any, hipB[0] * 16).invert(), leg = (i: number) => { const e = T3.fromArray(src as any, i * 16).premultiply(pI).elements, a = Math.acos(THREE.MathUtils.clamp((e[0] + e[5] + e[10] - 1) / 2, -1, 1)); return Number.isFinite(a) ? THREE.MathUtils.smoothstep(a, 0.06, 1.25) : 0; }; legBend.value.set(leg(hipB[1]), leg(hipB[2])); }
    const op = (ctx.services.body?.wounds ?? []).some((w: any) => w.stage > 0 && (w.procedure === 'laparotomy' || w.procedure === 'y_incision')) ? 1 : 0; rolling.value = op; waistFold.value += (op - waistFold.value) * (1 - Math.exp(-dt / 0.15)); if (Math.abs(op - waistFold.value) < 1e-3) waistFold.value = op;
    navelFlat.value = Math.max(0, ...(ctx.services.body?.wounds ?? []).map((w: any) => (w.procedure === 'laparotomy' || w.procedure === 'y_incision' ? THREE.MathUtils.smoothstep(w.stage ?? 0, 0.12, 0.42) : 0)));
    /* a clamped or bleeding artery shows in the skin beyond it: pale first, then dusky */
    if (p) { const o = p.organs as any, all = Math.max(0.15, o.skin?.perfusion ?? 1), ease = 1 - Math.exp(-dt / 2.5); LIMBS.forEach((n, k) => ['left', 'right'].forEach((sd, j) => { const q = o[`${sd}_cutaneous_${n}`], v = limb.array[k + 4 * j] as THREE.Vector2; const miss = q ? THREE.MathUtils.clamp((1 - q.perfusion / all) * 1.1 - 0.1, 0, 1) : 0, blue = q ? THREE.MathUtils.clamp(0.12 * miss + Math.max(0, 0.6 - (q.saturation ?? 0.75)) * 0.5, 0, 0.35) : 0; v.x += (miss - v.x) * ease; v.y += (blue - v.y) * ease; })); }
    /* fully peeled away: nothing to draw, nothing to cast shadows */
    const st = ctx.services.anatomy?.state, vis = (k: string) => !st || !ids[k].value || st.get(ids[k].value).opacity > 0.002; const rim = !!st && !!ids.skin.value && st.get(ids.skin.value).opacity < 0.06; for (const o of outer) o.mesh.visible = vis(o.key) && !(rim && o.key === 'skin' && o.mesh !== skinMesh);        // only a soft outline is left: no eyes, tears, shorts or body hair in it
    dressed.value = shorts?.visible && (!st || !ids.skin.value || st.get(ids.skin.value).opacity > 0.98) && G.sectionOn.value < 0.5 && !(st && inner.some((k) => st.get(k).opacity > 0.002)) && !(ctx.scene.userData.window?.on > 0) ? 1 : 0; stepPane(ctx.scene); if (!ctx.scene.userData.casterStays) followCut(); caster.visible = skinMesh.visible && (!st || !ids.skin.value || st.get(ids.skin.value).opacity > 0.4);          // a body of glass throws no shadow on what is inside it
   
    const la = (ctx.scene.userData.lidArea ??= { at: [new THREE.Vector3(), new THREE.Vector3()], busy: 0 }); la.busy = face.busy; (['L', 'R'] as const).forEach((s, i) => la.at[i].fromArray(face.lids[s].c).setZ(face.lids[s].c[2] + 0.012).applyMatrix4(headM));
    /* the mouth: a dark room while the skin is whole; how far the jaw has dropped comes from the matrices really drawn */
    const sk = st && ids.skin.value ? st.get(ids.skin.value).opacity : 1; G.headInv.value.copy(headM).invert(); G.mouth.value = G.sectionOn.value > 0.5 ? 0 : THREE.MathUtils.smoothstep(sk, 0.5, 1);
    if (jawB) { const e = T2.fromArray(skel.boneMatrices as any, jawB * 16).premultiply(G.headInv.value).elements, a = Math.acos(THREE.MathUtils.clamp((e[0] + e[5] + e[10] - 1) / 2, -1, 1)); face.jawDeg = Number.isFinite(a) ? a * 57.3 : 0; G.jaw.value = Number.isFinite(a) ? THREE.MathUtils.smoothstep(a, 0.03, 0.2) * (1 - (face.now.lips_closed ?? 0)) : 0; }
    eyes.update(headM); hair.update(ctx, headM, dt); wet.matrix.copy(headM); wet.matrixWorld.copy(headM);
  },
};
let this_cover: { cv: Float32Array; base: Float32Array; ps: any; nr: any };
/** Presses the skin under the shorts in by `d`; on the inner front of the thighs, from 1 cm above the hem, 5 mm more: in a deep, turned hip it came through the cloth there (hempoke4.py). */
function setCover(d: number) {
  const { cv, base, ps, nr } = this_cover, sm = THREE.MathUtils.smoothstep;
  for (let i = 0; i < cv.length; i++) if (cv[i] > 0) {
    const x = Math.abs(base[i * 3]), y = base[i * 3 + 1], z = base[i * 3 + 2], more = z > 0.005 && y < 0.8 ? 0.005 * sm(y, 0.709, 0.717) * (1 - sm(y, 0.77, 0.8)) * sm(x, 0.008, 0.02) * (1 - sm(x, 0.085, 0.11)) * sm(z, 0.005, 0.02) : 0;
    for (let k = 0; k < 3; k++) ps.array[i * 3 + k] = base[i * 3 + k] - nr.array[i * 3 + k] * cv[i] * (d + more);
  }
  ps.needsUpdate = true;
}
/** rotation of the atlas eye about its own rig joint, so the deep eye muscles' ball turns with mine */
const pv = new THREE.Vector3(), T1 = new THREE.Matrix4(), T2 = new THREE.Matrix4(), RM = new THREE.Matrix4(), jm = new THREE.Matrix4(), T3 = new THREE.Matrix4();
function pivot(i: number) { const g = face.gaze[i]; pv.set(i ? -0.0305 : 0.0305, 1.5907, 0.064); RM.makeRotationFromEuler(new THREE.Euler(-g.y, g.x, 0, 'YXZ')); return T1.makeTranslation(pv.x, pv.y, pv.z).multiply(RM).multiply(T2.makeTranslation(-pv.x, -pv.y, -pv.z)); }
export default part;
