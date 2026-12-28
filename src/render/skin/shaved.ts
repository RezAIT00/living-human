/** Where the scalp is clipped round an opening in the skull: a star-shaped outline in the plane that touches the head there, 32 radii. `Hair.shave` writes it, the skin reads it: no tint from under the hair where there is no hair. */
import * as THREE from 'three/webgpu';
import { atan, dot, float, floor, fract, int, length, mix, positionGeometry, smoothstep, uniformArray, vec2 } from '../tsl';
const N = 32, data = Array.from({ length: N + 3 }, () => new THREE.Vector4()), u = uniformArray(data) as any;          // centre and on/off, two axes, then one radius each
/** `rest`: points of the lifted flap in the rest pose; null = grown back */
export function outline(rest: { count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number } | null, margin: number) {
  if (!rest) { data[0].w = 0; return; }
  const c = new THREE.Vector3(), n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), q = new THREE.Vector3(), r = new Float32Array(N);
  for (let i = 0; i < rest.count; i++) c.add(q.set(rest.getX(i), rest.getY(i), rest.getZ(i))); c.divideScalar(rest.count); n.copy(c).sub(q.set(0, 1.62, 0)).normalize(); e1.set(0, 0, 1).addScaledVector(n, -n.z).normalize(); e2.crossVectors(n, e1);
  for (let i = 0; i < rest.count; i++) { q.set(rest.getX(i), rest.getY(i), rest.getZ(i)).sub(c); const a = q.dot(e1), b = q.dot(e2), l = Math.hypot(a, b), k = Math.floor((Math.atan2(b, a) / (2 * Math.PI) + 1) * N) % N; r[k] = Math.max(r[k], l); }
  for (let k = 0; k < N; k++) if (!r[k]) r[k] = Math.max(r[(k + 1) % N], r[(k + N - 1) % N]);
  data[0].set(c.x, c.y, c.z, 1); data[1].set(e1.x, e1.y, e1.z, 0); data[2].set(e2.x, e2.y, e2.z, 0); for (let k = 0; k < N; k++) data[3 + k].x = r[k] + margin;
}
/** 1 inside the clipped field, 0 in the hair; for the vertex stage: the caller puts it into a varying it already has, a fragment may take 16 inputs and the skin uses them all */
export const shaved = () => {
  const o = (positionGeometry as any).sub(u.element(int(0)).xyz).toVar(), p = vec2(dot(o, u.element(int(1)).xyz), dot(o, u.element(int(2)).xyz)).toVar(), t = fract((atan(p.y, p.x.add(1e-7)) as any).div(2 * Math.PI).add(1)).mul(N).sub(0.5).add(N).toVar(), k = floor(t).toVar();
  const at = (v: any) => u.element(int(v).mod(int(N)).add(int(3))).x, r = mix(at(k), at(k.add(1)), fract(t));
  return smoothstep(0.0035, -0.0015, length(p).sub(r)).mul(smoothstep(0.09, 0.07, length(o))).mul(u.element(int(0)).w) as any;
};
