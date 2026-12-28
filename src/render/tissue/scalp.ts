/** The scalp turned back as a flap: skin outside, a cut edge with dermis, a thin layer of fat lobules and the white galea, and the galea's glistening underside with its vessels.
 *  For astra-motion's `scalp-flap`: needs `restPosition` and `depth` (metres below the skin; the underside carries the full thickness). */
import * as THREE from 'three/webgpu';
import { attribute, cross, dFdx, dFdy, float, mix, normalize, smoothstep, varying, vec3 } from '../tsl';
import { BodyMaterial } from '../shared';
import { W, bump, capillaries, flatten, n3 } from './lib';
import { operated } from './lamp';

let made: THREE.Material | null = null;
export function scalpMaterial() {
  if (made) return made;
  const m = new BodyMaterial({ side: THREE.DoubleSide }, { structures: false }), p = varying(attribute('restPosition', 'vec3') as any, 'vWallP') as any, d = varying(attribute('depth', 'float') as any, 'vDeep').max(0) as any;
  const wob = n3(p, 60).toVar(), slow = n3(p, 15).toVar(), big = n3(p, 7).toVar(), fine = n3(p, 150).toVar(), dd = d.add(wob.r.sub(0.5).mul(0.0007)).toVar(), at = (t: number, w = 0.00018) => smoothstep(float(t).sub(w), float(t).add(w), dd);
  // skin (shaved: grey-pink with stubble), dermis with the cut hair roots, fat, galea
  const stub = smoothstep(0.70, 0.86, n3(p, 95).a).mul(0.6), skin = mix(vec3(0.60, 0.40, 0.32).mul(big.r.mul(0.2).add(0.9)), vec3(0.11, 0.085, 0.07), stub), roots = smoothstep(0.66, 0.84, wob.a.mul(0.6).add(fine.a.mul(0.4)));
  const derm = mix(vec3(0.80, 0.60, 0.51).mul(slow.r.mul(0.25).add(0.87)), vec3(0.34, 0.12, 0.09), roots.mul(0.45)), lob = n3(p.add(slow.xyz.sub(0.5).mul(0.002)), 62).toVar(), dome = smoothstep(0, 0.38, lob.g), fat = mix(vec3(0.82, 0.46, 0.16), vec3(0.91, 0.62, 0.29), lob.b).mul(dome.mul(0.34).add(0.70));
  const n = normalize(cross(dFdx(p), dFdy(p)).add(vec3(0, 0, 1e-12))), v = capillaries(p, n, 0.058, 0.9).toVar(), v2 = capillaries(p.add(0.7), n, 0.015, 0.7).toVar(), weave = n3(p.mul(vec3(1, 2.6, 1)), 34).r;
  // the underside: a pearly sheet with loose, moist areolar shreds, pink where vessels shine through
  let galea: any = mix(vec3(0.60, 0.33, 0.24), vec3(0.79, 0.61, 0.45), smoothstep(0.30, 0.68, weave.mul(0.6).add(big.r.mul(0.4)))); galea = mix(galea, vec3(0.56, 0.20, 0.16), smoothstep(0.50, 0.80, big.b.mul(0.6).add(slow.r.mul(0.4))).mul(0.62)); galea = mix(galea, vec3(0.45, 0.07, 0.055), v2.mul(0.22)); galea = mix(galea, mix(vec3(0.42, 0.035, 0.03), vec3(0.15, 0.05, 0.09), lob.b), v.mul(0.42));
  let col: any = mix(skin, derm, at(0.00012, 0.00006)); col = mix(col, fat, at(0.0019)); col = mix(col, galea, at(0.0043));
  const h = mix(mix(fine.a.mul(0.00008), dome.mul(0.0007), at(0.0019)), weave.mul(0.0006).add(v.mul(0.0004)).add(wob.r.mul(0.0002)), at(0.0043)), wet = at(0.0002, 0.0001), coat = wet.mul(0.6).mul(W.wetness), cr = float(0.20).add(wob.b.mul(0.12));
  (m as any).colorNode = col.clamp(0.003, 0.94); (m as any).roughnessNode = mix(float(0.55), float(0.42), wet); (m as any).metalnessNode = float(0); m.ior = 1.42; (m as any).normalNode = bump(h); (m as any).clearcoatNode = coat; (m as any).clearcoatRoughnessNode = cr; (m as any).clearcoatNormalNode = bump(h.mul(0.6).add(slow.r.mul(0.0003)));
  operated(m, p, { coat, coatRough: cr }); m.scatterMm = 1.6; m.name = 'tissue scalp flap'; return (made = flatten(m));
}
