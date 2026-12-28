/** Sawn or broken face of a flat bone (sternum, skull, rib): a dense ivory shell round red spongy marrow. For cap surfaces in rest space.
 *  Needs per vertex: position, normal, skinIndex, skinWeight and `rim` (float) = metres to the nearest outer edge of the bone within the cut face. */
import * as THREE from 'three/webgpu';
import { abs, attribute, cameraPosition, cross, dFdx, dFdy, dot, exp, float, min, normalView, normalize, positionViewDirection, positionWorld, mix, normalGeometry, positionGeometry, smoothstep, varying, vec3 } from '../tsl';
import { BodyMaterial } from '../shared';
import { operated } from './lamp';
import { LI, W, bump, flatten, n3, triLayer } from './lib';

const rn = varying(normalGeometry, 'vRestN') as any;
let made: THREE.Material | null = null;
export function cutBoneMaterial() {
  if (made) return made;
  const m = new BodyMaterial({ side: THREE.DoubleSide }), p = varying(positionGeometry, 'vRestP') as any, rim = varying(attribute('rim', 'float') as any, 'vRim') as any;
  const a = n3(p, 30), f = n3(p, 160), ph = triLayer(p, rn, float(LI.cancellous_red), float(0.8)), shellW = a.r.mul(0.0007).add(0.0011), shell = smoothstep(shellW.add(0.0003), shellW.sub(0.0003), rim);
  // the holes between the struts are full of marrow and blood, the struts stand out pale
  const strut = smoothstep(-0.05, 0.22, ph.w), core = mix(vec3(0.27, 0.032, 0.024), ph.rgb.mul(vec3(1.10, 0.74, 0.62)), strut.mul(0.66).add(0.18)), hard = vec3(0.86, 0.745, 0.585).mul(f.a.mul(0.22).add(0.86));
  const smear = smoothstep(0.50, 0.80, a.g.mul(0.3).add(n3(p.zxy, 14).r)).mul(0.10), bone = mix(core, hard, shell).mul(exp(vec3(1.5, 15, 17).mul(smear.negate())));
  (m as any).colorNode = bone.clamp(0.004, 0.94); (m as any).roughnessNode = mix(float(0.46), float(0.52), shell); (m as any).metalnessNode = float(0); m.ior = 1.45;
  const h = mix(ph.w.mul(0.0007), f.a.mul(0.00006), shell); const flatN = normalize(cross(dFdx(positionWorld), dFdy(positionWorld))), nv = dot(normalView, positionViewDirection).toVar(), towards = normalize((normalView as any).add((positionViewDirection as any).mul(nv.negate().add(0.20).max(0)))).toVar(), graze = smoothstep(0.10, 0.60, min(abs(dot(flatN, normalize((cameraPosition as any).sub(positionWorld)))), nv.max(0))).mul(0.95).add(0.05).toVar(); (m as any).specularIntensityNode = graze;      // edge-on, the struts hide their own bright spots
  (m as any).clearcoatNode = mix(float(0.55), float(0.25), shell).mul(W.wetness).mul(graze); (m as any).clearcoatRoughnessNode = float(0.22).add(a.r.mul(0.1)); (m as any).clearcoatNormalNode = bump(h.mul(0.5), towards); (m as any).normalNode = bump(h, towards);
  operated(m, p, { coat: 0.6, coatRough: 0.2 }); m.scatterMm = 1.1; m.name = 'tissue cut bone'; return (made = flatten(m));
}
