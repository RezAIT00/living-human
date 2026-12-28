import { fetchAsset } from '@/core/assets';
/** Tissue textures (harvested from the Visible Human cryosections) and the TSL building blocks shared by surfaces, caps and wounds. */
import * as THREE from 'three/webgpu';
import { Fn, abs, atan, attribute, cross, dFdx, dFdy, dot, float, fract, int, ivec2, max, min, mix, normalize, normalView, positionGeometry, positionView, pow, select, sign, sin, smoothstep, texture, uniform, vec2, vec3, vec4, varying } from '../tsl';
import { fwidth, texture3D } from 'three/tsl';
import { TISSUES, type Atlas, type TissueId } from '../../core/contracts';
import { G } from '../shared';

export const LAYERS = ['muscle', 'muscle_coarse', 'fat', 'fat_visceral', 'cancellous_red', 'cancellous_yellow', 'marrow', 'lung', 'liver', 'spleen', 'kidney', 'brain_grey', 'brain_white', 'myocardium', 'pancreas', 'bowel', 'chyme', 'disc', 'vessels'] as const;
export type LayerName = (typeof LAYERS)[number];
export const LI = Object.fromEntries(LAYERS.map((n, i) => [n, i])) as Record<LayerName, number>;
export const TILE = 1024 * 0.00033;                      // metres covered by one repeat of a photographic layer
const url = (p: string) => import.meta.env.BASE_URL + p;

const SIZE = 1024;
/** Filter and wrapping are built into a shader. The placeholders need those of the real textures, or a material built before these arrive reads them blocky and clamped for ever. */
const tiled = <X extends THREE.Texture>(t: X, mips: boolean) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; (t as any).wrapR = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; t.needsUpdate = true; return t; };
const one = (v: number[], srgb: boolean) => { const t = new THREE.DataArrayTexture(new Uint8Array(LAYERS.flatMap(() => v)), 1, 1, LAYERS.length); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; return tiled(t, true); };
const one3 = new THREE.Data3DTexture(new Uint8Array([128, 60, 128, 128]), 1, 1, 1); tiled(one3, false);
export const T = { albedo: texture(one([150, 90, 80, 255], true) as any), detail: texture(one([128, 128, 128, 255], false) as any), noise: texture3D(one3 as any) };

/** Overlay and look uniforms */
const u = (v: any) => uniform(v) as any;
export const W = {
  /** 0 = frozen-cadaver colour as in the photographs, 1 = living */
  vital: u(1), overlay: u(0), wetness: u(1), hold: u(1), t: u(0), pulse: u(0),
  /** the pericardium is a tough pale bag while the chest is open; otherwise it is drawn clear, or it would hide the heart */
  sac: u(0),
  /** a full stomach on a cut: where it swells, liver and spleen give way */
  meal: u(0), mealAt: u(new THREE.Vector3()), mealR: u(new THREE.Vector3(1, 1, 1)),
  /** 1 while iris and sclera are there: the eye is a closed dark chamber and the pupil is black */
  eye: u(1),
};

