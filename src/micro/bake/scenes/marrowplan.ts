// Shared by the bake (node) and the level (browser). Micrometres round the middle of the marrow window.
export type P3 = [number, number, number];
/** Middle line and half width of the sinus. */
export const sinusY = (x: number) => 27 + 0.1 * x + 6 * Math.sin(x * 0.026 + 0.4), sinusW = (x: number) => 16.5 + 3 * Math.sin(x * 0.041 + 2);
export const WINDOW: P3 = [95, -905, 0];
/** Megakaryocyte: centre and radius; where its arms pass through the wall. */
export const MK: [number, number, number] = [-24, -19, 27];
export const ARMS: P3[][] = [[[-22, 0, -3], [-19, 9, -3], [-12, 17, -2.5], [2, 23, -3], [20, 27, -4], [37, 31, -6]], [[-33, 0, -5], [-36, 9, -5], [-31, 18, -5.5], [-19, 26, -6], [-6, 33, -8]], [[-10, -3, -6], [-5, 8, -6], [6, 14, -7], [22, 18, -8], [32, 21, -10]]];
