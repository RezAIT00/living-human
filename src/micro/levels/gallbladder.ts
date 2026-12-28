// Wall of the gallbladder: a honeycomb of folds that thickens bile, over a loose net of muscle; then the tip of one fold.
import { mix, vec3, smoothstep } from 'three/tsl';
import type { Site } from '../sites';
import type { Kit, LevelDef, V3 } from '../engine/stage';
import type { N, Part } from '../engine/look';
import { surround } from '../engine/props';
/** Ids match src/micro/bake/scenes/gallbladder.ts. */
const P: Record<number, Part> = { 0: { c: 0xd9a888, r: 0.28, t: 0.8, d: 0.5, g: 0.9, v: 0.3 }, 1: { c: 0xe6bf9c, r: 0.22, t: 0.84, d: 0.45, g: 1.1 }, 2: { c: 0x6c4a86, r: 0.4, t: 0.5, d: 0.45, v: 0.35 }, 3: { c: 0xcf8d80, r: 0.38, t: 0.75, d: 0.6, v: 0.4 }, 4: { c: 0xc97a66, r: 0.34, t: 0.75, d: 0.4 }, 5: { c: 0x7e1d17, r: 0.34, t: 0.6, d: 0.6, g: 0.7 }, 6: { c: 0xb8604f, r: 0.32, t: 0.66, d: 0.6, v: 0.35 }, 7: { c: 0xb45a4e, r: 0.32, t: 0.66, d: 0.6, v: 0.35 }, 8: { c: 0xdcbcaa, r: 0.38, t: 0.68, d: 0.6, v: 0.35 }, 9: { c: 0xb8584a, r: 0.36, t: 0.65, d: 0.5, v: 0.4 }, 10: { c: 0x9a6070, r: 0.36, t: 0.65, d: 0.5, v: 0.4 }, 11: { c: 0xeac66e, r: 0.28, t: 0.9, d: 0.35, g: 0.8 }, 12: { c: 0xd8a896, r: 0.2, t: 0.8, d: 0.4, g: 1.2 }, 13: { c: 0xe6d6b8, r: 0.36, t: 0.68, d: 0.3 }, 14: { c: 0x8a6aa0, r: 0.38, t: 0.6, d: 0.4 }, 15: { c: 0xa8705c, r: 0.36, t: 0.7, d: 0.7 }, 16: { c: 0xe8dcc4, r: 0.38, t: 0.65, d: 0.35 }, 17: { c: 0xa85a3c, r: 0.36, t: 0.6, d: 0.3 }, 18: { c: 0xd8dcc0, r: 0.2, t: 0.88, d: 0.25, g: 0.9 }, 19: { c: 0xe6d3a4, r: 0.34, t: 0.7, d: 0.5 } };
const FX = -122, FY = -149, LX = -104, LY = -169, NX = -143, NY = -169;      // found by assets/work/opus-micro/gbf.ts on the baked field
const tint = (m: N, is: any): N => mix(vec3(1), mix(vec3(0.86, 0.84, 0.86), vec3(1.1, 1.07, 1.04), m.y), is(0, 3, 6, 7, 8, 14)).mul(mix(vec3(1), mix(vec3(0.9, 0.88, 0.88), vec3(1.1, 1.08, 1.04), m.z), is(6, 7))).mul(mix(vec3(1), mix(vec3(1.12, 1.08, 0.98), vec3(0.88, 0.84, 0.88), m.z), is(0))).mul(mix(vec3(1), vec3(0.62, 0.55, 0.85), is(5).mul(smoothstep(0.5, 1, m.z))));
const LOOK = { tintV: tint } as any, F: V3 = [FX, FY, 0];
const levels: LevelDef[] = [
  { id: 'gallbladder.block', unitM: 1e-6, hide: [1.8e-5, 1.2e-5], async build(k: Kit) { await k.mesh('gallbladder', 'block', P, LOOK); await k.breathe();
    surround(k, { sides: 900, size: 16000, hole: { x: 1300, back: 330, bottom: 1500 }, color: 0xcfae7c, part: { r: 0.16, t: 0.85, d: 0.55, g: 1.4, v: 0.4 }, amp: 90, grain: 300, open: [5e-3, 3e-3], close: [7e-4, 3e-4], layers: [[-440, 0xd9a888, -60], [-570, 0xcf8d80, 40], [-900, 0xb8604f, -60], [-9000, 0xdcbcaa, -70]] }); } },
  { id: 'gallbladder.fold', parent: 'gallbladder.block', at: [0, 0, 1.6], unitM: 1e-6, show: [5e-4, 3e-4], box: { c: [F[0], F[1], -8], h: [109, 61, 22], soft: 4 }, async build(k) { await k.mesh('gallbladder', 'fold', P, LOOK); } },
];
export const gallbladder: Site = { id: 'gallbladder' as any, title: 'Wall of the gallbladder', blurb: 'Folds that thicken bile between meals.', from: ['gallbladder'], handover: [0.012, 0.0065], levels, hero: 1, stops: [
  { level: 'gallbladder.block', at: [-20, -660, 0], dir: [0.12, 0.26, 1], fov: 1.72e-3, title: 'Wall of the gallbladder', caption: 'Bile waits here between meals. The folds take water out of it, then the muscle squeezes it into the gut when you eat fat.', labels: [{ text: 'Folds of the lining', at: [FX, -150, 0] }, { text: 'Muscle', at: [-420, -740, 0], note: 'loose bundles that run every way' }, { text: 'Outer coat', at: [520, -1010, 0], note: 'with vessels, nerves and fat' }] },
  { level: 'gallbladder.fold', at: [F[0], F[1], 0], dir: [0.12, 0.2, 1], fov: 1.12e-4, title: 'Tip of one fold', caption: 'One layer of tall cells draws water and salt from the bile. There are no mucus cells among them.', labels: [{ text: 'Tall lining cell', at: [LX, LY, 0] }, { text: 'Nucleus', at: [NX, NY, 0] }, { text: 'Core of the fold', at: [F[0], F[1] - 14, 0], note: 'capillaries carry the water away' }] },
] };
