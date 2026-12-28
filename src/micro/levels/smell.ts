// Smell: the lining at the roof of the nose, and its sensor cells with their hairs in the mucus.
import type { Site } from '../sites';
import type { Kit, LevelDef, V3 } from '../engine/stage';
import { surround } from '../engine/props';
import { paint, plateTint } from '../engine/plate';
import type { Part } from '../engine/look';
import { membranePatch, propionate } from './membrane';
/** Own ids match src/micro/bake/scenes/smell.ts; the rest are shared by all plate scenes. */
const P = paint({ 20: { c: 0xe6bfa2, r: 0.36, t: 0.76, d: 0.4, v: 0.22 }, 21: { c: 0xd68f6c, r: 0.36, t: 0.7, d: 0.35, v: 0.22 }, 22: { c: 0xb07f92, r: 0.38, t: 0.7, d: 0.4, v: 0.25 }, 23: { c: 0xe0a078, r: 0.3, t: 0.78, d: 0.25, g: 0.7 }, 24: { c: 0xf3dcb8, r: 0.28, t: 0.85, d: 0.15 }, 25: { c: 0xd9cdb4, r: 0.14, t: 0.88, d: 0.25, g: 1.2 }, 26: { c: 0xcf9a92, r: 0.38, t: 0.72, d: 0.4, v: 0.25 }, 27: { c: 0xf0dcc0, r: 0.3, t: 0.8, d: 0.2 }, 28: { c: 0xe8d08a, r: 0.32, t: 0.75, d: 0.4, v: 0.28, g: 0.7 }, 29: { c: 0xf0e0c8, r: 0.34, t: 0.75, d: 0.3 }, 30: { c: 0xe8dcc4, r: 0.4, t: 0.6, d: 0.5, v: 0.22 }, 31: { c: 0xb08a78, r: 0.42, t: 0.5, d: 0.4 }, 32: { c: 0xc78a2c, r: 0.3, t: 0.6, d: 0.2 }, 33: { c: 0xe0bfa8, r: 0.36, t: 0.72, d: 0.4, v: 0.25 } }), tint = plateTint([20, 21, 22, 26, 28, 30, 33]);
/** From afar the bundles of collagen melt into their bed. */
const FAR: Record<number, Part> = { ...P, 4: { ...P[4], c: 0xdaa592 }, 5: { ...P[5], c: 0xdeb09a, d: 0.35 } };
/** Middle of the close-up, as in the bake. */
const CU: V3 = [214, -36.4, 0];
const levels: LevelDef[] = [
  { id: 'smell.block', unitM: 1e-6, hide: [4.5e-6, 2.7e-6], async build(k: Kit) { await k.mesh('smell', 'block', FAR, { tintV: tint } as any); surround(k, { sides: 570, size: 14000, hole: { x: 701, back: 11, bottom: 1151 }, color: 0xd8a27c, part: { r: 0.14, t: 0.8, d: 0.45, g: 1.3 }, amp: 22, grain: 480, open: [3.6e-3, 2.1e-3], close: [2.6e-4, 1.3e-4], layers: [[-72, 0xd8a890, 8], [-905, 0xd6a792, -8], [-9000, 0xe8dcc4, -30]] }); } },
  { id: 'smell.lining', parent: 'smell.block', unitM: 1e-6, show: [1.8e-4, 1.1e-4], hide: [3e-7, 1.8e-7], box: { c: [CU[0], CU[1], -3], h: [62, 46, 12], soft: 2.5 }, async build(k) { await k.mesh('smell', 'lining', P, { tintV: tint } as any); } },
  // the skin of one sensory hair, on top of a hair in the mucus
  membranePatch('smell.receptor', 'smell.lining', [221, -2.675, 0.26], [10, 0, 6], { show: [6e-7, 3.2e-7], mesh: false, depth: 30, prot: [{ n: 'odor_on', x: 0, edge: 0.9, yaw: 0 }, { n: 'odor', x: -11.5, edge: 1.2, yaw: 2.4 }, { n: 'odor', x: 12.5, z: 1, yaw: 4.1 }, { n: 'odor', x: -6, z: -13, yaw: 1.2 }, { n: 'odor', x: 7, z: -16, yaw: 5.3 }, { n: 'odor', x: -22, z: -6, yaw: 0.4 }, { n: 'odor', x: 24, z: -9, yaw: 3.2 }, { n: 'odor', x: -17, z: -20, yaw: 2 }, { n: 'odor', x: 19, z: -25, yaw: 1.7 }, { n: 'odor', x: 36, z: -3, yaw: 5.9 }, { n: 'odor', x: -35, z: -14, yaw: 3.6 }, { n: 'odor', x: 1, z: -30, yaw: 0.9 }, { n: 'odor', x: -47, z: -4, yaw: 4.6 }],
    free: [{ color: 0xf2b441, r: 1, n: 70, side: 1, geo: propionate() }] }),
];
export const smell: Site = { id: 'olfactory', title: 'Smell lining', blurb: 'From the roof of the nose to the nerve cells that touch the air.', from: ['mucosa_of_nasal_cavity'], handover: [0.012, 0.0066], levels, hero: 1, stops: [
  { level: 'smell.block', at: [0, -540, 0], dir: [0.1, 0.2, 1], fov: 1.24e-3, title: 'Smell lining', caption: 'A patch of a few square centimetres in the roof of the nose. Nerve bundles carry its signals up through the bone to the brain.', labels: [{ text: 'Lining', at: [410, -40, 0], note: 'with the sensor cells' }, { text: 'Glands', at: [-420, -400, 0], note: 'keep it moist' }, { text: 'Nerve bundle', at: [-178, -640, 0], note: 'olfactory nerve' }, { text: 'Bone', at: [360, -1040, 0] }] },
  { level: 'smell.lining', em: 'tem', at: [214, -32, 0], dir: [0.1, 0.16, 1], fov: 6.9e-5, title: 'Nerve cells that touch the air', caption: 'Each sensor cell ends in a knob whose long hairs lie flat in the mucus and catch scent. Basal cells below can replace them, which few nerve cells enjoy.', labels: [{ text: 'Mucus', at: [256, 2, 0] }, { text: 'Sensor cell', at: [189.3, -36.2, 0], note: 'a nerve cell' }, { text: 'Supporting cell', at: [207, -24, 0] }, { text: 'Basal cell', at: [173.5, -63.6, 0], note: 'makes new sensor cells' }], range: 5 },
  { level: 'smell.receptor', at: [0, -2, 4], dir: [0.1, 0.2, 1], fov: 2.4e-8, title: 'A scent finds its receptor', caption: 'A single molecule fits into a pocket and changes the receptor’s shape, which wakes the G protein below. This one answers to propionic acid, a sharp, cheesy smell.', labels: [{ text: 'Scent molecule', at: [0, 1.9, 8.2], note: 'propionic acid' }, { text: 'Odour receptor', at: [1.5, 0.1, 7.9], note: 'OR51E2, cut open, structure 8F76' }, { text: 'G protein', at: [1.5, -5.4, 8.6], note: 'carries the signal on' }, { text: 'Lipid bilayer', at: [-6.5, -0.2, 6] }], range: 6 },
] };
