/** Skin lighting: two specular lobes, light through thin parts, area lights with contact shadows. */
import * as THREE from 'three/webgpu';
import { If, LTC_Evaluate, LTC_Uv, diffuseContribution, float, mat3, mix, normalView, positionView, positionViewDirection, property, roughness, select, specularColor, specularF90, vec3 } from '../tsl';

/** Written by the shadow filter: distance in metres between this point and what blocks the light, 0 when lit or without a shadow map. */
export const blockerDistance = property('float', 'lhBlocker');
/** thickness in mm behind the surface, set by the material; > 40 means opaque */
export const thicknessMm = property('float', 'lhThickness');
/** share of the sharp lobe (sebum film) */
export const oiliness = property('float', 'lhOil');

const Base = (THREE as any).PhysicalLightingModel;
export class SkinLighting extends Base {
  translucent: boolean;
  constructor(translucent = true) { super(false, false, false, false, false, false); this.translucent = translucent; }
  directRectArea({ lightColor, lightPosition, halfWidth, halfHeight, reflectedLight, ltc_1, ltc_2, lightNode }: any) {
    const p0 = lightPosition.add(halfWidth).sub(halfHeight), p1 = lightPosition.sub(halfWidth).sub(halfHeight), p2 = lightPosition.sub(halfWidth).add(halfHeight), p3 = lightPosition.add(halfWidth).add(halfHeight);
    const N = normalView, V = positionViewDirection, P = positionView.toVar(), I = mat3(1, 0, 0, 0, 1, 0, 0, 0, 1);
    blockerDistance.assign(0);
    const lit = vec3(lightColor).toVar();
    const lobe = (r: any) => {
      const uv = LTC_Uv({ N, V, roughness: r } as any), t1 = ltc_1.sample(uv).level(0).toVar(), t2 = ltc_2.sample(uv).level(0).toVar();
      const m = mat3(vec3(t1.x, 0, t1.y), vec3(0, 1, 0), vec3(t1.z, 0, t1.w)).toVar();
      const f = specularColor.mul(t2.x).add(float(specularF90).mul(0.6).sub(specularColor).max(0).mul(t2.y));       // scaly, downy skin never mirrors like glass at a shallow angle
      return f.mul(LTC_Evaluate({ N, V, P, mInv: m, p0, p1, p2, p3 } as any));
    };
    const r1 = roughness.mul(1.18).clamp(0.05, 1), r2 = roughness.mul(0.62).clamp(0.05, 1);
    reflectedLight.directSpecular.addAssign(lit.mul(mix(lobe(r1), lobe(r2), oiliness)));
    reflectedLight.directDiffuse.addAssign(lit.mul(diffuseContribution).mul(LTC_Evaluate({ N, V, P, mInv: I, p0, p1, p2, p3 } as any)));
    if (this.translucent) {
      const t = thicknessMm, near = select(blockerDistance.lessThan(0.016), float(1), float(0));
      const T = vec3(0.30, 1.15, 1.65).mul(t).negate().exp().mul(0.32);
      If(t.lessThan(30), () => { reflectedLight.directDiffuse.addAssign(vec3(lightNode.baseColorNode ?? lightColor).mul(T).mul(near).mul(vec3(1.0, 0.62, 0.5)).mul(LTC_Evaluate({ N: N.negate(), V, P, mInv: I, p0, p1, p2, p3 } as any))); });
    }
  }
}
