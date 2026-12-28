/** Food on its way down, as the cut face shows it: a chewed lump on the path physiology publishes, with the mucosa stretched round it. */
import * as THREE from 'three/webgpu';
import { dot, float, ivec2, mix, smoothstep, vec3 } from '../tsl';
import { pick as select } from './lib';
import type { Ctx } from '../../core/contracts';
import { FOOD_ROW } from './capspec';

const N = 4, data = new Float32Array(N * 3 * 4);      // rows: [centre, radius] [direction, stretch] [colour, 1 = liquid]; they live in the recipe texture
/** linear colours of the chewed food, by eye */
const COLOUR: [RegExp, [number, number, number], number][] = [[/water|glucose/, [0.30, 0.27, 0.24], 1], [/milk/, [0.74, 0.71, 0.64], 1], [/orange/, [0.72, 0.38, 0.05], 1], [/apple/, [0.62, 0.445, 0.225], 0], [/banana/, [0.68, 0.55, 0.30], 0], [/chicken/, [0.58, 0.42, 0.28], 0], [/rice/, [0.70, 0.66, 0.56], 0], [/bread|pasta|spaghetti/, [0.60, 0.42, 0.22], 0], [/egg/, [0.68, 0.52, 0.18], 0]];
const KEY: Record<string, string> = { mouth: 'tongue', pharynx: 'laryngopharynx', oesophagus: 'oesophagus' };

/** rest position on a centre line, direction and radius */
const along = (P: Float32Array, R: Float32Array, s: number) => { const n = P.length / 3, x = Math.max(0, Math.min(0.9999, s)) * (n - 1), i = Math.floor(x), t = x - i, q = (k: number, c: number) => P[Math.min(n - 1, Math.max(0, k)) * 3 + c]; return { p: [0, 1, 2].map((c) => q(i, c) * (1 - t) + q(i + 1, c) * t) as [number, number, number], d: [0, 1, 2].map((c) => q(i + 2, c) - q(i - 1, c)) as [number, number, number], r: R[i] ?? 0.008 }; };
/** Volume, colour and share of undissolved food in the stomach, and how full the upper small bowel is (0..1), from physiology's own list */
export function stomachContents(ctx: Ctx): { ml: number; colour: [number, number, number]; share: number; small: number } {
  const g = ctx.services.physio?.state.gut, ml = g?.stomachMl ?? 35, sum = [0, 0, 0]; let v = 0, small = 0; for (const o of g?.boluses ?? []) { if (o.stage === 'duodenum' || o.stage === 'jejunum') small += Math.max(0, o.volumeMl); if (o.stage !== 'stomach') continue; const c = COLOUR.find(([r]) => r.test(o.food))?.[1] ?? [0.46, 0.30, 0.15], w = Math.max(0, o.volumeMl) * (1 - 0.6 * Math.min(1, Math.max(0, o.s))); for (let i = 0; i < 3; i++) sum[i] += c[i] * w; v += w; }
  return { ml, colour: v > 0 ? [sum[0] / v, sum[1] / v, sum[2] / v] : [0.4, 0.3, 0.15], share: v > 0 ? Math.min(0.85, v / Math.max(40, ml)) : 0, small: Math.min(1, small / 120) };
}
export function updateFood(ctx: Ctx, tex: THREE.DataTexture) {
  const a = ctx.services.anatomy, b = ctx.services.body, all = ctx.services.physio?.state.gut.boluses ?? []; let k = 0;
  if (a) for (const o of all) {
    if (k >= N || !KEY[o.stage]) continue; const line = a.centerline(o.stage); if (!line) continue;
    const { p, d } = along(line.points, line.radii, o.s), id = a.byKey(KEY[o.stage])?.id, w = b ? b.restToWorld(p, id) : p, e = b ? b.restToWorld([p[0] + d[0], p[1] + d[1], p[2] + d[2]], id) : [p[0] + d[0], p[1] + d[1], p[2] + d[2]], v = new THREE.Vector3(e[0] - w[0], e[1] - w[1], e[2] - w[2]).normalize();
    const stretch = o.stage === 'oesophagus' ? 2.3 : o.stage === 'pharynx' ? 1.8 : 1.25, radius = Math.min(0.0125, Math.cbrt(3 * Math.max(1, o.volumeMl) * 0.7e-6 / (4 * Math.PI * stretch))), c = COLOUR.find(([r]) => r.test(o.food)) ?? [/./, [0.46, 0.30, 0.15], 0] as const;
    data.set([w[0], w[1], w[2], radius, v.x, v.y, v.z, stretch, ...c[1], c[2]], k++ * 12);
  }
  let same = true; for (let i = k; i < N; i++) if (data[i * 12 + 3]) { data[i * 12 + 3] = 0; same = false; } if (!k && same) return; const d = tex.image.data as unknown as Float32Array, w = tex.image.width * 4; for (let i = 0; i < N; i++) d.set(data.subarray(i * 12, i * 12 + 12), (FOOD_ROW + i) * w); tex.needsUpdate = true;
}
/** [colour with food in it, 0..1 where food or its stretched wall is] */
export function foodIn(node: any, col: any, P: any, wob: any, cell: any) {
  let c = col, any: any = float(0), wet: any = float(0);
  for (let i = 0; i < N; i++) {
    const A = node.load(ivec2(0, FOOD_ROW + i)).toVar(), B = node.load(ivec2(1, FOOD_ROW + i)).toVar(), F = node.load(ivec2(2, FOOD_ROW + i)).toVar(), q = P.sub(A.xyz).toVar(), al = dot(q, B.xyz), on = A.w.greaterThan(0.0001), r = A.w.max(0.0001);
    const rr = dot(q, q).sub(al.mul(al)).div(r.mul(r)).add(al.div(r.mul(B.w.max(1))).pow(2)).add(wob.r.sub(0.5).mul(0.35)), core = smoothstep(1.06, 0.96, rr).mul(select(on, float(1), float(0))), ring = smoothstep(1.75, 1.45, rr).mul(select(on, float(1), float(0)));
    const lump = F.xyz.mul(mix(float(0.80), float(1.12), smoothstep(0.2, 0.8, cell.r.mul(0.6).add(wob.r.mul(0.4))))).mul(smoothstep(0, 0.30, cell.g).mul(0.16).add(0.84)).mul(wob.a.sub(0.5).mul(0.6).add(1)), stuff = mix(lump, F.xyz.mul(wob.r.mul(0.2).add(0.9)), F.w);
    c = mix(mix(c, vec3(0.56, 0.235, 0.185).mul(wob.a.sub(0.5).mul(0.3).add(1)), ring), stuff, core); any = any.max(ring); wet = wet.max(core);
  }
  return { col: c, on: any, wet };
}
