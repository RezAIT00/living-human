// Thymus: lobules full of young T cells, the cells that school them, and a Hassall body.
import type { Site } from '../sites';
import type { Kit, LevelDef, V3 } from '../engine/stage';
import { surround } from '../engine/props';
import { flow } from '../engine/flow';
import { paint, plateTint } from '../engine/plate';
import type { Part } from '../engine/look';
/** Own ids match src/micro/bake/scenes/thymus.ts; the rest are shared by all plate scenes. */
const P = paint({ 4: { c: 0xb98a9c, r: 0.4, t: 0.72, d: 0.5, v: 0.25 }, 12: { c: 0xe6c0a8, r: 0.38, t: 0.74, d: 0.45 }, 20: { c: 0xc9a3bb, r: 0.36, t: 0.74, d: 0.4, v: 0.22 }, 21: { c: 0xf0cfa4, r: 0.34, t: 0.78, d: 0.35, v: 0.2 }, 22: { c: 0xe8a986, r: 0.34, t: 0.76, d: 0.35, v: 0.2 }, 23: { c: 0x3c2a55, r: 0.3, t: 0.5, d: 0.25, g: 0.8 }, 24: { c: 0xe2905f, r: 0.26, t: 0.78, d: 0.42, v: 0.26, g: 0.9 }, 25: { c: 0xdca088, r: 0.34, t: 0.74, d: 0.4, v: 0.24 }, 26: { c: 0xf6d479, r: 0.16, t: 0.88, d: 0.4, g: 1.1 }, 27: { c: 0x7a3b45, r: 0.34, t: 0.55, d: 0.2 }, 28: { c: 0xb58fb8, r: 0.36, t: 0.72, d: 0.4, v: 0.22 } }), tint = plateTint([12, 20, 21, 22, 24, 25, 28]);
/** From afar the packed nuclei of the outer layer make it dark. */
const FAR: Record<number, Part> = { ...P, 20: { ...P[20], c: 0x9a72ae }, 4: { ...P[4], c: 0x7e5a92 }, 21: { ...P[21], c: 0xefc9a8 }, 12: { ...P[12], c: 0xe8bfa6 } };
/** Middles of the close-ups and the vessel in the first, as in the bake. */
const FC: V3 = [-140, -150, 0], FH: V3 = [-128, -760, 0], CAP: V3[] = [[-210, -172, -1.6], [-180, -168, -1.5], [-158, -172, -1.6], [-136, -181, -1.6], [-120, -202, -1.8]];
const levels: LevelDef[] = [
  { id: 'thymus.block', unitM: 1e-6, hide: [4.5e-6, 2.7e-6], async build(k: Kit) { await k.mesh('thymus', 'block', FAR, { tintV: tint } as any); surround(k, { sides: 570, size: 14000, hole: { x: 701, back: 11, bottom: 1151 }, color: 0xe2b9a6, part: { r: 0.24, t: 0.76, d: 0.48, g: 1.1 }, amp: 22, grain: 440, open: [3.6e-3, 2.1e-3], close: [2.6e-4, 1.3e-4], layers: [[-20, 0xe6d2bc, 0], [-330, 0x9a78a0, 40], [-9000, 0xd9b2a4, 20]] }); } },
  { id: 'thymus.nursery', parent: 'thymus.block', unitM: 1e-6, show: [1.8e-4, 1.1e-4], box: { c: [FC[0], FC[1], -3], h: [48, 35, 12], soft: 2.2 }, async build(k) { await k.mesh('thymus', 'nursery', P, { tintV: tint } as any); flow(k, [CAP], { spacing: 13, speed: 10, r: 1, wander: 0.3, sat: () => 0.8 }); } },
  { id: 'thymus.hassall', parent: 'thymus.block', unitM: 1e-6, show: [1.8e-4, 1.1e-4], box: { c: [FH[0], FH[1], -3], h: [48, 35, 12], soft: 2.2 }, async build(k) { await k.mesh('thymus', 'hassall', P, { tintV: tint } as any); } },
];
export const thymus: Site = { id: 'thymus', title: 'Thymus', blurb: 'The school where T cells learn to spare your own body.', from: ['left_lobe_of_thymus', 'right_lobe_of_thymus'], handover: [0.012, 0.0066], levels, hero: 1, stops: [
  { level: 'thymus.block', at: [0, -540, 0], dir: [0.1, 0.18, 1], fov: 1.24e-3, title: 'Where T cells grow up', caption: 'Young T cells crowd the dark outer layer and finish in the pale middle. Shown as in a child: after puberty most of the thymus turns to fat.', labels: [{ text: 'Outer layer', at: [380, -200, 0], note: 'cortex' }, { text: 'Middle', at: [330, -720, 0], note: 'medulla' }, { text: 'Wall between lobules', at: [-396, -330, 0] }, { text: 'Hassall body', at: [-128, -760, 0] }] },
  { level: 'thymus.nursery', em: 'tem', at: FC, dir: [0.1, 0.16, 1], fov: 5.5e-5, title: 'A strict school', caption: 'Branching cells test each young T cell. Those that fail, by far the most, die here and are cleared away.', labels: [{ text: 'Teaching cell', at: [-163, -137.5, 0], note: 'epithelial cell' }, { text: 'Clearing cell', at: [-123.5, -144, 0], note: 'macrophage' }, { text: 'Dead T cell', at: [-126.6, -139.6, 0] }, { text: 'Capillary', at: [-147, -172, -1] }], range: 5 },
  { level: 'thymus.hassall', em: 'tem', at: FH, dir: [0.1, 0.16, 1], fov: 5.5e-5, title: 'Hassall body', caption: 'Flat cells wrapped like an onion round a horny core. They are found only in the thymus and seem to help make calming T cells.', labels: [{ text: 'Horny core', at: [-128, -760, 0], note: 'keratin' }, { text: 'Wrapped cell', at: [-104.6, -761, 0] }, { text: 'Supporting cell', at: [-162, -773, 0] }], range: 6 },
] };
