/** What each tissue looks like when it is cut: a rim (capsule, periosteum, epineurium), a wall or shell, and a core. Thicknesses in metres. */
import * as THREE from 'three/webgpu';
import { TISSUES, type TissueId } from '../../core/contracts';
import { LI, type LayerName } from './lib';

export interface Cap {
  rim?: [number, number, number, number];            // rgb, thickness
  wall?: { layer: LayerName; t: number; tint: [number, number, number]; rel?: number };   // t metres + rel * mean radius
  core: LayerName; tint?: [number, number, number]; fibre?: boolean; scale?: number; rough?: number; scatter?: number; bump?: number;
  /** 0 solid, 1 blood-filled tube, 2 open air (see through), 3 bowel content */
  fill?: 0 | 1 | 2 | 3;
  core2?: { layer: LayerName; from: number; tint: [number, number, number] };             // deeper than `from`: grey over white matter, cortex over medulla
}
const D: Cap = { core: 'pancreas', tint: [0.95, 0.85, 0.85], rim: [0.72, 0.58, 0.48, 0.0003] };
const wall = (layer: LayerName, t: number, tint: [number, number, number], rel = 0) => ({ layer, t, tint, rel });
export const CAPS: Partial<Record<TissueId, Cap>> = {
  skin: { core: 'fat', scatter: 2.6, bump: 1 },                                          // the envelope: dermis and epidermis are added from the distance to the outside
  fat: { core: 'fat', scatter: 2.6 },
  fascia: { core: 'marrow', tint: [0.84, 0.92, 1.15], fibre: true, scale: 0.4, scatter: 1.4 },
  muscle: { core: 'muscle', fibre: true, tint: [0.78, 1.02, 0.98], rim: [0.56, 0.30, 0.235, 0.00026], scatter: 0.9, bump: 1.1 },
  tendon: { core: 'marrow', fibre: true, tint: [0.98, 1.25, 1.75], scale: 0.28, rim: [0.70, 0.58, 0.48, 0.0003], scatter: 1.2 },
  ligament: { core: 'marrow', fibre: true, tint: [0.93, 1.12, 1.45], scale: 0.3, scatter: 1.2 },
  cartilage: { core: 'disc', tint: [1.16, 1.06, 0.80], scale: 0.5, rim: [0.62, 0.44, 0.35, 0.0003], scatter: 2.4, rough: 0.28, bump: 0.4 },
  bone_cortical: { core: 'cancellous_red', tint: [0.74, 0.66, 0.66], wall: wall('cancellous_yellow', 0.0009, [1.04, 1.12, 1.25]), rim: [0.66, 0.44, 0.34, 0.00018], scatter: 0.9, bump: 1.3 },
  bone_cancellous: { core: 'cancellous_red', scatter: 0.9, bump: 1.3 }, marrow: { core: 'marrow', scatter: 2.2 },
  tooth: { core: 'cancellous_yellow', tint: [0.95, 1.2, 1.5], scale: 0.3, wall: wall('brain_white', 0.0011, [1, 1.04, 1.06]), core2: { layer: 'kidney', from: 0.0031, tint: [1.4, 1.2, 1.1] }, rough: 0.2, bump: 0.3, scatter: 1.2 },
  artery: { core: 'spleen', fill: 1, wall: wall('marrow', 0.00022, [0.98, 1.0, 1.35], 0.16), rim: [0.60, 0.34, 0.27, 0.00015] },
  capillary: { core: 'spleen', fill: 1 }, vein: { core: 'spleen', fill: 1, wall: wall('marrow', 0.00012, [0.75, 0.75, 1.1], 0.05), rim: [0.42, 0.24, 0.22, 0.0001] },
  lymph: { core: 'pancreas', tint: [0.8, 0.9, 1], rim: [0.7, 0.55, 0.42, 0.0003] },
  nerve: { core: 'brain_white', fibre: true, tint: [0.97, 0.96, 0.82], scale: 0.4, rim: [0.70, 0.56, 0.44, 0.0003], bump: 1.2 },
  brain_grey: { core: 'brain_grey', tint: [0.76, 0.715, 0.65], core2: { layer: 'brain_white', from: 0.0029, tint: [0.84, 0.775, 0.70] }, rim: [0.52, 0.27, 0.22, 0.00022], scatter: 1.8, bump: 0.8 },
  brain_white: { core: 'brain_white', tint: [0.84, 0.775, 0.70], scatter: 2, bump: 0.8 }, meninges: { core: 'brain_white', tint: [0.93, 0.80, 0.68], fibre: true, scale: 0.4 },
  csf: { core: 'disc', tint: [0.50, 0.46, 0.44], rough: 0.05, scatter: 3, bump: 0.1 },
  myocardium: { core: 'myocardium', fibre: true, tint: [0.80, 0.74, 0.74], rim: [0.62, 0.34, 0.27, 0.00035], scatter: 0.9 }, valve: { core: 'disc', tint: [1.0, 0.87, 0.77], scale: 0.4, rim: [0.66, 0.44, 0.36, 0.0002], scatter: 2.4, rough: 0.3, bump: 0.4 },
  lung: { core: 'lung', tint: [0.80, 0.64, 0.62], rim: [0.40, 0.20, 0.18, 0.0002], scatter: 1.6, bump: 1.6 },
  airway: { core: 'lung', fill: 2, wall: wall('disc', 0.0007, [0.98, 0.90, 0.82], 0.14), rim: [0.60, 0.30, 0.24, 0.0003] },
  liver: { core: 'liver', tint: [0.60, 0.52, 0.60], rim: [0.34, 0.15, 0.10, 0.00025], scatter: 0.7, rough: 0.34 }, spleen: { core: 'spleen', rim: [0.42, 0.22, 0.20, 0.0003], scatter: 0.7, rough: 0.34 },
  gallbladder: { core: 'chyme', tint: [0.60, 0.88, 0.32], fill: 0, wall: wall('bowel', 0.0018, [0.9, 1.3, 0.8]), rough: 0.12, bump: 0.2 },
  pancreas: { core: 'pancreas', rim: [0.70, 0.50, 0.33, 0.0003], bump: 1.3 },
  kidney_cortex: { core: 'kidney', rim: [0.150, 0.036, 0.030, 0.0003], core2: { layer: 'kidney', from: 0.0095, tint: [0.80, 0.68, 0.80] }, rough: 0.36 }, kidney_medulla: { core: 'kidney', tint: [0.78, 0.66, 0.78], rough: 0.36 },
  stomach: { core: 'chyme', fill: 2, wall: wall('bowel', 0.0046, [1.0, 1.05, 1.0]), rim: [0.60, 0.32, 0.26, 0.0004] },
  small_bowel: { core: 'chyme', tint: [1.15, 1.12, 1.5], fill: 0, scale: 0.8, wall: wall('bowel', 0.0024, [1.05, 1.15, 1.1]), rim: [0.58, 0.30, 0.25, 0.0003], bump: 1.5 },
  large_bowel: { core: 'chyme', fill: 3, wall: wall('bowel', 0.0024, [1.05, 1.3, 1.25]), rim: [0.62, 0.38, 0.30, 0.0004], bump: 1.2 },
  oesophagus: { core: 'bowel', tint: [1.1, 1.35, 1.3], wall: wall('muscle', 0.0026, [1.4, 1.9, 1.9]), rim: [0.62, 0.40, 0.32, 0.0003] },
  mucosa: { core: 'bowel', tint: [1.0, 1.0, 0.95] }, bladder: { core: 'chyme', fill: 2, wall: wall('muscle', 0.0036, [1.7, 3.4, 3.4]), rim: [0.62, 0.42, 0.34, 0.0004] },
  gland: D, thyroid: { core: 'kidney', tint: [1.25, 1.1, 1.0], rim: [0.6, 0.36, 0.3, 0.0003] }, adrenal: { core: 'pancreas', tint: [1.05, 1.1, 0.6], core2: { layer: 'kidney', from: 0.0014, tint: [1, 1, 1] } },
  gonad: { core: 'pancreas', tint: [1.05, 1.15, 1.2], rim: [0.80, 0.70, 0.60, 0.0007] }, prostate: { core: 'pancreas', tint: [0.92, 0.95, 1.0], rim: [0.66, 0.46, 0.38, 0.0006] },
  sclera: { core: 'disc', tint: [0.18, 0.12, 0.08], wall: wall('disc', 0.0008, [1, 1, 1.1]) }, cornea: { core: 'disc', tint: [0.85, 0.9, 1.0] }, iris: { core: 'chyme', tint: [0.6, 0.6, 0.6] },
  lens: { core: 'disc', tint: [0.96, 0.95, 0.85], rough: 0.1 }, vitreous: { core: 'disc', tint: [0.55, 0.62, 0.66], rough: 0.04, bump: 0.05, scatter: 3 }, retina: { core: 'kidney', tint: [1.6, 1.8, 1.2] },
  hair: { core: 'chyme', tint: [0.2, 0.15, 0.12] }, nail: { core: 'disc', tint: [0.9, 0.8, 0.7] }, generic: D,
};
/** How far a tissue spreads into an empty gap beside it, metres */
const REACH: Partial<Record<TissueId, number>> = { lung: 0.018, liver: 0.026, spleen: 0.012, stomach: 0.010, small_bowel: 0.009, large_bowel: 0.005, muscle: 0.0012, myocardium: 0.0012, bone_cortical: 0.0003, bone_cancellous: 0.006, marrow: 0.006, cartilage: 0.0006, brain_grey: 0.0035 };
/** What an unclaimed space is when this tissue stands all round it: 1 heart blood, 2 gut, 3 brain and 4 bone (cerebrospinal fluid), 5 air, 6 urine or bile; 7 has no say */
const GROUP: Partial<Record<TissueId, number>> = { myocardium: 1, valve: 1, large_bowel: 2, small_bowel: 2, stomach: 2, oesophagus: 2, brain_grey: 3, brain_white: 3, csf: 3, meninges: 3, bone_cortical: 4, airway: 5, mucosa: 5, bladder: 6, gallbladder: 6, artery: 7, vein: 7, nerve: 7, capillary: 7, lymph: 7 };
/** Rows after the tissues: 4 of food on its way down, then 256 bone matrices. One texture for all, because a shader may read only 16. */
export const FOOD_ROW = TISSUES.length, BONE_ROW = FOOD_ROW + 4, BONES = 256;
/** 7 texels per tissue: [rim rgb, t] [wall tint, t] [core tint, core layer] [core2 tint, core2 layer] [wall layer, wall rel, core2 from, fill] [scale, rough, scatter, bump*(fibre?-1:1)] [reach, group] */
export function capTexture() {
  const w = 7, rows = BONE_ROW + BONES, d = new Float32Array(w * rows * 4); for (let i = 0; i < BONES; i++) { for (let k = 0; k < 4; k++) d[((BONE_ROW + i) * w + k) * 4 + k] = 1; for (let k = 0; k < 3; k++) d[((BONE_ROW + i) * w + 4 + k) * 4 + k] = 1; }      // texels 4 to 6: the bone's last step (three rows), for motion vectors
 
  TISSUES.forEach((t, i) => {
    const c = CAPS[t] ?? D, o = i * w * 4; d[o + 24] = REACH[t] ?? 0; d[o + 25] = GROUP[t] ?? 0;
    d.set(c.rim ?? [0.6, 0.4, 0.3, 0], o); d.set(c.wall ? [...c.wall.tint, c.wall.t] : [1, 1, 1, 0], o + 4); d.set([...(c.tint ?? [1, 1, 1]), LI[c.core]], o + 8);
    d.set(c.core2 ? [...c.core2.tint, LI[c.core2.layer]] : [1, 1, 1, LI[c.core]], o + 12); d.set([c.wall ? LI[c.wall.layer] : 0, c.wall?.rel ?? 0, c.core2?.from ?? 9, c.fill ?? 0], o + 16);
    d.set([c.scale ?? 1, c.rough ?? 0.42, c.scatter ?? 1.3, Math.max(0.01, c.bump ?? 1) * (c.fibre ? -1 : 1)], o + 20);
  });
  const tex = new THREE.DataTexture(d, w, rows, THREE.RGBAFormat, THREE.FloatType); tex.needsUpdate = true; return tex;
}
