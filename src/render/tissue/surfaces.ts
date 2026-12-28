/** Outer faces of organs, muscles, bones and tubes. One recipe per tissue: everything is computed in rest space, so textures stay glued to the body in any pose. */
import * as THREE from 'three/webgpu';
import { abs, atan, attribute, positionWorld, exp, int, vec2, dot, float, fract, mix, normalGeometry, normalView, positionViewDirection, smoothstep, sin, vec3, max, varying, normalize, bool } from '../tsl';
import { frontFacing, min, normalLocal, normalViewGeometry, positionLocal } from 'three/tsl';
import type { TissueId } from '../../core/contracts';
import { BodyMaterial, G, pixelNoise } from '../shared';
import { LI, T, TILE, W, pick as select, blooded, bump, capillaries, flatten, lum, n3, rest, rugae, streak, tableAt, triLayer, vesselCover, vessels, visible, smooth3, STOMACH } from './lib';
import { overlayColor } from './overlay';
import { operated } from './lamp';

export interface Surf { color: any; rough: any; height?: any; scatter: number; coat?: any; coatRough?: any; coatNormal?: any; inner?: any; opacity?: any; sheen?: any }
const c = (r: number, g: number, b: number) => vec3(r, g, b);
/** set before the first material is made: short recipes for the WebGL2 fallback */
export const LITE = { on: false };
const rn = varying(normalGeometry, 'vRestN') as any;

type Ctx = { p: any; n: any; id: any; st: any; axis: any; radius: any; blood: any; hash: any; t: any; mid: any };
const at = (p: any, size: number) => n3(p, 1 / size);

/** Fibrous tissue: fine fibres inside coarser bundles, both following the direction field. */
function fibres(k: Ctx, fine: number, coarse: number) {
  const f1 = streak(k.p, k.t, float(coarse), true).mul(visible(k.p, coarse)), f2 = streak(k.p.add(0.013), k.t, float(fine)).mul(visible(k.p, fine));
  return { f1, f2 };
}

