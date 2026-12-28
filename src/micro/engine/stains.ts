// How each part takes a stain: a letter for haematoxylin and eosin, a digit (0-9) for how dark it is in a transmission electron micrograph.
import type { Part } from './look';
/** Colour of white light behind a routine section: h nuclei, b bluish cytoplasm, e cytoplasm, q pale cytoplasm, m muscle, c collagen, r red cells, o bone, k keratin, n myelin (dissolved, pale), d dense pink, g mucus, p nearly clear, w empty or fat (washed out in processing). */
export const HE: Record<string, number> = { h: 0x4b3a8c, b: 0xa886c8, e: 0xe094c0, q: 0xeebedb, m: 0xd876a6, c: 0xe9acd0, r: 0xd4557c, o: 0xe59cc4, k: 0xdc84b4, n: 0xf2e2ef, d: 0xb84a86, g: 0xb8c0e4, p: 0xf5dcea, w: 0xfaf6fa };
/** Parts 0-13 of the plate scenes (src/micro/bake/platekit.ts), then six unused ids. */
const PLATE = 'h6 h9 e7 e7 c3 c5 m5 r9 c4 w1 h8 w2 e6 c5 e4 e4 e4 e4 e4 e4 ';
/** In the order of each scene's part ids (src/micro/bake/scenes/<scene>.ts). */
const T: Record<string, string> = {
  skin: 'k7 b5 e4 b5 h5 b5 c4 c4 w1 c4 m5 m5 e4 d7 k6 e4 p2 m5 b4 b4 n4 c5 w0 k7', muscle: 'm4 m4 c4 c4 c4 m5 m5 e4 n5 m5 m5 c8 h5 e7 p6 p3 r9 p4 c4', cardiac: 'm4 d8 h5 c3 e4 c4 w1 m5 m5 m5 e6 e9 e9 p4 e8 p2 e9 e5',
  bone: 'o7 o7 b8 w1 m5 m5 n4 c4 c4 b4 e4 h5 e8 b4 e4 e7 b6 o7', liver: 'e4 h5 e4 c5 p1 p1 m4 b4 b4 c4 b5 p4 w1 c4 w0 c8 w2', lung: 'e4 e4 b4 b4 m5 m5 b4 m5 c4 c4 r9 e4 h5 w2 p4',
  villus: 'e4 k5 g2 g1 h5 c3 p1 e5 m5 m5 b4 m5 c4 m5 m5 b4 c5 m5 k8 e3 e6 e6 e6 e9 p2', nephron: 'e4 q4 e5 c3 c4 q4 e5 b4 m5 m5 e4 c4 h5 b5 c5 e6 e5 r9 w0 e4', capillary: 'c4 p1 m5 m5 e5 m5 h5 b4 b4 k3 c4 p7 p5 e7 e9 e8 w1',
  islet: 'b5 h5 q4 q4 q4 e5 c4 b4 m5 m5 e8 w0 w1 c4 b9', nerve: 'c4 c5 c3 n9 e2 b5 h5 e3 m5 m5 e5 w1 e4 e7 e5 n8 c5 p5 e6 e9', synapse: 'm4 e3 n9 e3 b4 h5 c4 e5 e3 e9 m5 e8 e7 e9 c4 e3 e9 e4', organelle: 'e9 e9 e9 e4 e9 b8 e3 e5',
  cortex: 'q4 n5 c4 m5 m5 q3 q3 b4 b4 h9 h7 e7 p6 q3 q4 n9 p3 e5 e6 q4 e8 q3 e7 d9 e6 e5 q4 q3 p2',
  vessel: 'c2 w1 c3 m5 d2 d2 e5 r7 m4 e4 n4 c5 m5 e4 h5 m5 c2 d2 c4 e5 c2 e7 e8 e8 e8 e5 e4 c3',
  cartilage: 'g3 b5 o6 b6 g4 h7 g2 c5 g3 w0 e6 r7 c5 g3',
  trachea: 'e4 e5 h5 g2 c5 c3 c5 e5 c4 g3 b5 h6 e4 w0 m5 m5 c5 g4 b5 c4 c4 r7 g1 w0 w0 w0 w0 w0 w0 w0 e4 q3 b5 h5 e7 g2 c5 c6 c4 e5 c3 e5 b4', oesophagus: 'e4 e4 e4 b5 h5 c3 e5 r7 m5 c4 g3 h6 e4 g1 m5 m5 m5 m5 n5 b6 c4 c4 w0 e6 c5 c4 h6',
  gallbladder: 'e4 e6 h5 c3 e5 r7 m5 m5 c4 m5 m5 w0 e5 c5 h6 e6 c5 e7 q3 n5',
  marrow: 'o6 b6 w0 e5 r6 b5 c4 b5 e4 b5 q4 h6 e4 e4 e5 c3 d8 e8 e7 r5 r7',
  retina: 'e5 q3 q4 h5 e4 h6 e4 h8 e6 e4 k7 e4 k6 b4 b9 h6 d4 w1 c4 k8 m5 r7 e5 e7 e4 b7 q3 e4 e6',
  colon: 'e4 q4 g2 h6 b5 c4 c3 e5 r7 b5 m6 c3 g1 e7 e7 c5 b7 h9 m5 e4 w0 q7 b6',
  stomach: 'q4 q2 h6 d4 e7 e8 b6 e5 b4 c4 c3 e5 r7 c5 m6 c3 g1 e7 b7 m5 e4',
  thyroid: 'e4 h6 d5 c3 m5 r7 c4 q3 e7 e5 d8 e7 b6 c5 h5 e4 e8',
  lymph: 'b4 h7 b3 h4 q3 h4 h8 q3 h4 e4 h4 c5 r7 c4 c4 e4 b5 h8 e7 e6 e4 e4 h8',
  tendon: 'c5 e4 h7 c3 m5 r7 w0 c4 e4 h6 c3 e7 b6 e4 c6 n5',
  tooth: 'w1 o5 o6 w2 o7 c3 b5 h6 c3 m5 r7 n4 h6 w5 w5 w7 w2 c4 e4',
  cochlea: 'e6 e6 h6 e3 e3 q3 e3 e4 c5 n5 o6 e6 c3 e4 c4 e8 c3 e7 w1 m5 r7 b5 e6 e4',
  spleen: 'r9 b4 h6 e4 r7 k9 e4 c5 c4 c5 m5 r7 q3 b5 c3 c3 e7 h9 e4 b6',
  adrenal: 'e4 q3 d6 b5 b4 h6 h9 e7 w2 e7 e5 e5 r2 r9 c4 c3 o8 b9 w1 b4 m5 n4 w3 w0',
  hair: 'b5 q4 e4 k8 e4 k7 k7 e5 b6 h6 h9 o9 c4 q2 m5 c5 c4 w0 e4 r9 e5 c4 q4 e7 e7 d8 h9 g1 w0',
  taste: 'e4 b5 k6 h6 h9 e7 q3 e5 e5 e4 c5 c3 c4 e4 r9 n4 b5 d8 e4 m6 c3 e7 e7 e6 w0 w1 q2',
  testis: 'q3 b5 q4 q3 b4 h9 h9 e8 h9 e6 c4 e5 d5 c3 e4 r9 c5 e7 e7 w1 w0 e6 e6',
  smell: PLATE + 'q3 e5 b5 e5 e5 g2 q4 e7 n5 c5 o6 w3 d8 c5',
  smooth: PLATE + 'm4 e5 q4 b5 m5 e8 n3 m5 c3',
  pituitary: PLATE + 'd4 b5 q3 e9 e7 k6 b5 q4 q5 e4 e9 w1 q5',
  thymus: PLATE + 'b4 q3 q4 h8 d6 d5 w1 k8 b4',
  airway: 'e4 e5 q3 h5 e7 d8 g2 b5 c4 c3 m5 e5 e5 c5 c4',
  /* cell interiors share one list of parts (src/micro/bake/cellkit.ts), numbered from 100 */
  cell: 'e3 e9 h9 h4 h8 h9 b7 q6 e6 e8 b8 p3 d9 e5 e5 e8 q4 b7 k9 q7 e2',
  'lung.barrier': 'e5 e5 c6 e3 p2 e8 e5 e7 c4 w1 r9 e8 h6 e9 e8',
};
const CELL = T.cell.split(' ');
export function stained(scene: string, part: string, P: Record<number, Part>): Record<number, Part> { const t = (T[`${scene}.${part}`] ?? T[scene])?.split(' '); if (!t) return P; const o: Record<number, Part> = {}; for (const k of Object.keys(P).map(Number)) { const q = (k >= 100 ? CELL[k - 100] : t[k]) ?? 'e4'; o[k] = { ...P[k], he: HE[q[0]], em: +q[1] / 9 }; } return o; }
/** Props carry no scene table: purple things are nuclei, pale things are fibre, the rest is cytoplasm. */
export function guess(r: number, g: number, b: number): [number, number] { const l = 0.3 * r + 0.5 * g + 0.2 * b; return [b > g * 1.2 && b > r * 0.62 ? HE.h : r > g * 5 ? HE.r : l > 0.5 ? HE.c : HE.e, Math.min(1, 0.2 + 0.75 * (1 - Math.sqrt(l)))]; }