export async function loadTextures(aniso = 8) {
  const load = async (suffix: 'a' | 'n') => {
    const data = new Uint8Array(SIZE * SIZE * 4 * LAYERS.length);
    await Promise.all(LAYERS.map(async (n, i) => {
      const b = await createImageBitmap(await (await fetchAsset(url(`assets/tissue/${n}_${suffix}.webp`))).blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      const c = new OffscreenCanvas(SIZE, SIZE).getContext('2d', { willReadFrequently: true })!; c.drawImage(b, 0, 0); b.close();
      data.set(c.getImageData(0, 0, SIZE, SIZE).data, i * SIZE * SIZE * 4);
    }));
    const t = new THREE.DataArrayTexture(data, SIZE, SIZE, LAYERS.length);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = aniso;
    t.colorSpace = suffix === 'a' ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.name = 'tissue ' + suffix; t.needsUpdate = true; return t;
  };
  const noise = async () => {
    const t = new THREE.Data3DTexture(new Uint8Array(await (await fetchAsset(url('assets/tissue/noise3d.bin'))).arrayBuffer()), 128, 128, 128);
    t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.name = 'tissue noise'; t.needsUpdate = true; return t;
  };
  const [a, d, n] = await Promise.all([load('a'), load('n'), noise()]);
  T.albedo.value = a as any; T.detail.value = d as any; T.noise.value = n as any;
}

/** Fibre-following coordinates (pipeline/textures/tissue/fibres.mjs) as an extra attribute on the muscle and tendon chunks. Without them the shader falls back to the plane across the muscle's axis. */
export async function loadFibres() {
  const [meta, bin] = await Promise.all([fetchAsset(url('assets/tissue/fibres.json')).then((r) => r.json()), fetchAsset(url('assets/tissue/fibres.bin')).then((r) => r.arrayBuffer())]) as [{ chunks: Record<string, [number, number]> }, ArrayBuffer];
  return (file: string, g: THREE.BufferGeometry) => { const c = meta.chunks[file]; if (!c || g.getAttribute('fibre')) return; if (c[1] !== g.attributes.position.count) { console.warn('[tissue] fibres.bin is older than ' + file + ', run pipeline/textures/tissue/fibres.mjs'); return; } g.setAttribute('fibre', new THREE.BufferAttribute(new Int16Array(bin, c[0] * 8, c[1] * 4), 4, true)); };
}

/* ------------------------------------------- noise ------------------------------------------- */
/** RGBA noise volume: r fbm, g cell edge distance (0 on an edge), b per-cell value, a fine grain. `perM` = tiles per metre (9 cells and 128 texels per tile). */
export const n3 = (p: any, perM: any) => {      // eased between texels: a plain linear filter has creases at every texel, and a wet film mirrors them as little rectangles
  const q = vec3(p).mul(perM).mul(128).sub(0.5).toVar(), i = q.floor().toVar(), f = q.sub(i).toVar(); return T.noise.sample(i.add(f.mul(f).mul(f.mul(-2).add(3))).add(0.5).div(128));
};
/** The same volume along one flat layer with a cubic filter (4 reads), for mirrors: x and y in tiles, z a constant layer */
export const smooth2 = (x: any, y: any, z: any) => {
  const q = vec2(float(x), float(y)).mul(128).sub(0.5).toVar(), i = q.floor().toVar(), f = q.sub(i).toVar(), w0 = f.oneMinus().pow(3).div(6), w3 = f.pow(3).div(6), w1 = f.pow(3).mul(3).sub(f.pow(2).mul(6)).add(4).div(6), g0 = w0.add(w1).toVar(), g1 = g0.oneMinus().toVar(), a = i.sub(0.5).add(w1.div(g0)).div(128).toVar(), b = i.add(1.5).add(w3.div(g1)).div(128).toVar();
  const at = (u: any, v: any) => T.noise.sample(vec3(u, v, float(z))); return at(a.x, a.y).mul(g0.x).add(at(b.x, a.y).mul(g1.x)).mul(g0.y).add(at(a.x, b.y).mul(g0.x).add(at(b.x, b.y).mul(g1.x)).mul(g1.y));
};
/** The fbm of n3 with a cubic filter in all three directions (8 reads), for what a wet surface mirrors: the eased filter of n3 is flat at every texel, and a highlight shows that as a woven pattern of 0.4 mm. */
export const smooth3 = (p: any, perM: any) => {
  const q = vec3(p).mul(perM).mul(128).sub(0.5).toVar(), i = q.floor().toVar(), f = q.sub(i).toVar(), w0 = f.oneMinus().pow(3).div(6), w3 = f.pow(3).div(6), w1 = f.pow(3).mul(3).sub(f.pow(2).mul(6)).add(4).div(6), g0 = w0.add(w1).toVar(), g1 = g0.oneMinus().toVar(), a = i.sub(0.5).add(w1.div(g0)).div(128).toVar(), b = i.add(1.5).add(w3.div(g1)).div(128).toVar();
  const at = (x: any, y: any, z: any) => T.noise.sample(vec3(x.x, y.y, z.z)).r, line = (y: any, z: any) => at(a, y, z).mul(g0.x).add(at(b, y, z).mul(g1.x)), face = (z: any) => line(a, z).mul(g0.y).add(line(b, z).mul(g1.y)); return face(a).mul(g0.z).add(face(b).mul(g1.z));
};
/** 1 while a feature of `size` metres is larger than a pixel, fading to 0 when it would alias */
export const visible = (p: any, size: any) => { const f = fwidth(vec3(p)) as any; return smoothstep(0.9, 0.25, max(f.x, max(f.y, f.z)).div(size)); };

/** Streaks that follow a direction field: the grain volume averaged along `dir`. Works on any surface without UVs and in any cut plane. `w` = streak width in metres. Returns about -1..1. */
const lic = (N: number) => Fn(([p, dir, w]: any) => {
  const q = vec3(p).mul(float(1).div(float(w).mul(64))).toVar(), d = vec3(dir).mul(1.75 / 128).toVar(), s = float(0).toVar(); let sum = 0;      // w = two texels; taps 1.75 texels apart never bead
  for (let i = -N; i <= N; i++) { const k = 1 - Math.pow(Math.abs(i) / (N + 1), 2); sum += k * k; s.addAssign(T.noise.sample(q.add(d.mul(i))).a.sub(0.5).mul(k)); }
  return s.mul(1.25 / Math.sqrt(sum));
});
const lic8 = lic(9), lic4 = lic(4);
/** `long` streaks run about 16 widths, short ones about 8. Mean 0, spread about 0.2. */
export const streak = (p: any, dir: any, w: any, long: any = false) => (long === true ? lic8 : lic4)(p, dir, w);

/** Small vessels on the surface of an organ, grown as real trees (pipeline/textures/tissue/vessels.py). x arteries, y veins, z their finest twigs; 0 beside them, 0.45 at the edge, 1 along the crest. `tile` = metres per repeat, trunks are about 1/90 of it wide. */
export const vessels = Fn(([p, n, tile]: any) => {
  const w = pow(abs(vec3(n)), vec3(8)).toVar(); w.divAssign(w.x.add(w.y).add(w.z).max(1e-6));
  const q = vec3(p).div(tile).toVar(); q.addAssign(T.noise.sample(q.mul(0.9)).xyz.sub(0.5).mul(0.05));       // winds a little more, and never the same way twice
  const s = (uv: any) => T.detail.sample(uv).depth(int(LI.vessels)).rgb;
  return s(q.yz).mul(w.x).add(s(q.zx.add(0.37)).mul(w.y)).add(s(q.xy.add(0.71)).mul(w.z));
});
/** The same as cover values 0..1: x arteries, y veins, z twigs. `size` = usual distance between neighbouring trees' branches. */
export const vesselCover = (v: any) => smoothstep(vec3(0.10), vec3(0.40), v);
export const capillaries = (p: any, n: any, size: any, thin: any = 1) => { const v = vesselCover(vessels(p, n, float(size).mul(3.9))); return max(max(v.x, v.y), v.z.mul(0.45)).mul(float(thin).min(1)); };

/* ------------------------------------------- photographic layers ------------------------------------------- */
export const layerAt = (uvm: any, layer: any, scale: any = 1) => ({ a: T.albedo.sample(vec2(uvm).div(float(scale).mul(TILE))).depth(int(layer)).rgb, n: T.detail.sample(vec2(uvm).div(float(scale).mul(TILE))).depth(int(layer)) });
/** Triplanar photograph in rest space (metres). Returns vec4(albedo, height -0.5..0.5) */
export const triLayer = Fn(([p, n, layer, scale]: any) => {
  const w = pow(abs(vec3(n)), vec3(5)).toVar(); w.divAssign(w.x.add(w.y).add(w.z));
  const s = (uv: any) => vec4(T.albedo.sample(uv).depth(int(layer)).rgb, T.detail.sample(uv).depth(int(layer)).b.sub(0.5));
  const k = float(1).div(float(scale).mul(TILE)), q = vec3(p).mul(k);
  return s(q.yz).mul(w.x).add(s(q.zx.add(0.37)).mul(w.y)).add(s(q.xy.add(0.71)).mul(w.z));
});

/* ------------------------------------------- shading helpers ------------------------------------------- */
export const lum = (c: any) => dot(vec3(c), vec3(0.2126, 0.7152, 0.0722));
/** Folds of the stomach's lining, 0 in the grooves, 1 on the crests: about thirty ridges run from the fundus to the pylorus, wind, split and flow together. The lining and the cut edge use the same field, so a fold seen from inside ends in the bump it makes in the cut. */
/** what stands in the stomach: height of the surface in the resting body, colour of the food in it and its share */
export const STOMACH = { level: u(1.135), eaten: u(new THREE.Vector4(0.4, 0.3, 0.15, 0)) };
export const rugae = (p: any, axis: any, mid: any) => {
  const a1 = normalize(cross(axis, vec3(0.31, 0.12, 0.94))), a2 = cross(axis, a1), r = p.sub(mid), big = n3(p, 9).xyz.sub(0.5), fine = n3(p, 27).xyz.sub(0.5), ang = atan(dot(r, a1), dot(r, a2)).add(big.x.mul(0.62)).add(fine.x.mul(0.15));
  const one = sin(ang.mul(17)).mul(0.5).add(0.5), two = sin(ang.mul(11).add(big.y.mul(7))).mul(0.5).add(0.5), wide = r.sub(axis.mul(dot(r, axis))).length();      // towards the two ends all folds would run into one point: they flatten out there
  return smoothstep(0.0, 1.0, mix(one, two, smoothstep(0.35, 0.65, n3(p, 14).b))).mul(fine.y.mul(0.4).add(0.85)).mul(smoothstep(0.004, 0.026, wide)).clamp(0, 1);
};
export const rgb = (r: number, g: number, b: number) => vec3(r, g, b);
/** Bump from a height field given in METRES, by screen derivatives: no tangents needed, works on skinned and cut surfaces alike. */
export const bump = (h: any, n: any = normalView) => {
  const px = dFdx(positionView), py = dFdy(positionView), r1 = cross(py, n), r2 = cross(n, px), det = dot(px, r1);
  const g = r1.mul(dFdx(h)).add(r2.mul(dFdy(h))).mul(sign(det));
  const flat = abs(det).max(1e-14).toVar(), steep = g.length().toVar();      // a jump in height between two neighbouring pixels is a seam, not a slope: without a limit it turns the normal sideways and draws a bright saw-toothed line
  return normalize(vec3(n).mul(flat).sub(g.mul(flat.mul(1.2).div(steep.max(1e-20)).min(1))));
};
/** Colour of living tissue under its blood supply: pale when perfusion fails, dusky when desaturated. */
export const blooded = (c: any, perfusion: any, redness: any = 1) => {
  const p = float(perfusion).clamp(0, 1), sat = smoothstep(0.55, 0.97, G.spo2);
  const pale = vec3(lum(c).mul(1.5).add(0.05)).mul(vec3(1.12, 0.96, 0.80)), dusk = vec3(c).mul(vec3(0.60, 0.80, 1.45));
  return mix(mix(pale, vec3(c), mix(float(1), p, redness)), dusk, sat.oneMinus().mul(redness).mul(0.85));
};
export const rest = { p: varying(positionGeometry, 'vRestP') as any, get t() { return normalize(varying(attribute('tangent', 'vec4').xyz as any, 'vRestT')); } };

/* ------------------------------------------- per-structure table ------------------------------------------- */
export const TI = Object.fromEntries(TISSUES.map((t, i) => [t, i])) as Record<TissueId, number>;
export const TABLE_W = 1024;
/** Four RGBA32F texels per id: [bbox min, class] [bbox max, rank] [axis, mean radius] [tissue, bone, hash, kind: 0 none 1 arterial 2 venous 3 fatty membrane 4 clear serosa 5 long bone 6 disc 7 diaphragm 8 skull 9 red marrow 10 gut lining 11 air space in a skull bone 12 cartilage of the windpipe 13 sheet right under the skin 14 pericardium 15 conjunctiva 16 spot on the inside of the eye; heart walls carry the blood of their chamber, the two atria 0.2 more, aortic and pulmonary valve 0.4 more] ; plus rank -> id in `byRank`. */
export class StructureTable {
  tex!: THREE.DataTexture; ranks!: THREE.DataTexture; count = 0; data!: Float32Array; idOfRank!: Uint32Array;
  async build(atlas: Atlas, skinId: number) {
    const N = atlas.count + 1; this.count = N;
    let geo: Float32Array | null = null; try { const r = await fetchAsset(url('assets/tissue/structures.bin')); if (r.ok) geo = new Float32Array(await r.arrayBuffer()); } catch { /* axes fall back to the bbox */ }
    const h = Math.ceil(N * 4 / TABLE_W), d = (this.data = new Float32Array(TABLE_W * h * 4));
    const rankKey = new Float64Array(N);
    for (const s of atlas.structures) {
      const o = s.id * 16, g = geo && s.id * 8 + 7 < geo.length ? geo.subarray(s.id * 8, s.id * 8 + 8) : null, has = !!g && g[7] > 0;
      const e = [s.bbox[3] - s.bbox[0], s.bbox[4] - s.bbox[1], s.bbox[5] - s.bbox[2]], long = e.indexOf(Math.max(...e));
      // the great veins end inside the wall of the atrium: there the muscle wins, or the end of the tube shows as lines across it
      const mouth = /^(superior_vena_cava|inferior_vena_cava_thoracic_part|(left|right)_(superior|inferior)_pulmonary_vein)$/.test(s.key);
      const cls = s.id === skinId ? 0 : /subarachnoid/.test(s.key) ? 1 : (mouth ? CLASS.myocardium : CLASS[s.tissue]) ?? 1;
      d.set([s.bbox[0], s.bbox[1], s.bbox[2], skipCap(s) ? -1 : cls, s.bbox[3], s.bbox[4], s.bbox[5], 0], o);
      if (has) d.set([g![3], g![4], g![5], g![0]], o + 8); else d.set([long === 0 ? 1 : 0, long === 1 ? 1 : 0, long === 2 ? 1 : 0, Math.sqrt((s.volumeMl ?? 1) * 1e-6 / Math.max(0.005, e[long]) / 3.14)], o + 8);
      if (has && g![2] > 5) { d[o + 8] *= 2; d[o + 9] *= 2; d[o + 10] *= 2; }      // an axis of length 2 marks a shell: vessel with a real wall, cortex round its marrow
      const pulm = /pulmonary|_of_(left|right)_lung$/.test(s.key), blood = /^(left|right)_\w+_blood_pool$/.test(s.key) ? (s.key[0] === 'l' ? 1 : 2) + (/atrial/.test(s.key) ? 0.2 : 0) : /aortic_valve|coronary_leaflet/.test(s.key) ? 1.4 : /pulmonary_valve/.test(s.key) ? 2.4 : s.tissue === 'artery' ? (pulm ? 2 : 1) : s.tissue === 'vein' ? (pulm ? 1 : 2) : s.key === 'mesocolon' ? 3.3 : s.key === 'greater_omentum' ? 3.1 : /oment|mesenter|mesocolon|epiploic/.test(s.key) ? 3 : /pericard/.test(s.key) ? 14 : /conjunctiva/.test(s.key) ? 15 : /macula_lutea|optic_disc|central_retinal/.test(s.key) && s.tissue === 'retina' ? 16 : /pleura|periton/.test(s.key) ? 4 : s.tissue === 'bone_cortical' && /femur|tibia|humerus|radius|ulna|fibula|metacarpal|metatarsal|phalanx|clavicle/.test(s.key) ? 5 : s.tissue === 'bone_cortical' && /(parietal|frontal|occipital|temporal|sphenoid|zygomatic)_bone|mandible|maxilla/.test(s.key) ? 8 : /intervertebral_dis[ck]/.test(s.key) ? 6 : s.key === 'tongue' ? 17 : s.key === 'linea_alba' ? 13 : /^diaphragm/.test(s.key) ? 7 : /^(tracheal|bronchial)_cartilage|cricoid_cartilage|carina_of_trachea/.test(s.key) ? 12 : /mucosa_of_stomach/.test(s.key) ? 10 : /^sinus_of_|cells_of_ethmoid_bone$/.test(s.key) ? 11 : (s.tissue === 'bone_cancellous' || s.tissue === 'marrow') && !/femur|tibia|humerus|radius|ulna|fibula|carpal|tarsal|phalan|patella|calcaneus|talus|navicular|cuboid|cuneiform|scaphoid|lunate|triquetr|pisiform|trapezi|capitate|hamate/.test(s.key) ? 9 : /^right_atrium$/.test(s.key) ? 2.2 : /^left_atrium$/.test(s.key) ? 1.2 : /^right_(ventric|atri)|tricuspid|right_atrioventricular/.test(s.key) ? 2 : /^left_(ventric|atri)|left_atrioventricular/.test(s.key) ? 1 : GUT_AT[s.key] ?? 0;
      d.set([/^(left|right)_kidney$/.test(s.key) ? TI.fat : TI[s.tissue], has ? g![6] : 0, (s.id * 0.61803398875) % 1, blood], o + 12);
      rankKey[s.id] = cls * 1e6 + (/segment_of_liver/.test(s.key) ? 0 : /subarachnoid/.test(s.key) ? -2 : mouth ? 4.5 : RANK[s.tissue] ?? 5) * 1e4 - Math.min(9999, Math.abs(has ? g![1] * 1e6 : s.volumeMl ?? 0));     // inner beats outer: class, then tissue, then the smaller volume
    }
    const order = atlas.structures.map((s) => s.id).sort((a, b) => rankKey[a] - rankKey[b]); this.idOfRank = new Uint32Array(N); order.forEach((id, i) => { this.idOfRank[i + 1] = id; d[id * 16 + 7] = i + 1; });
    const f = (a: Float32Array, w: number, hh: number) => { const t = new THREE.DataTexture(a, w, hh, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t; };
    this.tex = f(d, TABLE_W, h);
    const rh = Math.ceil(N / TABLE_W), rd = new Float32Array(TABLE_W * rh * 4); for (let i = 0; i < N; i++) rd[i * 4] = this.idOfRank[i]; this.ranks = f(rd, TABLE_W, rh);
    tableNode.value = this.tex as any; rankNode.value = this.ranks as any;
  }
}
/** in the `kind` column, below 0.5: how far down the gut a bowel lies, for what is in it */
const GUT_AT: Record<string, number> = { duodenum: 0.06, jejunum: 0.14, ileum: 0.22, caecum: 0.27, vermiform_appendix: 0.28, ascending_colon: 0.31, transverse_colon: 0.36, descending_colon: 0.41, sigmoid_colon: 0.44, rectum: 0.46 };
/** Films thinner than the map can show: drawing them would paint white outlines round every organ */
const skipCap = (s: { key: string; tissue: TissueId }) => /^(pleura|.*pericard.*|.*peritone.*|diaphragmatic_fascia|transversalis_fascia)$/.test(s.key) || s.tissue === 'hair' || s.tissue === 'nail';
/** Which parity channel a tissue is summed in. 0 envelope, 1 solids, 2 tubes and cords, 3 inner parts */
const CLASS: Partial<Record<TissueId, number>> = {
  skin: 0, artery: 2, vein: 2, nerve: 2, lymph: 2, capillary: 2, airway: 2, ligament: 2, tendon: 2, fascia: 2, meninges: 2, valve: 3,
  brain_white: 3, csf: 3, kidney_medulla: 3, mucosa: 3, bone_cancellous: 3, marrow: 3, vitreous: 3, lens: 3, retina: 3, iris: 3, cornea: 3, tooth: 3,
};
const RANK: Partial<Record<TissueId, number>> = { fat: -1, muscle: 1, fascia: 0, meninges: 0, ligament: 2, tendon: 3, lung: 1, liver: 2, brain_grey: 3, cartilage: 6, bone_cortical: 7, tooth: 8, vein: 6, artery: 7, nerve: 5, lymph: 4, airway: 8, csf: 1, brain_white: 3 };
const blankT = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType); blankT.needsUpdate = true;
export const tableNode = texture(blankT as any), rankNode = texture(blankT.clone() as any);
export const tableAt = (id: any, k: number) => { const i = int(id).mul(4).add(k); return tableNode.load(ivec2(i.mod(TABLE_W), i.div(TABLE_W))); };
export const idOfRank = (r: any) => { const i = int(r); return rankNode.load(ivec2(i.mod(TABLE_W), i.div(TABLE_W))).r; };

/** select() for materials that go through flatten(): kept in a variable. In a flattened material three r188 writes a choice where it is used first and hands an empty variable to every later use, which draws black (assets/work/opus-tissue/wgsl/unset.py finds this). */
export const pick = (c: any, a: any, b: any): any => (select as any)(c, a, b).toVar();
/** Every choice in a material's own nodes as a plain select instead of a branch. three writes whatever several branches share into each of them again (and again for the normal), which doubled the organ shaders, made the cut face ten times as long and sampled textures twice. Check with assets/work/opus-tissue/wgsl/run.sh. */
export const flatten = (m: any) => { for (const k of ['colorNode', 'normalNode', 'roughnessNode', 'clearcoatNode', 'clearcoatRoughnessNode', 'clearcoatNormalNode', 'scatterMm']) if (m[k]?.isNode) m[k] = m[k].context({ uniformFlow: true }); return m; };
