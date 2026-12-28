/** Data overlays painted by the body itself: every value comes from the structure state texture or PhysioState. */
import * as THREE from 'three/webgpu';
import { clamp, exp, float, mix, smoothstep, uniformArray, vec3 } from '../tsl';
import { G } from '../shared';
import { W, lum, pick as select } from './lib';
/** Perceptually even black-violet-orange-yellow ramp (fit of "inferno") */
export const inferno = (t0: any) => { const t = float(t0).clamp(0, 1); const p = (a: number[]) => vec3(a[0], a[1], a[2]); const c = [[0.0002, 0.0016, -0.0194], [0.1065, 0.5639, 3.9327], [11.6024, -3.9728, -15.9423], [-41.7039, 17.4363, 44.3541], [77.1629, -33.4023, -81.8073], [-71.3194, 32.6260, 73.2095], [25.1311, -12.2426, -23.0703]];
  let r: any = p(c[6]); for (let i = 5; i >= 0; i--) r = r.mul(t).add(p(c[i])); return r.clamp(0, 1).pow(2.2); };
/** Blue-white-red */
export const diverge = (t0: any) => { const t = float(t0).clamp(0, 1); return mix(mix(vec3(0.02, 0.09, 0.42), vec3(0.55, 0.60, 0.62), smoothstep(0, 0.5, t)), vec3(0.50, 0.012, 0.02), smoothstep(0.5, 1, t)); };
/** Action potentials under way, from PhysioState.neuro.impulses: [rest position, strength] */
export const IMPULSES = Array.from({ length: 6 }, () => new THREE.Vector4(0, -9, 0, 0)), impulseN = uniformArray(IMPULSES as any) as any;
/** W.overlay: 0 none, 1 activation, 2 perfusion, 3 temperature, 4 stress, 5 oxygen */
export function overlayColor(col: any, k: { st: any; p: any; nerve?: boolean }) {
  const o = W.overlay, shade = lum(col).mul(0.5).add(0.18), grey = vec3(shade);
  let act: any = k.st.activation;
  if (k.nerve) { let spot: any = float(0); for (let i = 0; i < 6; i++) { const e = impulseN.element(i); spot = spot.add(exp(k.p.sub(e.xyz).length().div(0.016).pow(2).negate()).mul(e.w)); } act = act.mul(0.35).add(spot.mul(0.9)).clamp(0, 1); }       // the nerve glows faintly, the signal itself is a bright stretch that runs along it
  const act2 = mix(grey, inferno(act.mul(0.92).add(0.06)), smoothstep(0.02, 0.15, act).mul(0.85).add(0.12));
  const perf = mix(diverge(k.st.perfusion.mul(0.9)), grey, 0.2);
  const depth = k.p.xz.length(), temp = inferno(float(0.93).sub(smoothstep(0.03, 0.22, depth).mul(0.35)).sub(clamp(float(33.5).sub(G.skinTemp).mul(0.04), 0, 0.3)));
  const oxy = diverge(smoothstep(0.55, 1.0, G.spo2.mul(k.st.perfusion.mul(0.3).add(0.7))));
  return select(o.lessThan(0.5), vec3(col), select(o.lessThan(1.5), act2, select(o.lessThan(2.5), perf, select(o.lessThan(3.5), temp, select(o.lessThan(4.5), act2, oxy)))));
}
