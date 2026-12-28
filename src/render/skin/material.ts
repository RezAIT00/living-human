/**
 * Living skin. Colour is not painted: it is computed per pixel from melanin, blood and its oxygenation, so PhysioState can flush, blanch or
 * turn it blue. Relief comes in two scales: baked creases/veins/nails per UV tile (about 0.11 mm per texel) and a tileable pore and skin-line
 * relief (0.013 mm per texel) laid on in rest space, so it stays the same size on every part and follows the skin when it moves.
 */
import * as THREE from 'three/webgpu';
import { abs, atan, attribute, positionLocal, normalLocal, cross, dFdx, dFdy, dot, float, floor, fract, length, max, min, mix, normalGeometry, normalView, normalViewGeometry, positionGeometry, positionView, property, select, sign, smoothstep, sqrt, texture, uv, varying, vec2, vec3, vec4, faceDirection, mx_noise_float, hash, exp, cos, normalize, positionViewDirection, uniform, uniformArray } from '../tsl';
import { BodyMaterial, G, pixelNoise, screenAO } from '../shared';
import { SkinLighting, oiliness, thicknessMm } from './lighting';
import { waistFold } from './shorts';
import { skinHook } from './bones';
import { shaved } from './shaved';

export interface SkinMaps { a: THREE.Texture; b: THREE.Texture; micro: { face: THREE.Texture; body: THREE.Texture }; size: [number, number] }

/** signed square-root encoding used by the relief maps */
const dec = (t: any) => { const v = t.sub(0.50196).mul(1.9922); return v.mul(abs(v)); };

/** Bloodless dermis times the absorption of melanin and blood. m, b in optical density units, s = oxygen saturation 0..1 */
export const skinColour = (m: any, b: any, s: any) => {
  const hbO2 = vec3(0.09, 1.0, 0.88), hb = vec3(0.62, 0.92, 0.60);
  return vec3(0.735, 0.585, 0.468).mul(exp(vec3(0.40, 0.62, 1.05).mul(m).add(mix(hb, hbO2, s).mul(b)).negate()));
};

/** Perturbs the geometric normal by screen-space height differences (metres). Works on skinned geometry without tangents (Mikkelsen 2010). */
export const bump = (dhdx: any, dhdy: any) => {
  const sx = dFdx(positionView), sy = dFdy(positionView), n = normalViewGeometry.normalize().mul(faceDirection).toVar();
  const r1 = cross(sy, n), r2 = cross(n, sx), det = dot(sx, r1);
  return abs(det).mul(n).sub(sign(det).mul(r1.mul(dhdx).add(r2.mul(dhdy)))).normalize();
};

/** Blood supply of the limbs' skin against the rest of the body: left arm, hand, thigh, calf, then right. x = share that is missing, y = loss of oxygen saturation. */
export const LIMBS = ['arm', 'hand', 'thigh', 'calf'], limb = uniformArray(Array.from({ length: 8 }, () => new THREE.Vector2()), 'vec2');
const limbNode = () => {
  const p = positionGeometry as any, ax = abs(p.x), y = p.y, up = smoothstep(0.185, 0.215, ax).mul(smoothstep(1.44, 1.36, y)), hand = smoothstep(0.90, 0.865, y), leg = smoothstep(0.90, 0.78, y).mul(up.oneMinus()), calf = smoothstep(0.48, 0.42, y);
  const v = (k: number) => (select(p.x.greaterThan(0), limb.element(k), limb.element(k + 4)) as any); return varying(mix(v(0), v(1), hand).mul(up).add(mix(v(2), v(3), calf).mul(leg)), 'vLimb') as any;
};

