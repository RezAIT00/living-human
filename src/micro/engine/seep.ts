// A gland at work: grains of hormone leave the cells beside a vessel, cross its wall and are carried off. The more of it the body has in its blood, the more there are.
import * as THREE from 'three/webgpu';
import type { Kit, V3 } from './stage';
import type { Part } from './look';
import { live } from '../live';
import { rand } from '../levels/molecules';
/** path: middle line of the vessel in level units, r: its half width; key, rest: which plasma level drives it and its value at rest; n: grains when release is at its height. */
export interface SeepOpts { r: number; key: string; rest: number; n?: number; size?: number; reach?: number; speed?: number; part: Part; seed?: number }
/** Share of the grains that is under way for a plasma level given in multiples of the resting one. */
export const release = (ratio: number) => Math.max(0.03, Math.min(1, 0.28 * Math.pow(Math.max(0, ratio), 0.65)));
export function seep(k: Kit, path: V3[], o: SeepOpts) {
  const R = rand(o.seed ?? 9), c = new THREE.CatmullRomCurve3(path.map((q) => new THREE.Vector3(...q)), false, 'centripetal'), L = c.getLength(), n = o.n ?? 70, reach = o.reach ?? 1.8, P = c.getSpacedPoints(200), at = (s: number, v: THREE.Vector3) => { const f = Math.max(0, Math.min(1, s / L)) * 200, i = Math.min(199, Math.floor(f)); return v.copy(P[i]).lerp(P[i + 1], f - i); };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), t = new THREE.Vector3(); const cells = Array.from({ length: n }, (_, i) => ({ s: 0, side: 1, out: 0, inn: 0, z: 0, u: R(), v: 0.8 + 0.5 * R(), on: i / n, k: 0 })); type G = (typeof cells)[0];
  const deal = (g: G) => { g.s = R() * L * 0.9; g.side = R() < 0.5 ? -1 : 1; g.out = o.r + 0.5 + reach * R(); g.inn = o.r * 0.75 * (R() - 0.25); g.z = R(); }; cells.forEach(deal); const S = (x: number) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
  const m = k.swarm(new THREE.IcosahedronGeometry(1, 2), n, () => {}, { part: o.part, shadow: false } as any), d = new THREE.Object3D();
  k.tick(({ dt }) => { const want = release(live.hormone(o.key, o.rest, dt)); cells.forEach((g, i) => { const awake = g.on < want ? 1 : 0; g.u += dt * 0.16 * g.v; if (g.u >= 1) { g.u -= 1; deal(g); g.k = awake; } const cross = S((g.u - 0.12) / 0.34), ride = Math.max(0, g.u - 0.3), s = g.s + ride * ride * (o.speed ?? 26); at(s, a); at(s + 0.5, b); t.copy(b).sub(a).normalize(); const off = g.side * (g.out + (g.inn - g.out) * cross); d.position.set(a.x - t.y * off, a.y + t.x * off, 0.42 - cross * (0.5 + g.z * 1.1)); d.scale.setScalar((o.size ?? 0.2) * Math.max(0.001, g.k * S(g.u / 0.08) * S((1 - g.u) / 0.12) * (s < L ? 1 : 0))); d.updateMatrix(); m.setMatrixAt(i, d.matrix); }); m.instanceMatrix.needsUpdate = true; });
  return m;
}