const R: Partial<Record<TissueId, (k: Ctx) => Surf>> = {
  muscle: (k) => bundle(k, -1), tendon: (k) => bundle(k, 1),
  ligament: (k) => {
    const { f1, f2 } = fibres(k, 0.0003, 0.0016), m = at(k.p, 0.04);
    let col: any = c(0.74, 0.65, 0.52).mul(f1.mul(0.7).add(f2.mul(0.4)).add(1));
    col = mix(col, c(0.55, 0.30, 0.22), smoothstep(0.5, 0.8, m.r).mul(0.3));
    return { color: col, rough: float(0.42), height: f1.mul(0.00028).add(f2.mul(0.00005)), scatter: 1.1, coat: float(0.45), coatRough: float(0.28) };
  },
  bone_cortical: (k) => {
    const big = at(k.p, 0.11), mid = at(k.p, 0.022), fine = at(k.p, 0.0045), s = streak(k.p, k.axis, float(0.0007)).mul(visible(k.p, 0.0007));
    const pits = smoothstep(0.74, 0.90, at(k.p, 0.016).a).mul(smoothstep(0.50, 0.72, mid.r)).mul(visible(k.p, 0.0009));      // pin holes for vessels, in patches
    let col: any = c(0.76, 0.655, 0.50).mul(big.r.mul(0.34).add(0.84)).mul(fine.r.mul(0.16).add(0.92)).mul(s.mul(0.16).add(1));
    col = mix(col, c(0.60, 0.33, 0.22), smoothstep(0.50, 0.82, big.r.mul(0.5).add(mid.r.mul(0.5))).mul(0.38));                       // periosteal vessels leave it pinkish-brown in patches
    col = col.mul(pits.mul(0.55).oneMinus());
    return { color: col, rough: float(0.50).add(fine.r.sub(0.5).mul(0.3)), height: mid.r.mul(0.0006).add(fine.r.mul(0.00022)).sub(pits.mul(0.0004)).add(s.mul(0.00006)), scatter: 1.0, coat: float(0.22), coatRough: float(0.34) };
  },
  bone_cancellous: (k) => { const l = triLayer(k.p, k.n, float(LI.cancellous_red), float(1)); return { color: blooded(l.rgb, k.st.perfusion, 0.6), rough: float(0.5), height: l.w.mul(0.0011), scatter: 0.9, coat: float(0.6), coatRough: float(0.25) }; },
  marrow: (k) => { const l = triLayer(k.p, k.n, float(LI.marrow), float(1)); return { color: l.rgb, rough: float(0.4), height: l.w.mul(0.0008), scatter: 2, coat: float(0.7), coatRough: float(0.2) }; },
  tooth: (k) => {
    const m = at(k.p, 0.03), s = streak(k.p, vec3(0, 1, 0), float(0.0006)), lo = tableAt(k.id, 0).y, hi = tableAt(k.id, 1).y, front = smoothstep(0.056, 0.076, k.mid.z).toVar();
    // from the biting edge: greyish and glassy over the last millimetre and a half in front, ivory in the middle, warmer towards the neck; below a wavy line the root under its dull yellow cement
    const side = mix(abs(k.n.z), abs(k.n.x), front), e = select(hi.greaterThan(1.545), k.p.y.sub(lo), hi.sub(k.p.y)).add(side.mul(side).mul(0.0014)).toVar(), crown = hi.sub(lo).mul(mix(float(0.33), float(0.42), front)).toVar(), neck = smoothstep(crown.mul(0.45), crown, e), tip = smoothstep(0.0024, 0.0003, e).mul(front), root = smoothstep(crown.sub(0.0008), crown.add(0.0012), e.add(m.r.sub(0.5).mul(0.0016))).toVar();
    let col: any = mix(c(0.710, 0.645, 0.515), c(0.665, 0.570, 0.415), k.hash.mul(0.5).add(0.1).add(front.oneMinus().mul(0.25))); col = mix(col, c(0.635, 0.500, 0.320), neck.mul(0.60)); col = mix(col, c(0.500, 0.495, 0.450), tip.mul(0.45));
    col = mix(col.mul(s.mul(0.05).add(1)), c(0.560, 0.425, 0.255).mul(s.mul(0.12).add(1)), root).mul(m.r.mul(0.12).add(0.94));
    return { color: col, rough: mix(float(0.24), float(0.52), root), height: s.mul(0.00002).add(root.mul(-0.0001)), scatter: 0.7, coat: mix(float(0.62), float(0.30), root), coatRough: mix(float(0.17).add(m.r.mul(0.08)), float(0.34), root) };
  },
  cartilage: (k) => { const m = at(k.p, 0.045), f = at(k.p, 0.008), slow = smooth3(k.p, 1 / 0.11).sub(0.5), v = capillaries(k.p, k.n, float(0.026), float(0.45)); return { color: mix(mix(c(0.590, 0.655, 0.655), c(0.71, 0.635, 0.53), smoothstep(-0.16, 0.24, slow.add(m.r.sub(0.5).mul(0.30))).mul(0.62)), c(0.52, 0.20, 0.17), v.mul(0.16)).mul(f.r.mul(0.07).add(0.965)).mul(slow.mul(0.16).add(1)), rough: float(0.27), height: f.r.mul(0.00005).add(m.r.mul(0.00016)), scatter: 2.6, coat: float(0.88), coatRough: float(0.11).add(m.b.mul(0.09)) }; },
  fat: (k) => fat(k, LI.fat, 0.013),
  fascia: (k) => {
    const { f1, f2 } = fibres(k, 0.0004, 0.0018), t2 = normalize(k.t.cross(k.n)), g1 = streak(k.p.add(0.21), t2, float(0.0016)).mul(visible(k.p, 0.0016)), m = at(k.p, 0.07);
    const w = f1.add(g1), graze = dot(normalView, positionViewDirection).abs().oneMinus();
    const soft = smooth3(k.p, 1 / 0.075).sub(0.5).toVar(), col0 = mix(c(0.75, 0.665, 0.595), c(0.80, 0.745, 0.675), w.mul(0.45).add(0.5).clamp(0, 1)).mul(soft.mul(0.22).add(1)).mul(f2.mul(0.12).add(1));
    // The WebGL2 fallback: the Windows shader compiler sat 36 s over the full recipe (217 000 characters) and the page stood still. Same tones, without vessels and lobules.
    if (LITE.on) {
      const isO = k.blood.greaterThan(2.5).and(k.blood.lessThan(3.5)), isP = k.blood.greaterThan(13.5), thin = k.blood.greaterThan(3.5), lumps = smoothstep(0.40, 0.58, m.r.mul(0.6).add(at(k.p.yzx, 0.023).r.mul(0.4))), edge = graze.mul(graze), veil = m.b.sub(0.5);
      return { color: select(isP, mix(c(0.60, 0.40, 0.33), c(0.74, 0.60, 0.51), lumps), select(isO, mix(c(0.64, 0.42, 0.31), c(0.80, 0.52, 0.24), lumps), mix(c(0.75, 0.665, 0.595), c(0.80, 0.745, 0.675), m.g))), rough: float(0.38), height: lumps.mul(select(isO, float(0.0008), float(0.00005))), scatter: 1.8, coat: float(0.5), coatRough: float(0.24), opacity: select(thin, select(isP, mix(float(0.05).add(edge.mul(0.3)), float(1), W.sac), float(0.05).add(edge.mul(0.2))), select(isO, lumps.mul(0.62).add(0.44), float(0.44).add(veil.mul(0.30)).add(edge.mul(0.42)))) };
    }
    // greater omentum and mesentery: a lace of fat lobules along the vessels, clear film between
    const fo = fat(k, LI.fat_visceral, 0.008), isO = k.blood.greaterThan(2.5).and(k.blood.lessThan(3.5)), warp = k.p.add(at(k.p, 0.21).xyz.sub(0.5).mul(0.030)), ov = capillaries(warp, k.n, float(0.047), float(1.6)), ov2 = capillaries(warp.yzx.mul(1.37).add(0.3), k.n, float(0.031), float(1.0)), lace = at(warp.mul(vec3(1, 0.8, 1)), 0.147).r.mul(0.42).add(at(warp.zxy.mul(1.17), 0.061).r.mul(0.30)).add(at(k.p.yzx, 0.023).r.mul(0.20)).add(ov.mul(0.34)).add(ov2.mul(0.14)).toVar(), lumps = smoothstep(0.40, 0.58, lace);      // three scales that never fall into step: no pattern repeats
    // the pericardium: a tough grey-pink bag with streaks of yellow fat and fine vessels
    const isP = k.blood.greaterThan(13.5), pv = capillaries(k.p, k.n, float(0.030), float(1.1)), pf = smoothstep(0.50, 0.70, at(k.p, 0.075).r.mul(0.65).add(at(k.p.yzx, 0.022).r.mul(0.35))), sac = mix(mix(c(0.60, 0.40, 0.33), c(0.74, 0.60, 0.51), smoothstep(-0.2, 0.3, w)), c(0.30, 0.05, 0.05), pv.mul(0.55));
    const col = select(isP, mix(sac, fo.color, pf.mul(0.80)), select(isO, mix(mix(c(0.60, 0.36, 0.26), c(0.70, 0.50, 0.38), smoothstep(-0.2, 0.3, w)), mix(fo.color, c(0.40, 0.055, 0.045), smoothstep(0.55, 0.95, ov).mul(0.55)), lumps), col0));
    return { color: col, rough: float(0.38), height: select(isO, fo.height.mul(lumps).add(lumps.mul(0.0006)), w.mul(select(isP, float(0.00014), float(0.00007))).add(pf.mul(select(isP, float(0.0006), float(0))))), scatter: 1.8, coat: select(k.blood.greaterThan(3.5).and(isP.not()), float(0.22), float(0.7)), coatRough: select(k.blood.greaterThan(3.5).and(isP.not()), float(0.34), float(0.2)), opacity: select(k.blood.greaterThan(3.5), select(isP, mix(float(0.05).add(graze.pow(3).mul(0.4)), float(1), W.sac), float(0.05).add(graze.pow(3).mul(0.25))), select(k.blood.greaterThan(2.5), lumps.mul(0.62).add(graze.pow(2).mul(0.3)).add(0.44), float(0.44).add(w.clamp(-1, 1).mul(0.045)).add(soft.mul(0.42)).add(graze.pow(2).mul(0.42)))) };
  },
  meninges: (k) => {
    const { f1 } = fibres(k, 0.0004, 0.0016), v = capillaries(k.p, k.n, float(0.03), float(1.4)), m = at(k.p, 0.06);
    return { color: mix(c(0.74, 0.62, 0.54).mul(f1.mul(0.4).add(1)).mul(m.r.mul(0.3).add(0.85)), c(0.30, 0.03, 0.035), v.mul(0.8)), rough: float(0.35), height: f1.mul(0.0001).add(v.mul(0.0003)), scatter: 1.5, coat: float(0.9), coatRough: float(0.13), opacity: float(0.9) };
  },
  artery: (k) => tube(k, true), capillary: (k) => { const t = tube(k, true, false), pool = k.blood.greaterThan(0.5).and(k.blood.lessThan(2.5)), m = at(k.p, 0.03), blood = select(k.blood.greaterThan(1.5), c(0.062, 0.0060, 0.0085), c(0.200, 0.0095, 0.0085)).mul(m.r.mul(0.35).add(0.82)); return { ...t, color: select(pool, blood, t.color), rough: select(pool, float(0.22), t.rough), height: select(pool, m.r.mul(0.0004), t.height) }; }, vein: (k) => tube(k, false),
  lymph: (k) => { const m = at(k.p, 0.02), v = capillaries(k.p, k.n, float(0.008), float(1)); return { color: mix(c(0.66, 0.47, 0.33).mul(m.r.mul(0.4).add(0.8)), c(0.36, 0.05, 0.04), v.mul(0.5)), rough: float(0.4), height: m.r.mul(0.0003), scatter: 1.6, coat: float(0.8), coatRough: float(0.16) }; },
  nerve: (k) => {
    const { f1, f2 } = fibres(k, 0.00022, 0.0007), m = at(k.p, 0.03), v = smoothstep(0.24, 0.50, streak(k.p.add(0.4), k.t, float(0.00034), true)).mul(visible(k.p, 0.00034));
    let col: any = c(0.82, 0.70, 0.48).mul(f1.mul(0.4).add(f2.mul(0.25)).add(1)).mul(m.r.mul(0.25).add(0.87));
    col = mix(col, c(0.50, 0.14, 0.11), v.mul(0.38));
    return { color: col, rough: float(0.36), height: f1.mul(0.00012), scatter: 1.6, coat: float(0.7), coatRough: float(0.18) };
  },
  brain_grey: (k) => {
    const m = at(k.p, 0.06), f = at(k.p, 0.006), big = at(k.p, 0.15);
    let col: any = c(0.66, 0.43, 0.36).mul(m.r.mul(0.28).add(0.86)).mul(f.r.mul(0.1).add(0.95)); col = mix(col, c(0.56, 0.24, 0.20), smoothstep(0.42, 0.75, big.r).mul(0.35));      // blush of the capillary bed
    const dip = (varying(attribute('epi', 'float') as any, 'vEpi') as any).clamp(0, 1).toVar(); col = mix(blooded(col, k.st.perfusion, 0.5), c(0.235, 0.062, 0.058), dip.mul(0.80));      // blood and shadow lie in the sulci
    const t = trees(k, col, 0.115, dip.mul(0.35).add(0.40)), t2 = trees({ ...k, p: k.p.add(1.7) }, t.col, 0.046, 0.16, 0.4);
    return { color: t2.col, rough: float(0.46), height: t.h.mul(0.0002).add(t2.h.mul(0.00005)), scatter: 1.8, coat: float(0.46).mul(dip.mul(-0.75).add(1)), coatRough: float(0.27).add(m.r.mul(0.12)) };
  },
  brain_white: (k) => { const { f1, f2 } = fibres(k, 0.0004, 0.0018), m = at(k.p, 0.05); return { color: c(0.84, 0.745, 0.625).mul(f1.mul(0.35).add(f2.mul(0.2)).add(1)).mul(m.r.mul(0.16).add(0.92)), rough: float(0.42), height: f1.mul(0.0002), scatter: 2.4, coat: float(0.8), coatRough: float(0.15) }; },
  csf: () => ({ color: c(0.78, 0.82, 0.80), rough: float(0.06), scatter: 3, coat: float(1), coatRough: float(0.03), opacity: float(0.10).add(dot(normalView, positionViewDirection).abs().oneMinus().pow(3).mul(0.5)) }),
  // clear media: seen straight on they add no light of their own, or the pupil turns grey
  vitreous: () => ({ color: mix(c(0.012, 0.012, 0.012), c(0.80, 0.84, 0.82), dot(normalView, positionViewDirection).abs().oneMinus().pow(3)), rough: float(0.05), scatter: 3, coat: float(1), coatRough: float(0.03), opacity: float(0.12) }),
  cornea: () => ({ color: mix(c(0.012, 0.012, 0.012), c(0.85, 0.88, 0.88), dot(normalView, positionViewDirection).abs().oneMinus().pow(3)), rough: float(0.03), scatter: 0, coat: float(1), coatRough: float(0.02), opacity: float(0.10).add(dot(normalView, positionViewDirection).abs().oneMinus().pow(3).mul(0.6)) }),
  lens: () => ({ color: mix(c(0.012, 0.012, 0.010), c(0.86, 0.84, 0.74), dot(normalView, positionViewDirection).abs().oneMinus().pow(3)), rough: float(0.08), scatter: 4, coat: float(1), coatRough: float(0.03), opacity: float(0.10).add(dot(normalView, positionViewDirection).abs().oneMinus().pow(3).mul(0.4)) }),
  sclera: (k) => { const v = capillaries(k.p, k.n, float(0.006), float(0.8)), m = at(k.p, 0.02); return { inner: c(0.035, 0.018, 0.012), color: mix(c(0.64, 0.585, 0.525).mul(m.r.mul(0.14).add(0.93)), c(0.55, 0.09, 0.07), v.mul(0.45)), rough: float(0.28), scatter: 1.6, coat: float(1), coatRough: float(0.07) }; },
  // the same iris as in the living face (opus-skin's colours): fibres run out from the pupil, hazel round it, grey-green outside, a dark rim
  iris: (k) => {
    const d = k.p.xy.sub(k.mid.xy), rho = d.length().max(1e-5).toVar(), dir = d.div(rho), t = rho.sub(0.0019).div(0.0040).clamp(0, 1).toVar(), spin = at(k.p, 0.009).r.sub(0.5).mul(0.10);
    const f = n3(vec3(dir.mul(1.5).add(spin), rho.mul(36)), 1).toVar(), f2 = n3(vec3(dir.mul(4.2).add(spin), rho.mul(60).add(0.4)), 1).toVar(), fib = smoothstep(0.24, 0.76, f.r.mul(0.5).add(f2.r.mul(0.5))).toVar(), ring = smoothstep(0.10, 0.0, abs(t.sub(0.30).add(f.b.sub(0.5).mul(0.10))));
    const crypt = smoothstep(0.10, 0.02, f.g).mul(smoothstep(0.25, 0.45, t)).mul(smoothstep(0.85, 0.6, t));
    let col: any = mix(mix(c(0.032, 0.040, 0.035), c(0.172, 0.186, 0.140), fib), mix(c(0.060, 0.028, 0.010), c(0.330, 0.190, 0.080), fib), smoothstep(0.62, 0.22, t).mul(0.62)); col = col.add(c(0.11, 0.095, 0.065).mul(ring).mul(fib).mul(0.7)).mul(crypt.mul(0.45).oneMinus()).mul(mix(float(1), float(0.13), smoothstep(0.70, 1.0, rho.div(0.0059)).pow(1.35))).mul(0.95); col = mix(vec3(col.dot(vec3(0.30, 0.59, 0.11))).mul(vec3(1.03, 1, 0.93)), col, 0.60);      // as in skin/eyes.ts since 07:14 (0.95 of its former brightness, 60 % of the saturation)
    return { color: col, rough: float(0.5), height: fib.mul(0.00007).add(ring.mul(0.00005)), scatter: 0.5 };
  },
  retina: (k) => { const v = capillaries(k.p, k.n, float(0.012), float(1.2)); const within = smoothstep(0.1, -0.1, dot(k.n, normalize(k.p.sub(k.mid).add(vec3(0, 1e-6, 0)))));      // the dark chamber behind the pupil
    const spot = select(k.blood.greaterThan(15.5), float(1), float(0)), dark = max(within, spot).mul(W.eye); return { color: mix(mix(c(0.55, 0.17, 0.07), c(0.62, 0.36, 0.12), spot.mul(0.6)), c(0.35, 0.02, 0.02), v).mul(dark.mul(-0.99).add(1)), rough: float(0.4).add(dark.mul(0.5)), scatter: 1.2, coat: dark.mul(-0.8).add(0.8), coatRough: float(0.1) }; },
  myocardium: (k) => {
    const { f1, f2 } = fibres(k, 0.0004, 0.0016), big = at(k.p.add(0.7), 0.11), mid = at(k.p, 0.03), v = capillaries(k.p, k.n, float(0.03), float(1.0));
    const atrium = smoothstep(0.05, 0.15, k.blood.fract()), venous = smoothstep(1.5, 1.6, k.blood);      // an atrium is a thin sac: the blood in it shows through, dusky on the right
    let col: any = mix(c(0.215, 0.045, 0.036), mix(c(0.200, 0.058, 0.050), c(0.128, 0.040, 0.050), venous), atrium).mul(f1.mul(0.9).add(f2.mul(0.5)).add(1)).mul(mid.r.mul(0.4).add(0.8));
    const f = triLayer(k.p, k.n, float(LI.fat_visceral), float(0.7)), outer = smoothstep(-0.1, 0.25, dot(k.n, normalize(k.p.sub(k.mid)))), near = varying(attribute('epi', 'float') as any, 'vEpi') as any, fatty = smoothstep(0.42, 0.70, near.add(mid.r.sub(0.5).mul(0.24)).add(big.r.sub(0.5).mul(0.14))).mul(outer);      // fat follows the coronary vessels in their grooves
    col = mix(blooded(col, k.st.perfusion), c(0.40, 0.065, 0.055), v.mul(0.5)); col = mix(col, c(0.40, 0.205, 0.175), outer.mul(big.b.mul(0.16).add(0.10)));      // the epicardium lies over it like a thin, slightly milky skin
    col = mix(col, c(0.68, 0.43, 0.20).mul(lum(f.rgb).div(0.42).clamp(0.6, 1.35)).mul(mid.g.mul(0.35).add(0.85)), fatty.mul(0.84));                          // epicardial fat
    return { color: col, rough: float(0.40), height: f1.mul(0.0002).add(fatty.mul(mid.g.mul(0.0007).add(0.0008))), scatter: 1.0, coat: float(0.75), coatRough: float(0.16).add(mid.r.mul(0.10)) };
  },
  valve: (k) => { const { f1 } = fibres(k, 0.0003, 0.0012); return { color: c(0.78, 0.66, 0.53).mul(f1.mul(0.4).add(1)), rough: float(0.33), height: f1.mul(0.0001), scatter: 2.4, coat: float(1), coatRough: float(0.1), opacity: float(0.9) }; },
  lung: (k) => {
    // salmon to grey-pink and spongy; soot collects in broken lines between the secondary lobules and in specks, more towards the top; blood gathers at the base
    const q = k.p.add(at(k.p, 0.05).xyz.sub(0.5).mul(0.009)), lob = at(q, 0.125), small = at(q.yzx, 0.034), alv = at(k.p, 0.0105), fine = at(k.p, 0.0042), big = at(k.p, 0.19), mid = at(k.p, 0.036), low = smoothstep(1.42, 1.16, k.p.y);
    const line = smoothstep(0.15, 0.0, lob.g).mul(smoothstep(0.46, 0.66, mid.r)), specks = smoothstep(0.62, 0.80, small.b).mul(smoothstep(0.30, 0.55, small.g)).mul(0.35), soot = line.mul(0.75).add(specks).mul(smoothstep(0.34, 0.66, big.r)).mul(low.mul(0.55).oneMinus());
    let col: any = mix(c(0.60, 0.315, 0.275), c(0.70, 0.45, 0.395), lob.b).mul(small.b.mul(0.16).add(0.90)).mul(mix(float(1), alv.g.mul(0.24).add(0.86), visible(k.p, 0.0011)));
    col = mix(col, c(0.47, 0.15, 0.125), smoothstep(0.40, 0.72, big.b.mul(0.35).add(mid.r.mul(0.35)).add(low.mul(0.34))).mul(0.55));
    col = mix(blooded(col, k.st.perfusion, 0.7), c(0.20, 0.165, 0.17), soot.clamp(0, 0.62));
    // where two lobes meet the surface dips into a dark line, with a thicker, paler pleura along its lips
    const fiss = varying(attribute('epi', 'float') as any, 'vEpi').add(mid.r.sub(0.5).mul(0.10)) as any, groove = smoothstep(0.62, 0.86, fiss).toVar(), brim = smoothstep(0.34, 0.60, fiss).mul(groove.oneMinus()); col = mix(col, c(0.76, 0.55, 0.48), brim.mul(0.22)).mul(groove.mul(-0.72).add(1));
    return { color: col, rough: float(0.50), height: lob.g.mul(0.0004).add(cushion(alv.g).mul(0.00011).mul(visible(k.p, 0.0011))).add(mid.r.mul(0.0006)).sub(groove.mul(0.0016)), scatter: 2.0, coat: float(0.7).mul(groove.mul(-0.7).add(1)), coatRough: float(0.22).add(fine.r.mul(0.16)) };
  },
  airway: (k) => { const ring = sin(dot(k.p, k.axis).mul(1350).add(at(k.p, 0.04).r.mul(3))).mul(0.5).add(0.5), wide = smoothstep(0.003, 0.0055, k.radius), v = capillaries(k.p, k.n, float(0.010), float(1)); const r2 = smoothstep(0.3, 0.7, ring).mul(wide);
    return { color: mix(mix(c(0.62, 0.34, 0.28), c(0.74, 0.66, 0.57), r2), c(0.48, 0.08, 0.07), v.mul(0.5)), rough: float(0.4), height: r2.mul(0.0011), scatter: 1.6, coat: float(0.8), coatRough: float(0.15) }; },
  liver: (k) => {
    const m = at(k.p, 0.09), f = at(k.p, 0.0070), g = at(k.p, 0.0035), slow = at(k.p.yzx, 0.034); const lob = smoothstep(0.0, 0.5, f.g).mul(0.6).add(f.b.mul(0.4));      // lobules of a millimetre and a half, only just to be seen
    const col = c(0.158, 0.034, 0.0245).mul(m.r.mul(0.5).add(0.75)).mul(mix(float(1), lob.mul(0.15).add(0.92), visible(k.p, 0.0014))).mul(slow.r.mul(0.22).add(0.89)).mul(g.r.mul(0.12).add(0.94));
    return { color: blooded(col, k.st.perfusion), rough: float(0.47).add(slow.g.mul(0.06)), height: f.g.mul(0.000016).add(smooth3(k.p, 1 / 0.09).mul(0.0009)).add(smooth3(k.p, 1 / 0.021).mul(0.00011)), scatter: 0.8, coat: smoothstep(0.30, 0.72, slow.r.mul(0.6).add(m.r.mul(0.4))).mul(0.26).add(0.16), coatRough: float(0.33).add(slow.r.mul(0.12)) };
  },
  gallbladder: (k) => { const m = at(k.p, 0.04), v = capillaries(k.p, k.n, float(0.016), float(1.2)); return { color: mix(mix(c(0.062, 0.088, 0.066), c(0.150, 0.168, 0.112), m.r), c(0.27, 0.075, 0.055), v.mul(0.32)), rough: float(0.36), height: m.r.mul(0.0004), scatter: 1.8, coat: float(0.7), coatRough: float(0.15).add(m.r.mul(0.06)) }; },
  spleen: (k) => { const m = at(k.p, 0.07), f = at(k.p, 0.006); return { color: blooded(c(0.150, 0.026, 0.040).mul(m.r.mul(0.7).add(0.65)).mul(f.r.mul(0.2).add(0.9)), k.st.perfusion), rough: float(0.38), height: m.r.mul(0.0009).add(f.r.mul(0.00007)), scatter: 0.7, coat: float(0.7), coatRough: float(0.18).add(m.r.mul(0.08)) }; },
  pancreas: (k) => { const q = k.p.add(at(k.p, 0.04).xyz.sub(0.5).mul(0.004)), l = at(q, 0.042), s = at(q.yzx, 0.016), v = capillaries(k.p, k.n, float(0.012), float(0.8)); let col: any = mix(c(0.66, 0.36, 0.21), c(0.78, 0.52, 0.30), l.b).mul(smoothstep(0, 0.35, l.g).mul(0.4).add(0.65)).mul(smoothstep(0, 0.4, s.g).mul(0.18).add(0.86)); col = mix(col, c(0.42, 0.06, 0.05), v.mul(0.4));
    return { color: col, rough: float(0.45), height: smoothstep(0, 0.5, l.g).mul(0.0016).add(smoothstep(0, 0.5, s.g).mul(0.0005)), scatter: 1.5, coat: float(0.85), coatRough: float(0.16) }; },
  kidney_cortex: (k) => { const m = at(k.p, 0.06), f = at(k.p, 0.006), v = capillaries(k.p, k.n, float(0.014), float(0.7)); let col: any = c(0.265, 0.058, 0.043).mul(m.r.mul(0.5).add(0.76)).mul(f.r.mul(0.2).add(0.9)); col = mix(blooded(col, k.st.perfusion), c(0.17, 0.02, 0.03), v.mul(0.5)); return { color: col, rough: float(0.36), height: m.r.mul(0.0006).add(f.r.mul(0.00006)), scatter: 0.9, coat: float(0.75), coatRough: float(0.17).add(m.r.mul(0.08)) }; },
  kidney_medulla: (k) => { const { f1, f2 } = fibres(k, 0.0003, 0.001), m = at(k.p, 0.03); return { color: blooded(c(0.30, 0.060, 0.055).mul(f1.mul(1.2).add(f2.mul(0.6)).add(1)).mul(m.r.mul(0.3).add(0.85)), k.st.perfusion), rough: float(0.4), height: f1.mul(0.00015), scatter: 0.9, coat: float(0.9), coatRough: float(0.12) }; },
  stomach: (k) => bowelish(k, c(0.62, 0.33, 0.275), 0.045, 0.9), small_bowel: (k) => bowelish(k, c(0.66, 0.345, 0.275), 0.020, 0.75), large_bowel: (k) => bowelish(k, c(0.62, 0.40, 0.32), 0.030, 0.8, 0.11), bladder: (k) => bowelish(k, c(0.64, 0.42, 0.36), 0.032, 0.8),
  oesophagus: (k) => { const { f1, f2 } = fibres(k, 0.0003, 0.0011), v = capillaries(k.p, k.n, float(0.012), float(1)); return { color: mix(blooded(c(0.46, 0.16, 0.125).mul(f1.mul(0.9).add(f2.mul(0.4)).add(1)), k.st.perfusion), c(0.33, 0.04, 0.04), v.mul(0.5)), rough: float(0.4), height: f1.mul(0.0002), scatter: 1.2, coat: float(0.85), coatRough: float(0.15) }; },
  mucosa: (k) => { const m = at(k.p, 0.03), f = at(k.p, 0.0035), v = capillaries(k.p, k.n, float(0.008), float(1));
    // the stomach's lining lies in soft folds that run lengthwise and wind into each other
    const isGastric = select(k.blood.greaterThan(9.5).and(k.blood.lessThan(10.5)), float(1), float(0)), fold = rugae(k.p, k.axis, k.mid).mul(isGastric).toVar(), dip = fold.oneMinus().mul(isGastric);
    // below the level stands what he ate: a cut looks down on it
    const under = isGastric.mul(G.sectionOn).mul(smoothstep(0.0006, -0.0006, k.p.y.sub(STOMACH.level))).toVar(), lump = at(k.p, 0.018), stew = mix(vec3(0.36, 0.215, 0.085), STOMACH.eaten.xyz, STOMACH.eaten.w).mul(lump.b.mul(0.45).add(0.72));
    return { color: mix(mix(blooded(c(0.62, 0.225, 0.19).mul(m.r.mul(0.35).add(0.83)).mul(f.r.mul(0.16).add(0.92)).mul(mix(vec3(1), vec3(0.62, 0.44, 0.42), dip.mul(0.75))), k.st.perfusion, 0.7), c(0.42, 0.04, 0.04), v.mul(0.45)), stew, under), rough: float(0.34), height: m.r.mul(0.0005).add(f.r.mul(0.0001)).add(fold.mul(0.0030)).mul(under.mul(0.9).oneMinus()), scatter: 1.4, coat: float(1).sub(isGastric.mul(0.45)), coatRough: float(0.07).add(f.r.mul(0.06)).add(isGastric.mul(0.12)), opacity: select(k.blood.greaterThan(14.5).and(k.blood.lessThan(15.5)), v.mul(0.55).add(0.05), float(1.01)) }; },
  gland: (k) => gland(k, c(0.66, 0.40, 0.29)), thyroid: (k) => gland(k, c(0.235, 0.062, 0.050), 0.0085, 0.000012, 0.45, 0.07), adrenal: (k) => gland(k, c(0.72, 0.43, 0.16), 0.016, 0.00022, 0.45), prostate: (k) => gland(k, c(0.56, 0.34, 0.28), 0.040, 0.00020, 0.6),
  gonad: (k) => { const v = capillaries(k.p, k.n, float(0.018), float(1.2)), m = at(k.p, 0.03); return { color: mix(c(0.76, 0.63, 0.54).mul(m.r.mul(0.24).add(0.88)), c(0.34, 0.05, 0.07), v.mul(0.7)), rough: float(0.32), height: v.mul(0.0003), scatter: 1.8, coat: float(1), coatRough: float(0.09) }; },
  skin: (k) => { const m = at(k.p, 0.08), f = at(k.p, 0.002); return { color: c(0.55, 0.32, 0.225).mul(m.r.mul(0.24).add(0.88)), rough: float(0.52), height: f.r.mul(0.00006), scatter: 1.8 }; },
  hair: () => ({ color: c(0.035, 0.022, 0.014), rough: float(0.45), scatter: 0 }), nail: () => ({ color: c(0.70, 0.45, 0.37), rough: float(0.25), scatter: 1.4, coat: float(0.6), coatRough: float(0.12) }),
};
/** Muscle and tendon are one organ: bundles that run unbroken from end to end and turn from red to white over a centimetre, finger by finger. `side` -1 muscle, +1 tendon. */
const FIB = 0.42, fib = varying((attribute('fibre', 'vec4') as any).mul(FIB), 'vFibre') as any;
function bundle(k: Ctx, side: number): Surf {
  const known = fib.xy.abs().add(fib.w.abs()).length().greaterThan(1e-6), a1 = normalize(k.axis.cross(select(abs(k.axis.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)))), a2 = k.axis.cross(a1);
  const isDome = k.blood.greaterThan(6.5).and(k.blood.lessThan(7.5)), midX = k.p.x.clamp(-0.034, 0.026), fromMid = vec2(k.p.x.sub(midX), k.p.z.sub(0.018)).toVar(), q0 = select(isDome.and(bool(side < 0)), vec2(midX.add(atan(fromMid.x, fromMid.y).mul(0.095)), fromMid.length().mul(0.035)), select(known, fib.xy, vec2(dot(k.p, a1), dot(k.p, a2)))), waver = at(k.p, 0.11), q = q0.add(k.hash.mul(0.317)).toVar(), kq = 1 / TILE;
  const D = (s: number, o: number, l = LI.muscle) => T.detail.sample(q.mul(kq * s).add(o)).depth(int(l)).b.sub(0.5), ph = T.albedo.sample(q.mul(kq * 0.9)).depth(int(LI.muscle)).rgb;
  const s1 = D(1.5, 0).toVar(), s2 = D(4.2, 0.31, LI.muscle_coarse).toVar(), s3 = D(11, 0.63).toVar(), s0 = D(0.5, 0.17, LI.muscle_coarse).toVar(), big = at(k.p, 0.19), mid = at(k.p.add(3.1), 0.05), act = k.st.activation, graze = dot(normalView, positionViewDirection).abs().oneMinus();
  const e = select(known, fib.z, float(side * 0.05)).add(s2.mul(0.016)).add(s1.mul(0.012)).add(waver.b.sub(0.5).mul(0.010)), dome = k.blood.greaterThan(6.5).and(k.blood.lessThan(7.5)), tend = select(dome, smoothstep(-0.015, 0.008, select(known, fib.z, float(side * 0.05)).add(n3(vec3(q.mul(215), k.hash), 1).r.sub(0.5).mul(0.011)).add(n3(vec3(q.mul(74), k.hash.add(0.3)), 1).r.sub(0.5).mul(0.005)).add(s2.mul(0.012)).add(s1.mul(0.012)).add(waver.b.sub(0.5).mul(0.010))).pow(1.25), smoothstep(-0.0095, 0.0025, e)).toVar(), near = smoothstep(-0.05, -0.004, e);
  // belly: beef red, grooves between the bundles, thin pale septa on some of them, a film of loose tissue in patches
  let red: any = mix(c(0.178, 0.031, 0.022), ph.mul(vec3(0.72, 0.56, 0.52)), 0.25).mul(s1.mul(0.9).add(s2.mul(0.9)).add(s3.mul(0.7)).add(s0.mul(0.5)).add(1).clamp(0.45, 1.6)).mul(big.r.mul(0.44).add(0.78));
  red = mix(red, c(0.56, 0.33, 0.26), smoothstep(0.12, 0.36, s2.add(s1.mul(0.4))).mul(0.17).add(near.mul(0.16)));
  const film = smoothstep(0.42, 0.90, mid.r.mul(0.25).add(big.r.mul(0.6)).add(s1.mul(0.45)).add(s0.mul(0.6)).add(s2.mul(0.3))).mul(0.20).add(graze.pow(3).mul(0.18));
  red = mix(blooded(red, k.st.perfusion), c(0.58, 0.41, 0.355), film.clamp(0, 0.5)).mul(mix(vec3(1), c(1.06, 0.88, 0.88), act));
  // tendon: pearly, close-packed, crimped, with fine vessels on its sheath
  const crimp = sin(select(known, fib.w, dot(k.p, k.axis)).mul(5200).add(s2.mul(9)).add(mid.r.mul(14))).mul(0.5).add(0.5);
  let white: any = c(0.79, 0.715, 0.60).mul(s2.mul(0.55).add(s3.mul(0.5)).add(s1.mul(0.35)).add(1)).mul(crimp.mul(0.07).mul(visible(k.p, 0.0006)).add(0.95));
  white = mix(white, c(0.62, 0.34, 0.26), smoothstep(0.50, 0.78, mid.r).mul(0.22).add(select(dome, float(0.16), float(0))));      // the central tendon is thin: the liver shows through
  // the tongue is muscle inside and mucosa outside: dull pink, thickly set with papillae half a millimetre wide, paler where their tips are horny, a few larger red ones between them
  const tongue = side < 0 ? select(k.blood.greaterThan(16.5).and(k.blood.lessThan(17.5)), float(1), float(0)) : float(0), pap = at(k.p, 0.0042), few = at(k.p.add(1.7), 0.017), tip = smoothstep(0.05, 0.5, pap.g);
  const pink = mix(blooded(c(0.50, 0.225, 0.195), k.st.perfusion, 0.7).mul(mid.r.mul(0.30).add(0.85)).mul(tip.mul(0.26).add(0.80)), c(0.60, 0.40, 0.355), tip.mul(smoothstep(0.35, 0.75, big.r)).mul(0.35)), dress = (a: any, b: any) => (side < 0 ? mix(a, b, tongue) : a);
  return { color: dress(mix(red, white, tend), mix(pink, c(0.52, 0.13, 0.12), smoothstep(0.62, 0.80, few.b).mul(smoothstep(0.25, 0.5, few.g)).mul(0.55))), rough: dress(mix(float(0.44).add(s3.mul(0.2)), float(0.34).add(s3.mul(0.12)), tend), float(0.50)), height: dress(mix(s1.mul(0.00075).add(s2.mul(0.00032)).add(s3.mul(0.00009)), s2.mul(0.00022).add(s3.mul(0.00008)), tend), tip.mul(0.00016)), scatter: 1.0, coat: dress(mix(float(0.9), float(0.6), tend), float(0.20)), coatRough: dress(mix(float(0.17).add(mid.r.mul(0.16)), float(0.22), tend), float(0.42).add(mid.r.mul(0.10))) };
}
const cushion = (g: any) => float(g).mul(2).clamp(0, 1).oneMinus().pow(2).oneMinus();
function fat(k: Ctx, layer: number, lobule: number): Surf {
  const q = k.p.add(at(k.p, 0.06).xyz.sub(0.5).mul(0.008)).add(at(k.p, 0.17).xyz.sub(0.5).mul(0.016)), uneven = at(k.p, 0.12), l = mix(at(q, lobule * 5), at(q.yzx, lobule * 9), smoothstep(0.42, 0.58, uneven.r)), s = at(q.zxy, lobule * 1.9), ph = triLayer(k.p, k.n, float(layer), float(0.8)), v = capillaries(k.p, k.n, float(0.022), float(0.8));
  const dome = smoothstep(0, 0.42, l.g), d2 = smoothstep(0, 0.45, s.g);
  let col: any = ph.rgb.mul(dome.mul(0.42).add(0.69)).mul(d2.mul(0.18).add(0.875)).mul(layer === LI.fat ? mix(vec3(1.13, 0.97, 1.05), vec3(1.10, 1.03, 1.30), l.b) : mix(vec3(1.10, 0.84, 0.56), vec3(1.08, 0.92, 0.74), l.b));
  col = mix(col, c(0.62, 0.36, 0.20), smoothstep(0.10, 0.0, l.g).mul(uneven.b.mul(0.42))); col = mix(col, c(0.44, 0.08, 0.055), v.mul(0.30));
  return { color: col, rough: float(0.40), height: cushion(l.g).mul(uneven.b.mul(0.0013).add(0.0003)).add(cushion(s.g).mul(0.0005)), scatter: 2.8, coat: float(0.6), coatRough: float(0.16).add(at(k.p, 0.01).r.mul(0.12)) };
}
function gland(k: Ctx, base: any, lobe = 0.026, relief = 0.00014, coat = 0.55, mark = 0.16): Surf {
  const l = at(k.p.add(k.hash).add(at(k.p, 0.03).xyz.sub(0.5).mul(0.003)), lobe), f = at(k.p, 0.005), v = capillaries(k.p, k.n, float(0.011), float(1));
  return { color: mix(blooded(base.mul(smoothstep(0, 0.4, l.g).mul(mark).add(0.96 - mark * 0.7)).mul(f.r.mul(0.2).add(0.9)).mul(l.b.mul(0.2).add(0.9)), k.st.perfusion, 0.6), c(0.36, 0.04, 0.045), v.mul(0.5)), rough: float(0.42), height: smoothstep(0, 0.5, l.g).mul(relief).add(smooth3(k.p, 1 / 0.022).mul(0.0007)), scatter: 1.5, coat: float(coat), coatRough: float(0.19).add(l.b.mul(0.06)) };
}
/** Lays arteries and veins over a surface. `size` = metres per repeat of the vessel sheet. */
function trees(k: Ctx, col: any, size: number, amount: any, soft = 0) {      // `soft`: how far they lie under a milky coat
  const v = vessels(k.p, k.n, float(size)).toVar(), e = vesselCover(v).mul(amount), pale = k.st.perfusion.clamp(0, 1);
  let out: any = mix(col, col.mul(vec3(0.86, 0.46, 0.44)), e.z.mul(0.55).mul(pale)); out = mix(out, mix(c(0.15, 0.045, 0.085), c(0.25, 0.035, 0.06), at(k.p, 0.05).b), e.y.mul(0.86)); out = mix(out, c(0.47, 0.055, 0.045), e.x.mul(pale.mul(0.62).add(0.2))); if (soft) out = mix(out, col, soft * 0.6);
  return { col: out, h: max(v.x, v.y).mul(amount) };
}
function bowelish(k: Ctx, base: any, net: number, vesselK: number, dull = 0): Surf {
  const m = at(k.p, 0.05), f = at(k.p, 0.0045), s = streak(k.p, k.axis, float(0.0009)).mul(visible(k.p, 0.0009)), rich = smoothstep(0.30, 0.70, at(k.p.yzx.add(k.hash), 0.19).r.mul(0.6).add(at(k.p.add(k.hash.mul(3)), 0.07).r.mul(0.4))).mul(0.72).add(0.16);
  const col: any = blooded(base.mul(m.r.mul(0.34).add(0.83)).mul(f.r.mul(0.1).add(0.95)).mul(s.mul(0.18).add(1)), k.st.perfusion, 0.8), own = k.p.add(vec3(k.hash.mul(1.7), k.hash.mul(2.9), k.hash.mul(0.8))), t = trees({ ...k, p: own }, col, net * 3.9, rich.mul(vesselK), 0.55);
  return { color: t.col, rough: float(0.36), height: t.h.mul(0.0002).add(smooth3(k.p, 1 / 0.05).mul(0.0011)).add(s.mul(0.00008)), scatter: 1.7, coat: float(0.72 - dull * 1.6), coatRough: float(0.16 + dull).add(m.b.mul(0.13)) };
}
function tube(k: Ctx, art: boolean, each = true): Surf {      // `each`: the chunk stores a radius per vertex, 0 where the vessel is thicker than 2 mm
  const own = attribute('_radius', 'float') as any, mean = each ? tableAt(int(float(attribute('_structureid', 'float') as any).add(0.5)), 2).w : null;      // decided at the vertices: between a 2 mm vertex and a 0 the value would run through every thinner size and draw a ring of another colour
  const R0 = (each ? varying(select(abs(own).greaterThan(0.00002), min(abs(own), mean!.mul(1.6)), max(mean!, float(0.0026))) as any, 'vTubeR') : k.radius).toVar() as any, round = abs(dot(normalize(normalViewGeometry as any), positionViewDirection)).pow(0.7).mul(0.40).add(0.62);
  const { f1 } = fibres(k, 0.0002, 0.0007), m = at(k.p, 0.03), big = smoothstep(0.0012, 0.006, R0), v = capillaries(k.p, k.n, float(0.007), float(0.9)).mul(big);
  const bright = art ? k.blood.lessThan(1.5) : k.blood.greaterThan(0.5).and(k.blood.lessThan(1.5));                       // the pulmonary circuit is reversed
  const red = mix(mix(c(0.40, 0.085, 0.062), c(0.56, 0.225, 0.165), smoothstep(0.0005, 0.0022, R0)), c(0.70, 0.475, 0.385), smoothstep(0.0018, 0.0085, R0).mul(m.b.mul(0.2).add(0.85))), blue = mix(mix(c(0.078, 0.036, 0.043), c(0.082, 0.056, 0.070), m.b), mix(c(0.150, 0.074, 0.086), c(0.185, 0.150, 0.178), smooth3(k.p, 1 / 0.10).sub(0.5).mul(0.9).add(0.38).clamp(0, 1)), big);      // thick pale arterial wall; thin vein, dark blood shining through: maroon to a muted blue-grey
  let col: any = select(bright, red, blue); if (art) col = mix(col, mix(c(0.33, 0.135, 0.150), c(0.60, 0.375, 0.335), smoothstep(0.0006, 0.0042, R0)), select(bright, float(0), float(0.86)));      // the pulmonary trunk: a pale wall over dark blood
  col = col.mul(f1.mul(0.35).add(1)).mul(m.r.mul(0.3).add(0.85)); col = mix(col, select(bright, c(0.42, 0.05, 0.045), c(0.15, 0.052, 0.052)), v.mul(select(bright, float(0.5), float(0.30)))); col = mix(col, c(0.80, 0.66, 0.48), smoothstep(0.55, 0.95, m.r).mul(art ? 0.18 : 0.07));    // shreds of adventitial fat
  return { color: blooded(col, k.st.perfusion, art ? 0.5 : 0.25).mul(round), rough: float(0.36), height: f1.mul(0.00005).add(m.r.mul(0.0003).mul(big)), scatter: art ? 1.3 : 1.0, coat: art ? float(0.9) : float(0.7), coatRough: art ? float(0.13) : float(0.22).add(m.g.mul(0.08)) };
}