/** The skin under the shorts is pressed in by 3.5 mm (`setCover`). With the band rolled down for an operation the part above the new line is bare and comes back out, here and not in the geometry, because an open cut has its own copy of it. Not beside the midline: the walls of the wound start at the pressed-in skin. Lines as in shorts.py. */
const bared = () => {
  const p = positionGeometry as any, a = atan(p.x, p.z.sub(0.005)).toVar(), top = float(1.008).add(float(1).sub(a.cos()).mul(0.007)), line = top.sub(float(1).sub(smoothstep(22, 122, abs(a).mul(180 / Math.PI))).mul(0.092));
  return smoothstep(0.007, 0.015, top.sub(p.y)).mul(smoothstep(line.sub(0.014), line.sub(0.003), p.y)).mul(select(abs(p.x).lessThan(0.172), float(1), float(0))).mul(max(smoothstep(0.035, 0.075, abs(p.x)), smoothstep(0.02, -0.01, p.z))).mul(waistFold).mul(0.0035);
};
/** 0..1: how far the belly wall is drawn apart. The hollow of the navel beside the cut is pulled flat with it; left as it was, its shaded wall looks like a hole burnt into the skin. Found by its place in the map, because the cut moves the skin. */
export const navelFlat = uniform(0);
const navel = (st: any, y: any, mm: number, k: number) => exp(length(st.sub(vec2(0.49566, 0.59594)).mul(vec2(1198, 1786))).div(mm).pow(k).negate()).mul(smoothstep(0.95, 0.98, y)).mul(smoothstep(1.13, 1.10, y)).mul(navelFlat);
export class SkinMaterial extends BodyMaterial {
  /** every place where a map is read: `swap` puts the full-size maps in without a new program */
  reads: any[]; ridge: any; swap(m: Map<THREE.Texture, THREE.Texture>) { for (const n of this.reads) { const t = m.get(n.value); if (t) n.value = t; } }
  constructor(maps: SkinMaps, opts: { face: boolean; deform?: { apply(): void; wrinkle: any } }) {
    super({ color: 0xffffff }, { structures: false }); const head = uniform(opts.face ? 1 : 0), size = uniform(new THREE.Vector2(...maps.size));          // both tiles have the same text, so they share one program: half the time to compile
    const reads: any[] = [], map = (t: THREE.Texture, q: any): any => { const n = texture(t, q); reads.push(n); return n; }; this.reads = reads;
    const st = uv(), A = map(maps.a, st).toVar(), B = map(maps.b, st).toVar();
    const reg0 = varying(attribute('reg0', 'vec4') as any, 'vReg0'), reg1 = varying(attribute('reg1', 'vec4') as any, 'vReg1'), aux3 = attribute('aux', 'vec3') as any, ridge = varying(aux3.x, 'vRidge'); this.ridge = ridge;
    /* how much of the sky is hidden, baked from the shape (pipeline/textures/skin/occ.py): nostrils, ear, corners of the eyes, between the fingers. Screen space and shadow maps are too coarse for these. */
    const two = varying(vec2(select(aux3.y.lessThan(-0.5), fract(aux3.z), fract(aux3.y)).div(0.45), shaved()), 'vShut').toVar(), shut0 = two.x.clamp(0, 1).toVar();
    /* the lips were baked closed: as the jaw drops, light reaches their wet inner side */
    const rm = varying(positionGeometry, 'vRest') as any, lin = (smoothstep(0.034, 0.024, abs(rm.x)).mul(smoothstep(1.500, 1.508, rm.y)).mul(smoothstep(1.552, 1.544, rm.y)).mul(smoothstep(0.058, 0.074, rm.z)).mul(smoothstep(0.10, 0.45, shut0)).mul(G.jaw)).toVar();
    /* further back the cheeks open too: deep red in the shade, never a black hole beside the teeth */
    const back = (smoothstep(0.044, 0.038, abs(rm.x)).mul(smoothstep(1.490, 1.498, rm.y)).mul(smoothstep(1.556, 1.548, rm.y)).mul(smoothstep(0.55, 0.90, shut0)).mul(G.jaw)).toVar();
    const shut = min(shut0.mul(lin.mul(smoothstep(0.066, 0.090, rm.z).mul(0.62).add(0.12)).oneMinus()), back.mul(smoothstep(0.030, 0.096, rm.z).mul(0.42).add(0.12)).oneMinus()).toVar();
    /* the ear: thin, so light from behind and from all sides evens it out; its folds are given back the shade that the shape hides from the sky */
    const ear = smoothstep(0.0695, 0.0745, abs(rm.x)).mul(smoothstep(1.535, 1.545, rm.y)).mul(smoothstep(1.632, 1.622, rm.y)).mul(smoothstep(-0.050, -0.040, rm.z)).mul(head).toVar(), open = shut.oneMinus().max(0).pow(ear.mul(0.28).add(1)).toVar();
    /* the lining of the lids: skin near the ball (middle as in expr.json, `lids`) that faces it. No light comes through it, and it is dark conjunctiva; beside the outer corner it glowed as an orange point */
    const eb = vec3(abs(rm.x).sub(0.0305), rm.y.sub(1.5907), rm.z.sub(0.0655)).toVar(), ebN = varying(normalGeometry, 'vRestN') as any, ebD = length(eb).toVar();
    const socket = smoothstep(0.0175, 0.0160, ebD).mul(smoothstep(0.10, -0.25, dot(vec3(ebN.x.mul(select(rm.x.greaterThan(0), float(1), float(-1))), ebN.y, ebN.z).normalize(), eb.div(ebD.max(1e-4)))));
    const wrinkle = opts.deform ? opts.deform.wrinkle.mul(6).clamp(-0.6, 1.5) : float(0);
    /* ---- micro relief, one projection per pixel chosen by the surface direction, averaged by TAA ---- */
    const p = rm.mul(1000).toVar(), px = dFdx(p).toVar(), py = dFdy(p).toVar(), n1 = abs(ebN).pow(6).toVar(), n0 = n1.div(n1.x.add(n1.y).add(n1.z)).toVar();
    const rnd = pixelNoise(5), ax = select(rnd.lessThan(n0.x), float(0), select(rnd.lessThan(n0.x.add(n0.y)), float(1), float(2))).toVar();
    const pick = (v: any) => select(ax.lessThan(0.5), v.zy, select(ax.lessThan(1.5), v.xz, v.xy)), S = 1 / 26;
    const q = pick(p).mul(S), qx = pick(px).mul(S), qy = pick(py).mul(S);
    const mf = map(maps.micro.face, q).grad(qx, qy), mb = map(maps.micro.body, q).grad(qx, qy), mi = mix(mb, mf, reg0.x).toVar();
    const foot = max(length(px), length(py)).toVar();                                                    // pixel size on the skin in mm
    const nv = abs(dot(normalize(normalViewGeometry), positionViewDirection)), gz = smoothstep(0.08, 0.55, nv).toVar();      // seen almost along the surface, single pores hide each other and only a soft sheen is left
    const amp = reg0.y.mul(1.6).mul(mix(mix(float(0.35), float(0.12), head), float(1), gz)).toVar();
    /* the same skin seen as a whole: soft dimples and pore clusters of 2 to 5 mm that still show at portrait distance, where single pores average away */
    const ms = dec(map(maps.micro.face, q.div(4.7).add(vec2(0.37, 0.61))).grad(qx.mul(0.6), qy.mul(0.6)).xy).mul(amp).mul(mix(float(0.32), float(0.5), reg0.x)).mul(mix(float(1), smoothstep(0.25, 0.85, nv), head)).toVar();          // seen from the side they would crowd into pale streaks down the temple
    const sl = dec(mi.xy).mul(amp).add(ms).toVar();                                                              // slope along the two axes of the chosen projection
    const dq = (d: any) => { const w = pick(d); return w.x.mul(sl.x).add(w.y.mul(sl.y)); };             // mm of height per pixel step
    let hx: any = dq(px), hy: any = dq(py);
    /* ---- friction ridges on palms, soles and finger pads ---- */
    const wob = mx_noise_float(p.mul(0.35)).mul(1.1), ph = ridge.add(wob).toVar(), pw = max(abs(dFdx(ph)), abs(dFdy(ph))), ra = reg1.y.mul(smoothstep(0.55, 0.18, pw)).mul(0.055).toVar();
    const c1 = cos(ph.mul(6.2831853)), rh = c1.add(c1.mul(c1).mul(0.35)).mul(ra).toVar(); hx = hx.add(dFdx(rh)); hy = hy.add(dFdy(rh));
    /* ---- goose bumps: one bump per follicle ---- */
    const gc0 = pick(p).div(2.3), gc = vec2(gc0.x.add(gc0.y.mul(0.5)), gc0.y.mul(0.9)).add(vec2(mx_noise_float(p.mul(0.21)), mx_noise_float(p.mul(0.23).add(9))).mul(0.8)), gi = floor(gc), gf = fract(gc).sub(0.5).add(vec2(hash(gi.x.mul(7.13).add(gi.y.mul(57.7)).add(1000)), hash(gi.x.mul(31.7).add(gi.y.mul(3.1)).add(2000))).sub(0.5).mul(0.62)), gh = exp(dot(gf, gf).mul(-26)).mul(0.22).mul(G.goose).mul(reg1.w).toVar(); hx = hx.add(dFdx(gh)); hy = hy.add(dFdy(gh));
    /* ---- sweat beads ---- */
    const sc = pick(p).div(2.1), si = floor(sc), rs = hash(si.x.mul(17.3).add(si.y.mul(131.7))), sf = fract(sc).sub(0.5).add(vec2(hash(si.x.mul(7).add(si.y.mul(91))), hash(si.x.mul(13).sub(si.y.mul(37)))).sub(0.5).mul(0.5)), sr = rs.mul(0.20).add(0.09), wet = smoothstep(0.25, 0.75, G.sweat.mul(reg1.z).mul(1.5)).toVar(), on = select(rs.lessThan(wet), float(1), float(0));
    const sd = length(sf).div(sr), bead = on.mul(sqrt(max(sd.mul(sd).oneMinus(), 0))).toVar(), sh = bead.mul(sr).mul(0.9); hx = hx.add(dFdx(sh)); hy = hy.add(dFdy(sh));
    /* ---- baked relief: mm per texel step ---- */
    const t = st.mul(size), g = dec(B.xy).mul(float(0.06 * 4096).div(size.y)), k = float(wrinkle.add(1)).mul(mix(float(0.55), float(1), gz));
    hx = hx.add(dFdx(t.x).mul(g.x).add(dFdx(t.y).mul(g.y)).mul(k)); hy = hy.add(dFdy(t.x).mul(g.x).add(dFdy(t.y).mul(g.y)).mul(k));
    this.normalNode = bump(hx.mul(0.001), hy.mul(0.001));
    /* ---- colour ---- */
    const cav = mi.z.sub(0.5).mul(amp).mul(smoothstep(1.3, 0.35, foot)).toVar(), big = B.w.mul(mix(float(1), float(0.45), two.y)).mul(mix(smoothstep(0.5, 1.1, foot).mul(0.22).add(1), float(1), head)).toVar(), vein = B.z;
    const flow = G.skinFlow.sub(0.5).mul(2), pulse = G.pulse.mul(0.035), flush = reg0.w;
    const nvl = navel(st, rm.y, 7.5, 2).toVar(), sun = G.tan.mul(reg1.y.mul(0.9).oneMinus()).toVar(), m = A.x.sub(nvl.mul(0.11)).max(0.02).mul(1.55).mul(sun.mul(0.85).add(1)).add(sun.max(0).mul(0.22)).add(smoothstep(0.80, 1.0, A.x).mul(0.5)).sub(cav.mul(0.10)), b0 = A.y.sub(nvl.mul(0.15)).max(0.02).mul(1.12), lb = limbNode(), s = mix(G.spo2, G.spo2.sub(0.10), reg1.x).sub(lb.y);
    const b = b0.mul(float(1).add(pulse).sub(G.pallor.mul(0.55)).sub(lb.x.mul(0.62))).add(flush.mul(max(flow, 0)).mul(0.42)).add(min(flow, 0).mul(b0).mul(0.45)).sub(cav.mul(0.10)).max(0.01);
    const sat = smoothstep(0.62, 0.97, s);                                                               // what the eye sees: capillary blood darkens quickly below about 90 %
    let c: any = skinColour(m, b, sat).mul(mix(vec3(1), vec3(0.70, 0.66, 0.70), sun.max(0)));                 // a deep tan is darker and more even in hue than the same skin with only more of its own pigment
    c = mix(c, vec3(0.150, 0.080, 0.052), smoothstep(0.80, 1.0, A.x).mul(0.85));                          // a mole: pigment in nests, browner than the same amount spread out
    c = c.mul(mix(vec3(1), vec3(0.71, 0.85, 0.92), vein.mul(0.9)));                                     // a vein scatters red away
    c = c.mul(mix(vec3(1), vec3(0.37, 0.37, 0.395), smoothstep(0.0, 0.5, big).mul(0.66))).mul(mix(vec3(1), vec3(0.20, 0.17, 0.16), smoothstep(0.4, 0.8, big)));                                       // hair roots under the surface
    c = c.mul(mix(float(0.80), float(1.05), A.z)).mul(cav.mul(mix(float(0.34), float(0.50), reg0.x)).add(1));
    c = c.mul(mix(vec3(1), vec3(1, 0.88, 0.82), smoothstep(0.15, 0.85, shut))).mul(smoothstep(0.0, 0.66, open).mul(0.90).add(smoothstep(0.02, 0.14, open).mul(0.08)).add(0.02));       // light that finds its way into a hollow has met skin several times and is redder
    c = mix(c, vec3(0.40, 0.125, 0.105).mul(open.mul(0.8).add(0.2)), max(lin, back).mul(0.8)); c = mix(c, vec3(0.15, 0.052, 0.045), socket);
    this.colorNode = vec4(c, 1); (this as any).aoNode = min(screenAO(), open.mul(1.08).min(1));
    /* ---- shine ---- */
    const lost = smoothstep(0.05, 0.45, foot).mul(amp.mul(amp)), r0 = A.w.sub(0.075).toVar();
    this.roughnessNode = mix(sqrt(sqrt(r0.pow(4).add(lost.mul(0.036)))), float(0.12), smoothstep(0.0, 0.25, bead)).add(gz.oneMinus().mul(0.09)).sub(wet.mul(0.10)).clamp(0.08, 0.95);
    (this as any).specularIntensityNode = mix(float(0.55), float(1.05), A.z).mul(cav.mul(1.3).add(1)).clamp(0.2, 1.3).mul(1.05).mul(mix(mix(float(0.30), float(0.08), head), float(1), smoothstep(0.12, mix(float(0.78), float(0.88), head), nv))).mul(smoothstep(0.05, 0.6, big).mul(0.9).oneMinus()).mul(smoothstep(0.05, 0.6, open));                    // no skin shine from under the hair
    this.ior = 1.4;
    this.aux = { oil: reg0.x.mul(0.30).add(0.17).add(wet.mul(0.4)), thick: mix(float(99), reg0.z.max(0.001).log().mul(-4.5).mul(ear.mul(0.28).add(1)).add(socket.mul(60)), head) };
    this.scatterMm = mix(mix(float(0.95), mix(float(0.78), float(0.52), smoothstep(0.066, 0.074, abs(rm.x))), head), float(0.7), reg1.y);          // cartilage under thin skin scatters less far than cheek fat: the folds of the ear stay sharp
    this.opt = opts;
  }
  aux: any; opt: any;
  setupPosition(b: any) { this.opt.deform?.apply(); (positionLocal as any).addAssign((normalGeometry as any).mul(bared())); (normalLocal as any).assign(mix(normalLocal as any, vec3(0.0094, -0.0734, 0.9973), navel(uv(), (positionGeometry as any).y, 18, 4)).normalize()); const h = skinHook(() => (attribute('aux', 'vec3') as any).z, undefined, undefined, true); h.before(); const p = super.setupPosition(b); h.after(b); return p; }
  setupLightingModel() { return new SkinLighting(true) as any; }
  setupDiffuseColor(b: any) { super.setupDiffuseColor(b); oiliness.assign(this.aux.oil); thicknessMm.assign(this.aux.thick); }
  static get type() { return 'SkinMaterial'; }
}
