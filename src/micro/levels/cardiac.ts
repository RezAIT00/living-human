// Heart muscle: branched cells beating together, the stepped joint between two of them, and the same sarcomere as in skeletal muscle.
import * as THREE from 'three/webgpu';
import type { Site } from '../sites';
import type { Kit, LevelDef, V3 } from '../engine/stage';
import type { N, Part } from '../engine/look';
import { loadData } from '../engine/assets';
import { surround } from '../engine/props';
import { flow } from '../engine/flow';
import { live } from '../live';
import { striate, sarcomere, crossbridge, SARC_STOP, CROSS_STOP, A0 } from './muscle';
/** Ids match src/micro/bake/scenes/cardiac.ts. */
const P: Record<number, Part> = { 0: { c: 0x983f36, r: 0.42, t: 0.62, d: 0.45, v: 0.4, s: 0xb4523e, g: 0.36 }, 1: { c: 0x4a161e, r: 0.42, t: 0.35, d: 0.4 }, 2: { c: 0x5c4470, r: 0.42, t: 0.5, d: 0.5, v: 0.35 }, 3: { c: 0xd6b8a8, r: 0.42, t: 0.7, d: 0.8, v: 0.4 }, 4: { c: 0xd09482, r: 0.36, t: 0.8, d: 0.4, g: 0.6 }, 5: { c: 0xdccabf, r: 0.32, t: 0.7, d: 0.6, g: 0.8, v: 0.3 }, 6: { c: 0xd9b775, r: 0.3, t: 0.85, d: 0.25, g: 0.7, v: 0.3, s: 0xe8b860 }, 7: { c: 0xb0483a, r: 0.42, t: 0.65, d: 0.75, g: 0.45, v: 0.55 }, 8: { c: 0x6e4664, r: 0.42, t: 0.6, d: 0.75, g: 0.45, v: 0.55 }, 9: { c: 0xa85448, r: 0.42, t: 0.65, d: 0.35, v: 0.25, s: 0xc87660 }, 10: { c: 0x8f6a48, r: 0.36, t: 0.65, d: 0.3, v: 0.25 }, 11: { c: 0xe2c4b0, r: 0.32, t: 0.75, d: 0.2 }, 12: { c: 0x5a3a4c, r: 0.5, t: 0.3, d: 0.6 }, 13: { c: 0x9fb6bd, r: 0.3, t: 0.75, d: 0.25, g: 0.6 }, 14: { c: 0xc09468, r: 0.36, t: 0.7, d: 0.2 }, 15: { c: 0xcfa894, r: 0.5, t: 0.7, d: 0.7, v: 0.4 }, 16: { c: 0x6f86a8, r: 0.35, t: 0.6, d: 0.3 }, 17: { c: 0xd9b24a, r: 0.32, t: 0.6, d: 0.25 } };
const S: V3 = [-6, -453, 0], SL = 2.2;
/** The wall shortens along its cells with every beat: drawn at 5 %, about a third of the real 15-20 %, so the view stays put. */
const pulse = (k: Kit, about: V3) => { const g = k.level.group, inner = new THREE.Group(); inner.position.set(...about); const hold = new THREE.Group(); hold.position.set(-about[0], -about[1], -about[2]); for (const c of [...g.children]) hold.add(c); inner.add(hold); g.add(inner); k.tick(({ dt }) => { live.update(dt); inner.scale.set(1 - 0.05 * live.systole, 1 + 0.02 * live.systole, 1); }); };
const levels: LevelDef[] = [
  { id: 'cardiac.block', unitM: 1e-6, hide: [1.2e-5, 8e-6], async build(k) { await k.mesh('cardiac', 'block', P, { tintZ: (p: N, m: N) => striate(p.x, k, SL, m.z, 0.8) } as any); for (const m of [...k.level.group.children]) k.sides(m as THREE.Mesh, 660, 640); pulse(k, S);
    surround(k, { size: 13000, hole: { x: 1300, back: 33, bottom: 832 }, color: 0xa86458, part: { r: 0.3, t: 0.6, d: 0.55, g: 0.9 }, amp: 22, grain: 800, open: [5e-3, 3e-3], close: [5e-4, 2.4e-4], layers: [[-8, 0xdccabf, 0], [-140, 0xd9b775, 6], [-9000, 0xab5f54, 40]] }); } },
  { id: 'cardiac.window', parent: 'cardiac.block', unitM: 1e-6, show: [2.6e-4, 1.6e-4], hide: [1.1e-6, 7e-7], box: { c: [S[0], S[1], 12], h: [96, 62, 28], soft: 5 }, async build(k) { await k.mesh('cardiac', 'window', P, { tintZ: (p: N, m: N) => striate(p.x, k, SL, m.z, 0.9) } as any);
    const D = (await loadData('cardiac')).get('paths')!, paths: V3[][] = []; for (let i = 0; i < D.length;) { const n = D[i++], q: V3[] = []; for (let j = 0; j < n; j++, i += 3) if (Math.abs(D[i] - S[0]) < 104 && Math.abs(D[i + 1] - S[1]) < 70) q.push([D[i], D[i + 1], D[i + 2]]); if (q.length > 3) paths.push(q); }
    flow(k, paths, { spacing: 13, speed: 26, r: 2.5, fold: true, seed: 7 }); pulse(k, S); } },
  { id: 'cardiac.disc', parent: 'cardiac.window', at: [S[0], S[1], 0.4], unitM: 1e-6, show: [3e-5, 1.8e-5], hide: [4.2e-7, 2.6e-7], box: { c: [0, 0, 6], h: [8.1, 4.95, 7], soft: 0.5 }, async build(k) { await k.mesh('cardiac', 'disc', P, { tintZ: (p: N, m: N) => striate((p.x as N).add(0.02), k, SL, m.z, 0.55) } as any); pulse(k, [0, 0, 0]); } },
  sarcomere('cardiac.sarcomere', 'cardiac.disc', [3.4, 0, -0.1], [0, -90, 0], [3.4e-6, 2.3e-6]), crossbridge('cardiac.crossbridge', 'cardiac.sarcomere', [560 + A0 * 0.2887, A0 / 2, 520]),
];
export const cardiac: Site = { id: 'cardiac_muscle', title: 'Heart muscle', blurb: 'Branched cells that beat as one, locked together end to end.', from: ['left_ventricle', 'right_ventricle'], handover: [0.02, 0.009], levels, hero: 1, stops: [
  { level: 'cardiac.block', at: [0, -330, 0], dir: [0.16, 0.26, 1], fov: 7.6e-4, title: 'Wall of the heart', caption: 'Sheets of muscle under a thin, fatty outer skin. Every cell lies within a hair’s breadth of a capillary.', labels: [{ text: 'Epicardium', at: [180, -3, 4], note: 'outer skin of the heart' }, { text: 'Fat', at: [-120, -26, 6] }, { text: 'Coronary artery', at: [260, -48, 22] }, { text: 'Muscle cells', at: [120, -520, 0], note: 'branched, joined end to end' }] },
  { level: 'cardiac.window', at: [S[0], S[1], 0], dir: [0.18, 0.24, 1], fov: 1.12e-4, title: 'Heart muscle cells', caption: 'Each beat starts in one cell and jumps to the next. The dark steps are the joints that carry it.', labels: [{ text: 'Intercalated disc', at: [S[0], S[1], 0], note: 'joint between two cells' }, { text: 'Nucleus', at: [S[0] + 59, S[1] + 11, 0] }, { text: 'Capillary', at: [S[0] - 40, S[1] - 26, -2] }] },
  { level: 'cardiac.disc', em: 'tem', at: [0, 0, -0.1], dir: [0.14, 0.2, 1], fov: 8.2e-6, title: 'Intercalated disc', caption: 'Dark anchors hold the cells against the pull. Gap junctions on the flat steps let the current through. Roughly a quarter of the cell is mitochondria.', labels: [{ text: 'Anchoring junction', at: [0.05, 0.4, 0] }, { text: 'Gap junction', at: [0.9, 2.58, 0], note: 'passes the beat on' }, { text: 'Mitochondria', at: [-3.6, 0.86, 0] }, { text: 'Myofibril', at: [3.2, -1.72, 0] }] },
  SARC_STOP('cardiac.sarcomere'), CROSS_STOP('cardiac.crossbridge'),
] };
