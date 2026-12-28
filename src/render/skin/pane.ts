/** A dive into the body opens only a round window in skin, shorts and body hair. src/micro writes `scene.userData.window` every frame of a dive; `windowOk` tells it that this side listens. */
import * as THREE from 'three/webgpu';
import { dot, float, length, mx_noise_float, positionWorld, select, smoothstep, uniform } from '../tsl';
import { pixelNoise } from '../shared';
const at = uniform(new THREE.Vector4()), edge = uniform(new THREE.Vector2(0.015, 0)), way = uniform(new THREE.Vector3());
/** true where the skin is still there; dithered, and the same in every layer so that their edges lie on each other */
export const paned = (averted?: any): any => {
  /* a tube along `dir` (from the organ to the camera): deep organs need it. Without `dir` it is a ball. */
  const p = positionWorld as any, R = at.w.mul(edge.y), q = p.sub(at.xyz).toVar(), along = dot(q, way).toVar(), d = length(q.sub(way.mul(along))).add(mx_noise_float(p.mul(45)).mul(0.012));
  const here = smoothstep(R.sub(edge.x), R.add(edge.x), d).oneMinus().mul(select(edge.y.greaterThan(0.001).and(along.greaterThan(-0.02)), float(1), float(0))).lessThan(pixelNoise(13).mul(0.998).add(0.001));
  /* hair on the far side of a limb stands behind the ball of the window, but is seen through it: the skin there shows its back and is not drawn */
  return averted ? (here as any).and(averted.and(edge.y.greaterThan(0.001)).and(length(q).lessThan(R.mul(4).add(0.06))).not()) : here;
};
export function stepPane(scene: THREE.Object3D) {
  const w = scene.userData.window as { at: THREE.Vector3; dir?: THREE.Vector3; r: number; soft: number; on: number } | undefined, on = w?.at ? THREE.MathUtils.clamp(w.on ?? 0, 0, 1) : 0;
  edge.value.y = on; if (w && on) { at.value.set(w.at.x, w.at.y, w.at.z, w.r); if (w.dir) way.value.copy(w.dir); else way.value.set(0, 0, 0); edge.value.x = Math.max(1e-4, w.soft ?? 0.015); }
}