/** organs in a tight capsule: the wet film on them lies almost flat */
const SMOOTH = new Set<TissueId>(['liver', 'spleen', 'kidney_cortex', 'gallbladder', 'bladder', 'stomach', 'small_bowel', 'large_bowel', 'gonad', 'thyroid', 'adrenal', 'prostate']);
const CLEAR = new Set<TissueId>(['cornea', 'lens', 'vitreous', 'sclera', 'iris', 'retina', 'tooth', 'skin', 'hair', 'nail', 'csf']);
/** What you see looking into an opened tube or sac */
const LINING: Partial<Record<TissueId, [number, number, number]>> = { airway: [0.60, 0.26, 0.21], artery: [0.62, 0.20, 0.14], vein: [0.30, 0.10, 0.11], stomach: [0.60, 0.25, 0.19], small_bowel: [0.62, 0.24, 0.18], large_bowel: [0.60, 0.29, 0.22], bladder: [0.62, 0.34, 0.28], oesophagus: [0.62, 0.34, 0.28], gallbladder: [0.30, 0.24, 0.06], myocardium: [0.36, 0.07, 0.055] };
/** Attach a recipe to a BodyMaterial. `cavity` is the wound mask (see wounds.ts). */
export function surfaceMaterial(tissue: TissueId, opts: { skinned?: boolean; doubleSided?: boolean; piece?: boolean }, cavity: any): BodyMaterial {
  const m = new BodyMaterial({ side: opts.doubleSided === false ? THREE.FrontSide : THREE.DoubleSide });
  const id = m.idNode, t2 = tableAt(id, 2).toVar(), t3 = tableAt(id, 3).toVar(), axis = normalize(t2.xyz.add(vec3(0, 1e-4, 0)));
  const raw = rest.t, fibre = normalize(raw.add(axis.mul(0.001)));
  const k: Ctx = { p: rest.p, n: normalize(rn), id, st: m.st, axis, radius: t2.w, blood: t3.w, hash: t3.z, t: fibre, mid: tableAt(id, 0).xyz.add(tableAt(id, 1).xyz).mul(0.5) };
  const s = (R[tissue] ?? ((q: Ctx) => gland(q, c(0.60, 0.36, 0.28))))(k);
  const lining = LINING[tissue]; const inner = s.inner ?? (lining ? blooded(c(...lining).mul(at(k.p, 0.02).r.mul(0.5).add(0.75)), m.st!.perfusion, 0.6) : null);
  // Inside faces seen through a cut or an opening: lumen lining, darker and wetter. Below a section plane the light fades with the depth, faster in a narrow tube.
  const down = dot(G.section.xyz, positionWorld).add(G.section.w).negate().max(0), gastric = tissue === 'mucosa' ? k.blood.greaterThan(9.5).and(k.blood.lessThan(10.5)) : null, hoop = tissue === 'cartilage' ? k.blood.greaterThan(11.5).and(k.blood.lessThan(12.5)).and(G.sectionOn.greaterThan(0.5)) : null,      // the rings of the windpipe, seen from inside through a cut: under the lining, and in the dark
    well = lining || gastric || hoop ? select(G.sectionOn.greaterThan(0.5).and(gastric ? float(1).greaterThan(0) : hoop ? hoop : (frontFacing as any).not()), exp(down.div(gastric ? select(gastric, float(0.13), k.radius.mul(1.3).clamp(0.004, 0.05)) : hoop ? float(0.010) : k.radius.mul(1.3).clamp(0.004, 0.05)).negate()).max(gastric ? select(gastric, float(0.45), float(0.03)) : 0.03), float(1)).toVar() : null;
  const lit = (inner ? select(frontFacing, vec3(s.color), vec3(inner)) : hoop ? select(hoop, c(0.60, 0.30, 0.25), vec3(s.color)) : opts.piece ? vec3(s.color).mul(exp(vec3(1.5, 15, 17).mul(smoothstep(0.46, 0.80, at(k.p, 0.062).r.mul(0.6).add(at(k.p.zxy, 0.017).r.mul(0.4))).mul(0.030).add(0.007).negate()))) : vec3(s.color)) /* bone laid bare a minute ago is moist and pink under a smear of blood, not bleached */, col = (well ? lit.mul(well.mul(0.85).add(0.15)) : lit).clamp(0.002, 0.94);
  (m as any).colorNode = overlayColor(col, { ...k, nerve: tissue === 'nerve' }).toVar();
  (m as any).roughnessNode = float(s.rough).clamp(0.05, 1);
  if (tissue === 'artery') (m as any).positionNode = positionLocal.add(normalLocal.mul(W.pulse));      // the pressure wave widens it by a tenth of a millimetre
  m.ior = 1.42; (m as any).metalnessNode = float(0);
  if (s.height) (m as any).normalNode = bump(s.height);
  // The wet film lies in waves of a few millimetres: it breaks a reflection into glints instead of mirroring the room.
  const film = CLEAR.has(tissue) ? null : smooth3(k.p, 1 / 0.026).mul(0.00030).mul(visible(k.p, 0.0036).mul(0.85).add(0.15)).add(at(k.p.zxy, 0.0085).r.mul(SMOOTH.has(tissue) ? 0.000018 : 0.00006).mul(visible(k.p, 0.0014))), rough = float(s.coatRough ?? 0.15).mul(0.8).add(CLEAR.has(tissue) ? 0 : visible(k.p, 0.0036).mul(-0.10).add(0.155));      // what is too fine to be drawn as waves makes the highlight softer
  if (s.coat) { (m as any).clearcoatNode = float(s.coat).mul(W.wetness); (m as any).clearcoatRoughnessNode = rough; if (s.height || film) (m as any).clearcoatNormalNode = bump((s.height ? float(s.height).mul(0.45) : float(0)).add(film ?? 0)); }
  if (!CLEAR.has(tissue)) operated(m, k.p, { coat: float(s.coat ?? 0.3).mul(W.wetness), coatRough: rough, firm: tissue === 'fat' || tissue === 'fascia' ? 0.3 : 0.75, ...(well ? { slit: well } : {}) });
  m.scatterMm = s.scatter ? float(s.scatter) : 0;
  let mask: any = typeof cavity === 'function' ? cavity(k.blood) : cavity; if (s.opacity) { const o = float(s.opacity).clamp(0, 1).greaterThan(pixelNoise(7)); mask = mask ? bool(mask).and(o) : o; }
  if (mask) m.setMask(mask);
  m.name = 'tissue ' + tissue;
  return flatten(m);
}
