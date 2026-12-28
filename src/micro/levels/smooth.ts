// Smooth muscle in the wall of the bladder: bundles running every way, and the cells inside them.
import type { Site } from '../sites';
import type { Kit, LevelDef, V3 } from '../engine/stage';
import { surround } from '../engine/props';
import { flow } from '../engine/flow';
import { paint, plateTint } from '../engine/plate';
import type { Part } from '../engine/look';
/** Own ids match src/micro/bake/scenes/smooth.ts; the rest are shared by all plate scenes. */
const P = paint({ 20: { c: 0xc4705e, r: 0.34, t: 0.68, d: 0.42, v: 0.24, g: 0.7 }, 21: { c: 0xe6b69a, r: 0.32, t: 0.76, d: 0.4, v: 0.22 }, 22: { c: 0xdca78e, r: 0.36, t: 0.74, d: 0.4, v: 0.22 }, 23: { c: 0xb9808c, r: 0.38, t: 0.7, d: 0.4, v: 0.22 }, 24: { c: 0xd98a72, r: 0.32, t: 0.72, d: 0.25 }, 25: { c: 0x6b2f36, r: 0.36, t: 0.5, d: 0.2 }, 26: { c: 0xeed68c, r: 0.28, t: 0.8, d: 0.25, g: 0.9 }, 27: { c: 0xb45c4c, r: 0.36, t: 0.66, d: 0.42, v: 0.25 }, 28: { c: 0xdcb098, r: 0.4, t: 0.7, d: 0.5 } }), tint = plateTint([20, 21, 22, 23, 27, 28]);
/** From afar the bundles of collagen melt into their bed. */
const FAR: Record<number, Part> = { ...P, 4: { ...P[4], c: 0xdaa592 }, 5: { ...P[5], c: 0xdeb09a, d: 0.35 } };
/** Middle of the close-up and the line of the vessel there, as in the bake. */
const CU: V3 = [60, -632, 0], CAP: V3[] = [[-14, -634, -1.6], [10, -631, -1.6], [48, -634.5, -1.6], [90, -630, -1.6], [134, -633, -1.6]];
const levels: LevelDef[] = [
  { id: 'smooth.block', unitM: 1e-6, hide: [4.5e-6, 2.7e-6], async build(k: Kit) { await k.mesh('smooth', 'block', FAR, { tintV: tint } as any); surround(k, { sides: 570, size: 14000, hole: { x: 701, back: 11, bottom: 1151 }, color: 0xdc9f86, part: { r: 0.18, t: 0.78, d: 0.45, g: 1.1 }, amp: 24, grain: 480, open: [3.6e-3, 2.1e-3], close: [2.6e-4, 1.3e-4], layers: [[-60, 0xdca78e, 6], [-340, 0xddb09a, 14], [-9000, 0xc98270, 22]] }); } },
  { id: 'smooth.cells', parent: 'smooth.block', unitM: 1e-6, show: [1.8e-4, 1.1e-4], box: { c: [CU[0], CU[1], -3], h: [48, 35, 12], soft: 2.2 }, async build(k) { await k.mesh('smooth', 'cells', P, { tintV: tint } as any); flow(k, [CAP], { spacing: 14, speed: 14, r: 1, wander: 0.3, sat: () => 0.75 }); } },
];
export const smooth: Site = { id: 'smooth_muscle', title: 'Smooth muscle', blurb: 'The wall of the bladder, and the muscle cells you cannot command.', from: ['urinary_bladder', 'left_ureter', 'right_ureter'], handover: [0.012, 0.0066], levels, hero: 1, stops: [
  { level: 'smooth.block', at: [0, -540, 0], dir: [0.1, 0.18, 1], fov: 1.24e-3, title: 'Wall of the bladder', caption: 'Muscle bundles run in every direction, so the bladder squeezes from all sides at once. The lining above them stretches as it fills.', labels: [{ text: 'Stretchy lining', at: [400, -30, 0], note: 'urothelium' }, { text: 'Loose layer', at: [-420, -200, 0], note: 'folds and unfolds' }, { text: 'Muscle, cut lengthwise', at: [40, -540, 0] }, { text: 'Muscle, cut across', at: [70, -745, 0] }] },
  { level: 'smooth.cells', em: 'tem', at: CU, dir: [0.1, 0.16, 1], fov: 5.5e-5, title: 'Smooth muscle cells', caption: 'Spindles without stripes: their filaments run from dark anchor points instead of lining up in rows. Above they are cut lengthwise, below across.', labels: [{ text: 'Nucleus', at: [65.9, -616.2, 0], note: 'one in each cell' }, { text: 'Nerve thread', at: [36.5, -621.2, 0], note: 'swellings release the signal' }, { text: 'Capillary', at: [22, -632, -1] }, { text: 'Cells cut across', at: [52, -653, 0] }], range: 5 },
] };
