// Shared by the bake (node) and the level (browser): where the pyramidal cell in the middle sends its branches. Micrometres, y = 0 at the pia.
export type P3 = [number, number, number];
export const HERO: P3 = [40, -820, 0];
/** [points from the cell body outward, radius at the start, radius at the end]; relative to HERO */
export const APICAL: P3[] = [[0, 6, -1], [1, 16, -0.5], [-1, 32, 2], [2, 56, 3.5], [0, 90, 4], [-6, 170, 8], [2, 300, 12], [-8, 460, 14], [4, 600, 12]];
export const BASAL: P3[][] = [
  [[-5, -4, -1], [-15, -8, 0.5], [-29, -9, 3], [-47, -17, 4], [-72, -22, 6], [-120, -52, 9]],
  [[5, -4, -1], [16, -7, 1], [30, -14, 3.5], [45, -15, 3], [74, -27, 6], [130, -44, 10]],
  [[-4, -7, -1], [-10, -18, 1], [-15, -32, 3], [-27, -48, 5], [-44, -80, 8], [-58, -130, 10]],
  [[4, -7, -1], [13, -17, 0], [20, -30, 2.5], [22, -48, 4.5], [40, -86, 8], [46, -140, 10]],
  [[-6, 0, -2], [-17, 5, -1], [-31, 12, 2], [-52, 16, 4], [-84, 30, 7], [-130, 40, 10]],
  [[6, 0, -2], [18, 6, 0], [33, 8, 3], [55, 19, 4], [90, 26, 8], [138, 58, 10]],
];
export const OBLIQUE: P3[][] = [[[0, 26, 1.5], [10, 33, 3], [27, 39, 4], [52, 41, 5], [96, 60, 8]], [[1, 36, 2.5], [-12, 40, 4], [-30, 38, 4.5], [-58, 46, 6], [-110, 62, 8]]];
export const AXON: P3[] = [[0, -8, -2], [-1, -18, -2.5], [1, -34, -2], [-1, -60, 0], [2, -140, 3], [-4, -400, 5], [6, -900, 6], [0, -2000, 6]];
/** The capillary beside the cell. */
export const CAP: P3[] = [[-90, 38, -9], [-66, 30, -6], [-44, 27, -3.4], [-24, 31, -4], [-14, 42, -7], [-10, 62, -12]];
/** Layers I-VI: lower edges (um) and the size and spacing of their cell bodies. Human temporal cortex, rounded. */
export const LAYERS: { to: number; r: number; gap: number }[] = [{ to: -240, r: 4.2, gap: 74 }, { to: -470, r: 6.2, gap: 21 }, { to: -1180, r: 8, gap: 27 }, { to: -1440, r: 5.4, gap: 17.5 }, { to: -1980, r: 9.4, gap: 31 }, { to: -2640, r: 7.2, gap: 25 }];
/** Half the width of the drawn sheet. */
export const WIDE = 3350;
/** Vessels that leave the surface at right angles and dive into the cortex: x, length, radius at the top, 1 = vein. */
export const DIVE: [number, number, number, number][] = [[-3080, 1700, 16, 0], [-2690, 2300, 20, 1], [-2330, 900, 11, 0], [-1960, 2000, 16, 0], [-1540, 1250, 14, 1], [-1080, 1560, 15, 0], [-350, 1950, 20, 1], [420, 2150, 17, 0], [800, 1300, 14, 1], [1130, 950, 12, 0], [1650, 1800, 16, 0], [2080, 2250, 21, 1], [2480, 1100, 12, 0], [2900, 1650, 16, 0], [3230, 1400, 15, 1]];
/** The part of a diving vessel that lies in the cut face, from the surface down. */
export const divePath = ([x, l]: [number, number, number, number]): P3[] => Array.from({ length: 13 }, (_, i) => [x + (i ? 22 * Math.sin(i * 0.9 + x) + 14 * Math.sin(i * 2.3 + x * 2) : 0), -(l * i) / 12, -7 + 4 * Math.sin(i * 1.7 + x * 3)] as P3);
