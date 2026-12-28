/** The cut end of a great vessel, for astra-motion's stumps of the aorta and the pulmonary trunk (body/outflow.ts).
 *  `wall`: the cut rim, uv.y from 0 at the lining to 1 at the outside: a glistening lining, the thick pale yellow elastic middle layer with its sheets, a loose reddish coat.
 *  `intima`: the inside of the tube, uv.y = metres from the cut: smooth and ivory at the mouth, dark with blood further in. One program for both. */
import * as THREE from 'three/webgpu';
import { attribute, float, mix, sin, smoothstep, uniform, uv, varying, vec3 } from '../tsl';
import { BodyMaterial } from '../shared';
import { W, bump, flatten, n3, pick } from './lib';

const select = pick;

const made: Partial<Record<'wall' | 'intima', THREE.Material>> = {};
export function vesselCutMaterial(kind: 'wall' | 'intima') {
  const have = made[kind]; if (have) return have;
  const inner = uniform(kind === 'intima' ? 1 : 0) as any, m = new BodyMaterial({ side: THREE.DoubleSide }, { structures: false }), p = varying(attribute('restPosition', 'vec3') as any, 'vStumpP') as any, t = varying(uv() as any, 'vStumpUv') as any;
  const wob = n3(p, 70).toVar(), slow = n3(p, 18).toVar(), fine = n3(p, 190).toVar(), o = t.y.add(wob.r.sub(0.5).mul(0.14)).toVar();
  // elastic sheets lie one round the other like the layers of an onion
  const sheets = sin(o.mul(46).add(slow.g.mul(7))).mul(0.5).add(0.5).mul(fine.b.mul(0.6).add(0.55)), media = mix(vec3(0.70, 0.50, 0.31), vec3(0.83, 0.66, 0.47), sheets.clamp(0, 1)).mul(slow.r.mul(0.16).add(0.92));
  let rim: any = mix(vec3(0.80, 0.63, 0.52), media, smoothstep(0.06, 0.15, o)); rim = mix(rim, mix(vec3(0.55, 0.27, 0.21), vec3(0.72, 0.47, 0.36), wob.b), smoothstep(0.80, 0.92, o)); rim = mix(rim, vec3(0.27, 0.022, 0.020), smoothstep(0.56, 0.80, slow.b.mul(0.65).add(fine.r.mul(0.35))).mul(0.55));
  const far = smoothstep(0.003, 0.024, t.y.add(slow.r.sub(0.5).mul(0.008))), streak = n3(p.mul(vec3(1, 0.28, 1)), 105).g; let lining: any = mix(vec3(0.76, 0.56, 0.43), vec3(0.67, 0.41, 0.31), streak); lining = mix(lining, vec3(0.31, 0.030, 0.026), smoothstep(0.50, 0.74, wob.a.mul(0.5).add(slow.g.mul(0.5))).mul(0.6)); lining = mix(lining, vec3(0.055, 0.0045, 0.005), far);
  const inside = inner.greaterThan(0.5), h = select(inside, streak.mul(0.00012), sheets.mul(0.00016).add(fine.a.mul(0.00010)));
  (m as any).colorNode = select(inside, lining, rim).clamp(0.003, 0.94); (m as any).roughnessNode = select(inside, float(0.34), float(0.46)).add(wob.g.sub(0.5).mul(0.10)); (m as any).metalnessNode = float(0); m.ior = 1.40; (m as any).normalNode = bump(h);
  (m as any).clearcoatNode = select(inside, float(0.55), float(0.30)).mul(W.wetness); (m as any).clearcoatRoughnessNode = float(0.22).add(fine.g.mul(0.10)); (m as any).clearcoatNormalNode = bump(h.mul(0.5)); (m as any).aoNode = select(inside, far.mul(-0.75).add(1), float(1)); m.scatterMm = 1.1; m.name = 'tissue vessel cut';
  return (made[kind] = flatten(m));
}
