/**
 * Wounds: what you see when the body is cut open.
 *  - every atlas surface inside the gaping wedge disappears (cavityMask, geometry agreed with astra-motion);
 *  - the walls show epidermis, dermis, fat lobules, fascia and whatever the label volume holds below, at true depth;
 *  - blood wells from vessels and raw surfaces at the rate physiology gives, runs with gravity as a thin viscous film, pools, spills over the lip,
 *    runs down the skin in rivulets, darkens and clots.
 */
import * as THREE from 'three/webgpu';
import { Fn, If, Loop, attribute, cross, dFdx, dFdy, dot, exp, float, floor, int, ivec2, max, min, mix, normalize, positionGeometry, select, sin, smoothstep, texture, uniform, uv, varying, vec2, vec3, vec4, abs, atan, bool, cameraPosition, normalView, positionViewDirection, positionWorld } from '../tsl';
import { cameraWorldMatrix, clearcoatNormalView, fwidth } from 'three/tsl';
import type { Ctx, Wound } from '../../core/contracts';
import { BodyMaterial, G } from '../shared';
import { LI, T, TI, TILE, W, bump, flatten, n3, pick, tableAt, smooth2, smooth3 } from './lib';
import { capTexture } from './capspec';
import { labelsReady, loadLabels, sampleStructure } from './labels';
import { OP, operated } from './lamp';
import { type Bed, bedMaterial, buildBed, seenKey } from './bed';
import { finer, layBands } from './bands';

const MAX = 6, CW = 160, HD = 144, BW = 256, BH = 96, FW = BW * 2, FH = BH * 2, NX = 128, NY = 48;
const u = (v: any) => uniform(v) as any, V3 = THREE.Vector3;
const ftex = (w: number, h: number) => { const t = new THREE.DataTexture(new Float32Array(w * h * 4), w, h, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t; };
/** row per wound: 48 path points as [p, halfGape][inward normal, depth]; 48 x [thickness of the body wall]; HD [bbox min, points] +1 [bbox max, aperture] +2 [active, saw, length, depth] +3 [depth of the baked wall, lining opened, gravity along the cut, gravity into it] */
const cav = ftex(CW, MAX), bake = ftex(FW, FH * MAX), film = new THREE.DataTexture(new Uint16Array(NX * NY * 2 * MAX * 4) as any, NX, NY * 2 * MAX, THREE.RGBAFormat, THREE.HalfFloatType); film.magFilter = film.minFilter = THREE.LinearFilter; film.needsUpdate = true;
const cavN = texture(cav as any), bakeN = texture(bake as any), filmN = texture(film as any), count = u(0), covered = u(0);

/** true where the tissue is still there. Bone needs a saw. An operation that opens a cavity cuts the body wall and leaves what lies behind it whole: `deep` organs always, anything else beyond the wall's thickness.
 *  `above`: how far over the skin it still removes things, in metres; hair stands higher than anything else.
 *  `sheet`: a fascia two millimetres under closed skin pokes through it as soon as he breathes or the lips are pulled apart, so it is drawn only within the opening. */
export const cavityMask = (bone: boolean, deep: any = false, serosa: any = null, sheet: any = null, above = 0.012, narrow: any = null, late: any = null, wall: any = null) => {
  const p = varying(positionGeometry, 'vRestP') as any;
  return Fn(() => {
    const keep = float(1).toVar(), beside = float(0).toVar();
    If(count.greaterThan(0.5), () => {
      Loop({ start: int(0), end: int(count), type: 'int', name: 'w' } as any, ({ w }: any) => {
        const A = cavN.load(ivec2(HD, w)), B = cavN.load(ivec2(HD + 1, w)), C = cavN.load(ivec2(HD + 2, w)); let hit = C.x.greaterThan(0.5).and(p.greaterThan(A.xyz).all()).and(p.lessThan(B.xyz).all()); if (bone) hit = hit.and(C.y.greaterThan(0.5)); if (deep) hit = hit.and(deep === true ? B.w.lessThan(0.01) : B.w.lessThan(0.01).or(deep.not()));
        If(hit, () => {
          const best = float(1e9).toVar(), bh = float(0).toVar(), bg = float(0).toVar(), bd = float(1).toVar(), bt = float(9).toVar(), last = int(A.w).sub(1), st = max(int(1), last.add(7).div(8)).toVar(), near = float(1e9).toVar(), c0 = int(0).toVar();
          // nine stations along the cut find the neighbourhood, four short segments the distance
          Loop({ start: int(0), end: int(9), type: 'int', name: 'k' } as any, ({ k }: any) => {
            const i = min(k.mul(st), last), r = p.sub(cavN.load(ivec2(i.mul(2), w)).xyz), n = cavN.load(ivec2(i.mul(2).add(1), w)).xyz, l = r.sub(n.mul(dot(r, n))).length(); If(l.lessThan(near), () => { near.assign(l); c0.assign(i); });
          });
          const half = max(int(1), st.div(2)).toVar();
          Loop({ start: int(-2), end: int(2), type: 'int', name: 's' } as any, ({ s }: any) => {
            const i = c0.add(s.mul(half)).clamp(int(0), last), j = c0.add(s.add(1).mul(half)).clamp(int(0), last);
            If(i.lessThan(j), () => {
              const a = cavN.load(ivec2(i.mul(2), w)), an = cavN.load(ivec2(i.mul(2).add(1), w)), b = cavN.load(ivec2(j.mul(2), w)), bn = cavN.load(ivec2(j.mul(2).add(1), w)), ab = b.xyz.sub(a.xyz), t = dot(p.sub(a.xyz), ab).div(dot(ab, ab).max(1e-9)).clamp(0, 1);
              const n = normalize(mix(an.xyz, bn.xyz, t)), r = p.sub(a.xyz).sub(ab.mul(t)), h = dot(r, n), l = r.sub(n.mul(h)).length();
              If(l.lessThan(best), () => { best.assign(l); bh.assign(h); bg.assign(mix(a.w, b.w, t)); bd.assign(mix(an.w, bn.w, t)); bt.assign(mix(cavN.load(ivec2(i.add(96), w)).x, cavN.load(ivec2(j.add(96), w)).x, t)); });
            });
          });
          const rel = bh.div(bd.max(1e-5)), open = B.w.greaterThan(0.01), film = serosa ? serosa.and(cavN.load(ivec2(HD + 3, w)).y.greaterThan(0.5)).or(late ? late.and(cavN.load(ivec2(HD + 3, w)).y.greaterThan(1.5)) : bool(false)) : null;       // pericardium and peritoneum are opened as their own step, however deep they lie
          const gap = bg.mul(B.w.oneMinus().mul(rel.clamp(0, 1).pow(1.65)).oneMinus()), within0 = bone ? bh.lessThan(max(select(open, bt, bd), 0.07)) : rel.lessThan(1).and(bh.lessThan(select(open, bt, float(9)))),      // a saw goes right through
            within = sheet ? within0.or(sheet.and(open).and(bh.lessThan(select(cavN.load(ivec2(HD + 3, w)).y.greaterThan(1.5), float(0.07), bt.add(0.025))))) : wall ? within0.or(wall.and(open).and(bh.lessThan(bt.add(0.016)))) : within0;      // the innermost sheets of the wall go with it, though they lie a little deeper than its middle
          if (sheet) If(best.lessThan(gap.sub(0.0006)), () => { beside.assign(1); });      // a hair inside the edge: a strip beside it would show between the lip and the wall
          If((film ? select(film, bh.lessThan(0.16), within) : within).and(bh.greaterThan(-above)).and(best.lessThan(narrow ? gap.mul(narrow) : gap)), () => { keep.assign(0); });
        });
      });
      if (sheet) If(covered.greaterThan(0.5).and(sheet).and(beside.lessThan(0.5)), () => { keep.assign(0); });
    });
    return keep;
  })().greaterThan(0.5);
};

/** An opened chest ends at the diaphragm, and the belly below it stays closed. The atlas ends the diaphragm at the tip of the breastbone, so the liver showed as a smooth red dome at the lower end of the opening, where a surgeon sees fat. */
/** false where a full stomach pushes the liver or spleen aside (only while a section is on; the two do not give way as geometry) */
export const besideMeal = () => { const p = varying(positionGeometry, 'vRestP') as any; return W.meal.lessThan(0.5).or(p.sub(W.mealAt).div(W.mealR).length().greaterThan(1)); };
export const behindBelly = () => { const p = varying(positionGeometry, 'vRestP') as any; return W.sac.lessThan(0.5).or(covered.lessThan(0.5)).or(p.z.lessThan(0.015)).or(p.x.abs().greaterThan(0.085)).or(p.y.lessThan(1.13)); };
/** a cushion instead of a plateau, from the distance to the cell border */
const round1 = (g: any) => float(g).mul(2).clamp(0, 1).oneMinus().pow(2).oneMinus();
/** Blood in bulk: nearly opaque. `art` 0..1 oxygen-rich, `clot` 0..1 */
export const bloodColor = (art: any, clot: any) => mix(mix(vec3(0.085, 0.0045, 0.0065), vec3(0.235, 0.0095, 0.0075), float(art).mul(smoothstep(0.6, 0.97, G.spo2))), vec3(0.032, 0.0055, 0.0055), float(clot).pow(0.7));

const slot = uniform(0).onObjectUpdate(({ object }: any) => object?.userData?.slot ?? 0) as any;
/** follows the forearm skin when the hand turns over */
let scene: any = null;      // opus-skin may put its own skinning into scene.userData.woundSkinHook; walls and blood then use it
class WoundMaterial extends BodyMaterial { setupPosition(b: any) { const h = scene?.userData.woundSkinHook?.(b); h?.before(); const r = super.setupPosition(b); h?.after(b); return r; } static get type() { return 'WoundMaterial'; } }
export function wallMaterial() {
  const select = pick;
  const m = new WoundMaterial({ side: THREE.DoubleSide }, { structures: false });
  const fa = varying(attribute('film', 'vec3') as any, 'vFilm') as any, p = varying(attribute('restPosition', 'vec3') as any, 'vWallP') as any, U = uv().x, d = uv().y;
  const info = cavN.load(ivec2(HD + 2, int(slot))), L = info.z.max(1e-4), D = cavN.load(ivec2(HD + 3, int(slot))).x.max(1e-4), caps = texture(capTexture() as any);
  const wob = n3(p, 60).toVar(), wob2 = n3(p, 15).toVar(), row = (x: any, y: any) => bakeN.load(ivec2(int(x.div(L).mul(FW).clamp(0, FW - 1)), int(y.div(D).mul(FH).clamp(0, FH - 1)).add(int(slot).mul(FH))));
  // fat ends where the smoothed fat/muscle border runs; below it the label volume decides, with a wavering edge so no voxel shows
  const ux = U.div(L).mul(FW).sub(0.5), uf = ux.fract(), bA = row(ux.floor().add(0.5).div(FW).mul(L), d).toVar(), bB = row(ux.floor().add(1.5).div(FW).mul(L), d).toVar(), b0 = bA, border = mix(bA.z, bB.z, uf), dd = d.add(wob2.r.sub(0.5).mul(0.0016)), below = dd.greaterThan(border), vx = U.add(wob2.b.sub(0.5).mul(0.0024)).add(wob.b.sub(0.5).mul(0.0006)).div(L).mul(FW).sub(0.5).max(0), vy = max(dd.add(wob.r.sub(0.5).mul(0.0010)), border.add(0.0012)).div(D).mul(FH).sub(0.5).max(0), v0 = vec2(vx.floor(), vy.floor()).toVar(), vf = vec2(vx, vy).sub(v0).toVar(), tx4 = (x: number, y: number) => bakeN.load(ivec2(int(v0.x.add(x).clamp(0, FW - 1)), int(v0.y.add(y).clamp(0, FH - 1)).add(int(slot).mul(FH)))).toVar();
  const cub = (t: any) => { const o = t.oneMinus(), a = o.mul(o).mul(o).div(6), d3 = t.mul(t).mul(t).div(6), b = t.mul(t).mul(t).mul(3).sub(t.mul(t).mul(6)).add(4).div(6); return [a.toVar(), b.toVar(), a.add(b).add(d3).oneMinus().toVar(), d3.toVar()]; }, wx = cub(vf.x), wy = cub(vf.y), near: any[] = []; for (let j = -1; j < 3; j++) for (let i = -1; i < 3; i++) near.push([tx4(i, j).y.floor().toVar(), wx[i + 1].mul(wy[j + 1])]);
  const q00 = tx4(0, 0), q10 = tx4(1, 0), q01 = tx4(0, 1), q11 = tx4(1, 1), like = (a: any) => near.reduce((s: any, [t, w]: any) => s.add(select(abs(t.sub(a.y.floor())).lessThan(0.5), w, float(0))), float(0)).toVar();
  const l00 = like(q00), l10 = like(q10), l01 = like(q01), l11 = like(q11), topL = max(max(l00, l10), max(l01, l11)), b1 = select(l00.greaterThanEqual(topL), q00, select(l10.greaterThanEqual(topL), q10, select(l01.greaterThanEqual(topL), q01, q11))).toVar();
  const cell = (x: any, y: any) => bakeN.load(ivec2(int(x.clamp(0, FW - 1)), int(y.clamp(0, FH - 1)).add(int(slot).mul(FH)))).y.fract(), gx0 = U.add(wob.r.sub(0.5).mul(0.0007)).div(L).mul(FW).sub(0.5).max(0), gy0 = d.add(wob.b.sub(0.5).mul(0.0006)).div(D).mul(FH).sub(0.5).max(0), gi = vec2(gx0.floor(), gy0.floor()).toVar(), gf = vec2(gx0, gy0).sub(gi).toVar();
  const bony = mix(mix(cell(gi.x, gi.y), cell(gi.x.add(1), gi.y), gf.x), mix(cell(gi.x, gi.y.add(1)), cell(gi.x.add(1), gi.y.add(1)), gf.x), gf.y).toVar(), sawn = bony.greaterThan(0.5).and(d.greaterThan(0.0012)), hard = bony.lessThan(wob2.g.mul(0.10).add(0.82));      // 0.5 at the edge of the bone, 0.86 a good millimetre inside
  const id = int(b1.x.add(0.5)), fingX = U.add(smooth2(d.mul(9), U.mul(0.8), 0.37).r.sub(0.5).mul(0.026)).div(L).mul(FW).clamp(0, FW - 1), other = bakeN.load(ivec2(int(fingX), int(dd.div(D).mul(FH).clamp(0, FH - 1)).add(int(slot).mul(FH)))).toVar(), cord = (t: any) => t.equal(int(TI.muscle)).or(t.equal(int(TI.tendon))),      // a muscle turns into its tendon finger by finger over a centimetre or two; the label volume only knows a straight border
    tissue = select(sawn, select(hard, int(TI.bone_cortical), int(TI.bone_cancellous)), select(below, select(cord(int(b1.y)).and(cord(int(other.y))), int(other.y), int(b1.y)), int(TI.fat))).toVar(), derm = b0.w.fract().mul(wob2.g.mul(0.5).add(0.85)), wallT = mix(bA.w.floor(), bB.w.floor(), uf).mul(1e-4).toVar();
  const C = (k: number) => caps.load(ivec2(k, tissue)), c2 = C(2).toVar(), c5 = C(5).toVar(), fibre = c5.w.lessThan(0), ax0 = tableAt(id, 2).xyz, ax = normalize(ax0.add(vec3(0, 1e-4, 0))), a1 = normalize(cross(ax, select(abs(ax.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)))), a2 = cross(ax, a1);
  const pw = p.add(n3(p, 9).xyz.sub(0.5).mul(0.004)), k = float(1).div(c5.x.mul(TILE)), gx = dFdx(p), gy = dFdy(p), q = select(fibre, vec2(dot(pw, a1).add(fa.z.mul(0.0137)), dot(pw, a2).add(fa.z.mul(0.0931))), vec2(U.add(fa.z.mul(0.37)), d).add(wob2.xy.mul(0.002))).mul(k), g1 = select(fibre, vec2(dot(gx, a1), dot(gx, a2)), vec2(dFdx(U), dFdx(d))).mul(k), g2 = select(fibre, vec2(dot(gy, a1), dot(gy, a2)), vec2(dFdy(U), dFdy(d))).mul(k);
  const li = int(c2.w.add(0.5)), ph = T.albedo.sample(q).depth(li).grad(g1, g2).rgb.mul(c2.xyz), hh = T.detail.sample(q).depth(li).grad(g1, g2).b.sub(0.5), fine = T.detail.sample(q.mul(5.3).add(0.2)).depth(li).grad(g1.mul(5.3), g2.mul(5.3)).b.sub(0.5);
  const isFat = tissue.equal(int(TI.fat)).or(tissue.equal(int(TI.skin)));
  // lobules: glistening beads in a net of thin septa
  const fw = p.add(n3(p, 24).xyz.sub(0.5).mul(0.0035)).add(n3(p, 8).xyz.sub(0.5).mul(0.010)), ca = n3(fw, 26), cb = n3(fw.zxy.mul(vec3(1, 0.7, 1)), 13), c1 = mix(ca, cb, smoothstep(0.42, 0.58, n3(p, 11).r)).toVar(), cs = n3(fw.add(0.3), 58).toVar(), dome = smoothstep(0, 0.36, c1.g), dome2 = smoothstep(0, 0.42, cs.g);
  const fatC = mix(vec3(0.86, 0.53, 0.205), vec3(0.93, 0.68, 0.36), c1.b).mul(dome.mul(0.20).add(0.80)).mul(dome2.mul(0.10).add(0.92)), fat = mix(fatC, vec3(0.52, 0.20, 0.12), smoothstep(0.09, 0.0, c1.g).mul(wob2.g.mul(0.5)));
  let col: any = select(isFat, fat, ph.mul(fine.mul(0.9).add(1)).mul(wob2.r.sub(0.5).mul(0.3).add(1))), h: any = select(isFat, round1(c1.g).mul(wob2.r.mul(0.00045).add(0.00012)).add(round1(cs.g).mul(0.00010)), hh.mul(0.0011).add(fine.mul(0.0003)));
  // sawn bone: a pale hard shell round red marrow
  const shell = tissue.equal(int(TI.bone_cortical)), sponge = tissue.equal(int(TI.bone_cancellous)), strut = smoothstep(-0.10, 0.20, hh.add(fine.mul(0.5))); col = select(shell, vec3(0.86, 0.745, 0.585).mul(fine.mul(0.35).add(1)).mul(wob.a.mul(0.12).add(0.94)), select(sponge, mix(vec3(0.27, 0.030, 0.022), vec3(0.66, 0.36, 0.25), strut.mul(0.72)).mul(wob2.r.mul(0.3).add(0.85)), col)); h = select(sponge, strut.mul(0.0006), h);
  col = col.mul(select(tissue.equal(int(TI.tendon)).or(tissue.equal(int(TI.ligament))), vec3(0.80, 0.755, 0.70), vec3(1)));      // under a direct lamp a tendon is pearly, not paper white
  // silvery fascia on the muscle, then dermis and epidermis at the lip
  const fz = d.sub(border).add(wob2.r.sub(0.5).mul(0.0016)), hasFascia = border.lessThan(D.mul(0.995)), fas = smoothstep(0.00080, 0.00045, abs(fz)).mul(select(hasFascia, float(1), float(0))), fib = n3(vec3(U.mul(20), d.mul(380), 0.3), 1).r;
  col = mix(col, vec3(0.86, 0.80, 0.70).mul(fib.mul(0.30).add(0.82)), fas.mul(0.95)); h = h.add(fas.mul(0.0004));
  const inD = smoothstep(derm.add(0.00012), derm.sub(0.00012), d), pores = smoothstep(0.62, 0.80, n3(p, 95).a.mul(0.5).add(wob.r.mul(0.5))), weave = n3(p, 42).r.mul(0.35).add(0.80);
  const dermC = mix(mix(vec3(0.62, 0.36, 0.28), vec3(0.80, 0.60, 0.50), smoothstep(0.0001, 0.0007, d)).mul(weave), vec3(0.45, 0.05, 0.035), pores.mul(0.55));
  col = mix(col, dermC, inD); h = mix(h, wob.r.mul(0.00025), inD); col = mix(col, vec3(0.33, 0.19, 0.125), smoothstep(0.00016, 0.00006, d));
  // blood film
  const half = select(fa.z.greaterThan(0), float(1), float(0)).add(slot.mul(2)), px = vec2(fa.x.mul(NX), fa.y.mul(NY).clamp(1, NY - 1)).sub(0.5).add(wob.xy.sub(0.5).mul(0.9)), pi = px.floor(), pf = px.sub(pi), w0 = pf.oneMinus().pow(3).div(6), w3 = pf.pow(3).div(6), w1 = pf.pow(3).mul(3).sub(pf.pow(2).mul(6)).add(4).div(6), w2 = w0.add(w1).add(w3).oneMinus(), g0 = w0.add(w1), gg = w2.add(w3), o0 = pi.sub(0.5).add(w1.div(g0)), o1 = pi.add(1.5).add(w3.div(gg));       // cubic: the grid never shows in a reflection
  const fs = (x: any, y: any) => filmN.sample(vec2(x.div(NX), y.clamp(0.5, NY - 0.5).div(NY).add(half).div(MAX * 2))), f = fs(o0.x, o0.y).mul(g0.x).add(fs(o1.x, o0.y).mul(gg.x)).mul(g0.y).add(fs(o0.x, o1.y).mul(g0.x).add(fs(o1.x, o1.y).mul(gg.x)).mul(gg.y)).toVar();
  const gd = normalize(cavN.load(ivec2(HD + 3, int(slot))).zw.add(vec2(1e-4, 2e-4))), ws = smooth2(U.mul(15), d.mul(15), slot.mul(0.13).add(fa.z.mul(0.21)).add(0.4)).toVar(), wp = vec2(U, d).add(ws.xy.sub(0.5).mul(0.006)).add(wob.xy.sub(0.5).mul(0.0006)), sa = dot(wp, gd), sx = wp.x.mul(gd.y).sub(wp.y.mul(gd.x));
  const layerZ = fa.z.mul(0.25).add(0.5), stream = smooth2(sx.mul(46), sa.mul(9), layerZ).r.mul(0.62).add(smooth2(sx.mul(130), sa.mul(22), layerZ.add(0.11)).r.mul(0.26)).add(smooth2(sx.mul(9), sa.mul(6), layerZ.add(0.31)).r.mul(0.30)).toVar(), white = tissue.equal(int(TI.fascia)).or(tissue.equal(int(TI.ligament))).or(tissue.equal(int(TI.tendon))), shy = select(isFat, float(1), max(inD.mul(0.7), select(white.or(shell), float(0.92), float(0.82)))), clear = smoothstep(0.54, 0.74, stream.add(smoothstep(0.12, 0.8, f.x).mul(0.45))), repel = select(isFat, float(0.20), mix(float(1), float(0.24), inD)).mul(smoothstep(0.62, 0.86, stream).mul(1.6).add(1)).min(1), thick = f.x.max(0).mul(mix(float(1), clear.mul(0.94).add(0.012), shy)).mul(repel), sub = smoothstep(f.w.sub(0.012), f.w.add(0.012), fa.y).mul(select(f.w.lessThan(0.99), float(1), float(0))), t = max(thick, sub.mul(3)).toVar(), a = exp(t.div(-0.14)).oneMinus(), bl = bloodColor(f.z, f.y);
  // whole blood takes out green and blue within hundredths of a millimetre, red only over millimetres
  col = col.mul(exp(vec3(1.5, 15, 17).mul(t.negate()))).mul(a.oneMinus()).add(bl.mul(a)); h = mix(h, h.mul(0.34), a).add(min(t, float(1.2)).mul(0.00022)).add(stream.mul(0.00012).mul(a)).add(ws.r.mul(0.0004).mul(a));
  const wet = smoothstep(0.01, 0.06, t), peri = smoothstep(0.0013, 0.0004, wallT.sub(d)).mul(select(wallT.lessThan(D), float(1), float(0))); col = mix(col, vec3(0.62, 0.50, 0.46).mul(exp(vec3(1.5, 15, 17).mul(t.negate()))), peri.mul(0.6).mul(a.oneMinus()));
  (m as any).colorNode = col.clamp(0.003, 0.94); const lumps = smooth3(p.add(wob2.xyz.sub(0.5).mul(0.0004)), 24).toVar(); (m as any).roughnessNode = mix(select(isFat, float(0.46), float(0.54)), mix(float(0.48), float(0.56), f.y), wet); m.ior = 1.42; (m as any).metalnessNode = float(0);
  const np = cavN.load(ivec2(HD, int(slot))).w.sub(1).max(1), cx = U.div(L).clamp(0, 1).mul(np), hf = (o: number) => cavN.load(ivec2(int(cx.floor().add(o).min(np)).mul(2), int(slot))).w, gap = mix(hf(0), hf(1), cx.fract()).mul(2).max(0.0008), open0 = gap.mul(gap).div(gap.mul(gap).add(d.mul(d).mul(2.2))).clamp(0.05, 1).pow(1.8);
  // seen almost edge-on, a lumpy wet surface hides its own bright spots behind its lumps; a flat wall would mirror a whole lamp there as a white patch with straight edges
  const flatN = normalize(cross(dFdx(positionWorld), dFdy(positionWorld))), nv = dot(normalView, positionViewDirection).toVar(), towards = normalize((normalView as any).add((positionViewDirection as any).mul(nv.negate().add(0.20).max(0)))).toVar(), graze = smoothstep(0.10, 0.60, min(abs(dot(flatN, normalize((cameraPosition as any).sub(positionWorld)))), nv.max(0))).mul(0.98).add(0.02), open = open0.mul(graze).toVar();
  (m as any).specularIntensityNode = open.mul(0.75);
  (m as any).normalNode = bump(h.add(lumps.mul(select(isFat, float(0.0004), float(0.0010)))), towards); (m as any).clearcoatNode = mix(mix(select(isFat, float(0.30), float(0.42)), float(0.24), inD), float(1).sub(f.y.mul(0.6)), a).mul(W.wetness).mul(open); (m as any).clearcoatRoughnessNode = mix(float(0.36).add(wob.r.mul(0.10)), float(0.33), wet.mul(f.y.oneMinus())); (m as any).clearcoatNormalNode = bump(h.mul(select(isFat, float(0.22), float(0.45))).add(lumps.mul(0.0024)).add(ws.r.mul(0.0007)), towards);
  m.scatterMm = mix(select(isFat, float(2.4), float(1.0)), float(0.25), a); m.setMask(d.lessThan(select(cavN.load(ivec2(HD + 1, int(slot))).w.greaterThan(0.01), wallT.add(0.0004), float(9)))); operated(m, p, { coat: 0.4, coatRough: 0.24, firm: select(isFat, float(0.22), float(0.7)) }); m.name = 'tissue wound wall'; m.userData.look = { open, graze, nv, open0, towards, film: t }; return flatten(m);
}
const asPool = uniform(0).onObjectUpdate(({ object }: any) => (object?.userData?.pool ? 1 : 0)) as any;
export function bloodMaterial() {      // the pool in a wound and the rivulets on the skin: aBlood = [across -1..1, wetted at (s), arterial, thickness 0..1]
  const select = pick;
  const m = new WoundMaterial({ side: THREE.DoubleSide }, { structures: false }), b = varying(attribute('aBlood', 'vec4') as any, 'vBlood') as any, p = varying(positionGeometry, 'vRestP') as any, pool = asPool.greaterThan(0.5);
  const age = G.time.sub(b.y).max(0), th = b.w.clamp(0, 1), n = n3(p, 40), edge = n3(p, 85), grain = n3(p, 210);
  // a bead fills the whole ribbon and stands high; once it has passed, a narrow film stays behind that skin lines and pores break up
  const hw = mix(float(0.42), float(0.97), smoothstep(0.10, 0.80, th)).mul(edge.r.sub(0.5).mul(mix(float(0.75), float(0.25), th)).add(1)).mul(smoothstep(-0.03, 0.16, age)).max(0.02), r = select(pool, float(0), b.x.abs().div(hw)).toVar(), lens = r.mul(r).oneMinus().max(0).toVar(), prof = mix(smoothstep(0, 0.30, lens), lens.max(1e-4).pow(0.62), th);
  const mm = prof.mul(mix(float(0.045), float(0.62), th.pow(1.4))).mul(mix(grain.r.mul(1.5).add(0.25), float(1), smoothstep(0.1, 0.6, th))).mul(n.r.mul(0.6).add(0.70)), t = select(pool, b.w.sub(0.55).div(0.45).clamp(0, 1).mul(4).max(0.03), mm).toVar();
  const dry = smoothstep(18, 140, age.add(r.pow(4).mul(25))).mul(select(pool, float(0), float(1))), clot = select(pool, smoothstep(90, 480, age), smoothstep(60, 420, age.add(r.pow(3).mul(150)))).toVar(), skin = select(pool, vec3(0.30, 0.055, 0.04), vec3(0.56, 0.31, 0.22));
  const thin = skin.mul(exp(vec3(1.5, 15, 17).mul(t.negate()))), bulk = exp(t.div(-0.20)).oneMinus();
  (m as any).colorNode = thin.mul(bulk.oneMinus()).add(bloodColor(b.z, clot).mul(bulk).mul(select(pool, mix(float(1.7), float(1.12), smoothstep(0.1, 2.6, t)), mix(float(1.35), float(0.40), smoothstep(0.08, 0.46, t))))).mul(n.b.mul(0.14).add(0.93)).mul(smoothstep(0.62, 0.92, r).mul(dry).mul(0.5).oneMinus());      // drying leaves a dark rim
  (m as any).roughnessNode = mix(select(pool, float(0.24), float(0.055)), float(0.46), max(clot, dry.mul(0.6))); (m as any).metalnessNode = float(0); (m as any).clearcoatNode = max(clot.mul(0.75), dry.mul(0.5)).oneMinus().mul(select(pool, float(0.32), float(1))); (m as any).clearcoatRoughnessNode = select(pool, float(0.15), float(0.03)).add(dry.mul(0.2)); m.ior = 1.38; m.scatterMm = 0.3;
  // a pool this size lies almost flat: swells of a degree or so, a centimetre and a half long, bend what it mirrors without breaking it up
  const calm = sin(p.x.mul(410).add(p.y.mul(230)).add(sin(p.z.mul(350)).mul(1.3))).mul(0.000011).add(sin(p.y.mul(520).sub(p.z.mul(300)).add(sin(p.x.mul(270).add(1)).mul(1.7))).mul(0.000008));
  const nn = bump(select(pool, calm, t.mul(0.0013)));      // it climbs the walls in a curved rim, which catches the light: see `lean` in poolMesh
  (m as any).normalNode = nn; (m as any).clearcoatNormalNode = nn;
  // A liquid is recognised by what it mirrors. The studio has no ceiling, so blood gets one, seen only as a reflection: rows of ceiling panels four to six degrees apart, because a pool of 3 cm seen from arm's length takes in no more than that: one of them always stands somewhere in it.
  const Vw = normalize((cameraPosition as any).sub(positionWorld)), Nw = normalize((cameraWorldMatrix as any).mul(vec4(clearcoatNormalView as any, 0)).xyz), Rw = Nw.mul(dot(Nw, Vw).mul(2)).sub(Vw).toVar(), up = Rw.xz.div(Rw.y.max(0.12)).toVar(), cellP = up.mul(vec2(3.6, 5.6)).add(vec2(0.31, 0.17)).toVar(), inP = abs(cellP.fract().sub(0.5)).toVar(), wideP = (fwidth(cellP) as any).max(0.02).toVar(), panel = mix(smoothstep(float(0.44).add(wideP.x), float(0.10).sub(wideP.x), inP.x).mul(smoothstep(float(0.36).add(wideP.y), float(0.04).sub(wideP.y), inP.y)), float(0.20), smoothstep(0.35, 0.9, max(wideP.x, wideP.y)) /* where a pixel takes in whole panels: their average */).mul(smoothstep(0.26, 0.42, Rw.y)), fr = dot(Nw, Vw).max(0).oneMinus().pow(5).mul(0.97).add(0.03);
  (m as any).emissiveNode = vec3(1, 0.97, 0.93).mul(panel).mul(select(pool, fr.min(0.09), fr)).mul(select(pool, float(3.6), th.mul(4))).mul(max(clot.mul(0.8), dry.mul(0.9)).oneMinus());
  m.setMask(select(pool, b.w.greaterThan(0.5), r.lessThan(1).and(th.greaterThan(0.03)))); m.name = 'tissue blood'; return flatten(m);
}

/** Nearest skin: smooth local plane through the closest vertices. */
/** Vertex k of `to` hangs on the same bones as vertex v of `from`. `vid` names the skin vertex whose eight weights opus-skin's hook uses; the four standard weights are the fallback. */
const ride = (to: any, k: number, from: any, v: number) => { const { skinIndex: si, skinWeight: sw, vid } = to; for (let c = 0; c < 4; c++) { si.setComponent(k, c, from.skinIndex.getComponent(v, c)); sw.setComponent(k, c, from.skinWeight.getComponent(v, c)); } if (vid && from.vid) vid.setX(k, from.vid.getX(v)); };
const rode = (a: any) => { a.skinIndex.needsUpdate = a.skinWeight.needsUpdate = true; if (a.vid) a.vid.needsUpdate = true; };
class SkinField {
  private cell = 0.007; private map = new Map<number, number[]>(); P: Float32Array; N: Float32Array; A: any;
  constructor(g: THREE.BufferGeometry) { this.P = g.attributes.position.array as any; this.N = g.attributes.normal.array as any; this.A = g.attributes; for (let i = 0; i < this.P.length / 3; i++) { const k = this.key(this.P[3 * i], this.P[3 * i + 1], this.P[3 * i + 2]); const a = this.map.get(k); a ? a.push(i) : this.map.set(k, [i]); } }
  private key(x: number, y: number, z: number, i = 0, j = 0, k = 0) { const c = this.cell; return ((Math.floor(x / c) + i + 512) * 1024 + Math.floor(y / c) + j + 128) * 1024 + Math.floor(z / c) + k + 512; }
  /** moves p onto the skin, returns nearest vertex or -1; writes the normal */
  snap(p: THREE.Vector3, n: THREE.Vector3) {
    let w = 0, best = 1e9, bi = -1; const c = new V3(), m = new V3(), { P, N } = this;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) for (const v of this.map.get(this.key(p.x, p.y, p.z, i, j, k)) ?? []) {
      const dx = P[3 * v] - p.x, dy = P[3 * v + 1] - p.y, dz = P[3 * v + 2] - p.z, q = dx * dx + dy * dy + dz * dz; if (q > 5e-5) continue; if (q < best) { best = q; bi = v; }
      const s = Math.exp(-q / 7e-6) + 1e-9; w += s; c.x += P[3 * v] * s; c.y += P[3 * v + 1] * s; c.z += P[3 * v + 2] * s; m.x += N[3 * v] * s; m.y += N[3 * v + 1] * s; m.z += N[3 * v + 2] * s;
    }
    if (bi < 0) return -1; c.multiplyScalar(1 / w); n.copy(m).normalize(); p.addScaledVector(n, c.sub(p).dot(n)); return bi;
  }
}

const DEEP = new Set<string>(['liver', 'gallbladder', 'pancreas', 'spleen', 'kidney_cortex', 'kidney_medulla', 'stomach', 'small_bowel', 'large_bowel', 'oesophagus', 'mucosa', 'bladder', 'myocardium', 'valve', 'lung', 'airway', 'brain_grey', 'brain_white', 'csf', 'adrenal', 'prostate', 'gonad', 'gland']);
export const isDeep = (t: string) => DEEP.has(t);
/** smooth random walk, about -0.5..0.5 */
const wander = (x: number, s: number) => { const h = (i: number) => { const v = Math.sin(i * 127.1 + s * 311.7) * 43758.5453; return v - Math.floor(v) - 0.5; }, i = Math.floor(x), f = x - i, t = f * f * (3 - 2 * f); return h(i) * (1 - t) + h(i + 1) * t; };
const ROWS = 340, ACROSS = 9, RUNS = 5, RK = 14, RN = 2 * RK + 1;
interface Run { p: THREE.Vector3; dir: THREE.Vector3; rows: number; vol: number; rate: number; art: number; phase: number; done: boolean; head: number; width: number; path: THREE.Vector3[]; into?: Run; join?: THREE.Vector3; dead?: boolean; th: Float32Array; flow: number; still?: boolean; gap?: Set<number> }
interface Live {
  w: Wound; slot: number; mesh: THREE.SkinnedMesh; h: Float32Array; clot: Float32Array; art: Float32Array; ooze: Float32Array; pool: Float32Array; level: Float32Array; pts: THREE.Vector3[]; nrm: THREE.Vector3[]; dep: number[]; half: number[]; L: number; D: number; DB: number;
  g: { u: number; d: number; a: number }; lip: Float32Array; runs: Run[]; blood: THREE.SkinnedMesh; surf: THREE.SkinnedMesh; cols: number; rows: number; age: number; next: number; g3?: THREE.Vector3; line: { P: THREE.Vector3[]; N: THREE.Vector3[]; A: THREE.Vector3[]; H: number[]; box: THREE.Box3 }; geo?: THREE.BufferGeometry; wall: Float32Array; bed?: Bed | null; packing?: Generator<void, Bed | null>; baked?: boolean; /** the wall's thickness is measured: all the packing needs */ thick?: boolean; rest: Float32Array; shown: number; surface: Float32Array; sub: Float32Array; tr: Float32Array; trv: Int32Array; trSeen: string; cap: Float32Array; show: Float32Array;
}
export class Wounds {
  live: Live[] = []; private wall?: BodyMaterial; private blood?: BodyMaterial; private field?: SkinField; private t = 0; private acc = 0; private tick = 0;
  constructor(private ctx: Ctx) {
    scene = ctx.scene;
    if (ctx.scene) ctx.scene.userData.operatingLight = OP;      // for checks: compare settings of the lamp on the same picture
    ctx.on('wound', (w) => this.safe(() => this.add(w))); ctx.on('woundChanged', (w) => this.safe(() => { const l = this.live.find((x) => x.w.id === w.id); if (l) { l.w = w; this.shape(l); } else this.add(w); }));
    /** thickness of the body wall in metres at a rest-pose point of the skin, looking along the inward normal: to the first organ, or through the bone in front of it. null before the label volume is there or where no organ lies within 9 cm */
    ctx.scene.userData.wallThickness = (p: [number, number, number], n: [number, number, number]): number | null => {
      const A = ctx.services.anatomy; if (!A) return null; if (!labelsReady()) { void loadLabels(); return null; } let bone = 0;
      for (let y = 0.004; y < 0.09; y += 0.001) { const s = A.byId(sampleStructure(p[0] + n[0] * y, p[1] + n[1] * y, p[2] + n[2] * y)); if (!s) continue; if (/^(bone_|marrow)/.test(s.tissue)) bone = y; if (DEEP.has(s.tissue) || /omentum|mesenter|mesocolon|mesoappendix/.test(s.key)) return y; } return bone ? bone + 0.0015 : null;
    };
    ctx.on('healed', () => this.clear()); ctx.onCmd('reset', () => this.clear());
  }
  private safe(f: () => void) { try { f(); } catch (e: any) { console.error('[tissue] wound', e); this.ctx.emit('error', { module: 'tissue', message: 'wound: ' + (e?.message ?? e) }); } }
  /** What an operation adds to the scene, with exactly the attributes it will have there: one name more or less and the program is built a second time, in the middle of the first cut (`trail/layout.ts` prints the real ones). The last two are astra-motion's halves of the sawn breastbone. */
  pieces(sk: THREE.Skeleton): [string, THREE.Material, string, boolean][] {
    this.wall ??= wallMaterial(); this.blood ??= bloodMaterial(); if (!this.live.length) setTimeout(() => this.safe(() => { if (!this.live.length) this.skin(); }), 0); void sk; const vid = this.ctx.scene.userData.woundSkinHook ? ' vid1' : '', U = this.ctx.scene.userData, bone = 'position3 normal3 _structureid1 skinIndex4u skinWeight4';
    return [['tissue wound wall', this.wall!, 'position3 restPosition3 uv2 color3 depth1 side1 skinIndex4u skinWeight4 normal3 film3' + vid, true], ['tissue cut bone', U.cutBoneMaterial(), bone + ' rim1', true], ['tissue sawn bone', U.fragmentMaterial('bone_cortical'), bone, true], ['tissue bed', bedMaterial(), 'position3 bed4 skinIndex4u skinWeight4 normal3', false], ['tissue blood', this.blood!, 'position3 normal3 aBlood4 skinWeight4 skinIndex4u' + vid, false]];
  }
  private add(w: Wound) {
    const mesh = this.ctx.scene.getObjectByName('wound-' + w.id) as THREE.SkinnedMesh | undefined; if (!mesh) return;
    let s = 0; while (this.live.some((l) => l.slot === s)) s++; if (s >= MAX) { const o = this.live.shift()!; this.drop(o); s = o.slot; }
    const n = NX * NY * 2, mk = (rows: number) => {
      const g = new THREE.BufferGeometry(), c = rows * ACROSS; for (const [k, i] of [['position', 3], ['normal', 3], ['aBlood', 4], ['skinWeight', 4]] as const) { const a = new THREE.BufferAttribute(new Float32Array(c * i), i); g.setAttribute(k, a); } g.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint32Array(c * 4), 4)); if (mesh.geometry.getAttribute('vid')) g.setAttribute('vid', new THREE.BufferAttribute(new Float32Array(c), 1)); return g;
    };
    this.wall ??= wallMaterial(); this.blood ??= bloodMaterial();
    const rg = mk(ROWS * RUNS), idx: number[] = []; for (let r = 0; r < RUNS; r++) for (let i = 0; i < ROWS - 1; i++) for (let j = 0; j < ACROSS - 1; j++) { const a = (r * ROWS + i) * ACROSS + j; idx.push(a, a + 1, a + ACROSS, a + 1, a + ACROSS + 1, a + ACROSS); } rg.setIndex(idx);
    const pg = mk(NX), pi: number[] = []; for (let i = 0; i < NX - 1; i++) for (let j = 0; j < ACROSS - 1; j++) { const a = i * ACROSS + j; pi.push(a, a + 1, a + ACROSS, a + 1, a + ACROSS + 1, a + ACROSS); } pg.setIndex(pi);
    const sm = (g: THREE.BufferGeometry, name: string) => { const o = new THREE.SkinnedMesh(g, this.blood!); o.bind(mesh.skeleton, new THREE.Matrix4()); o.frustumCulled = false; o.receiveShadow = true; o.name = name; o.visible = false; this.ctx.scene.add(o); return o; };
    const l: Live = { w, slot: s, mesh, h: new Float32Array(n), clot: new Float32Array(n), art: new Float32Array(n), ooze: new Float32Array(n), pool: new Float32Array(NX), level: new Float32Array(NX).fill(1), pts: [], nrm: [], dep: [], half: [], line: { P: [], N: [], A: [], H: [], box: new THREE.Box3() }, L: 0, D: w.depthM, DB: 0, g: { u: 0, d: 1, a: 0 }, lip: new Float32Array(NX * 2), runs: [], blood: sm(rg, 'blood-' + w.id), surf: sm(pg, 'bloodpool-' + w.id), cols: 0, rows: 0, age: 0, next: 0, wall: new Float32Array(48).fill(9), rest: new Float32Array(ROWS * RUNS * ACROSS * 3), shown: 0, surface: new Float32Array(NX).fill(9), sub: new Float32Array(NX * 2).fill(1), tr: new Float32Array(NX * RN * 7), trv: new Int32Array(NX * RN), trSeen: '', cap: new Float32Array(NX * 2), show: new Float32Array(NX) }; l.surf.userData.pool = true;
    this.live.push(l); this.shape(l);
    void loadLabels().catch(() => undefined).then(() => this.safe(() => this.bakeWall(l)));
  }
  /** follow astra-motion's geometry */
  private shape(l: Live) {
    const c = l.mesh.userData.cavity as Float32Array | undefined; if (!c?.length) return; const n = c.length / 8, first = !l.pts.length;
    l.pts = []; l.nrm = []; l.dep = []; l.half = []; for (let i = 0; i < n; i++) { l.pts.push(new V3(c[i * 8], c[i * 8 + 1], c[i * 8 + 2])); l.half.push(c[i * 8 + 3]); l.nrm.push(new V3(c[i * 8 + 4], c[i * 8 + 5], c[i * 8 + 6])); l.dep.push(c[i * 8 + 7]); }
    { const Q = l.w.path.length > 1 ? l.w.path.map((p) => new V3(p[0], p[1], p[2])) : l.pts, m = Q.length, U = [0]; for (let i = 1; i < m; i++) U.push(U[i - 1] + Q[i].distanceTo(Q[i - 1])); const len = U[m - 1] || 1, t = Q[m - 1].clone().sub(Q[0]).normalize(), straight = Q.every((p) => p.clone().sub(Q[0]).cross(t).length() < 0.13 * len), N = U.map((u) => this.at(l, u / len).n.negate());
      l.line = { P: Q, N, A: Q.map((_, i) => (straight ? t.clone() : Q[Math.min(m - 1, i + 2)].clone().sub(Q[Math.max(0, i - 2)])).cross(N[i]).normalize()), H: U.map((u) => this.at(l, u / len).half), box: new THREE.Box3().setFromPoints(Q) }; }
    l.L = 0; for (let i = 1; i < n; i++) l.L += l.pts[i].distanceTo(l.pts[i - 1]); l.D = Math.max(l.w.depthM, 1e-4);
    const g = l.mesh.geometry; if (g !== l.geo || !g.getAttribute('film')) {
      l.geo = g; const U = g.attributes.uv, N = U.count, F = new Float32Array(N * 3); let rows = 1; while (rows < N && U.getX(rows) === U.getX(0)) rows++; l.rows = rows; l.cols = N / rows / 2; let len = 0; for (let i = 0; i < N; i++) len = Math.max(len, U.getX(i)); l.L = len || l.L;
      for (let i = 0; i < N; i++) { const r = i % rows, last = U.getY(i - r + rows - 1) || 1; F[3 * i] = U.getX(i) / (len || 1); F[3 * i + 1] = U.getY(i) / last; F[3 * i + 2] = i < N / 2 ? -1 : 1; } g.setAttribute('film', new THREE.BufferAttribute(F, 3));
    } else { let len = 0; const U = g.attributes.uv; for (let i = 0; i < U.count; i += l.rows) len = Math.max(len, U.getX(i)); l.L = len || l.L; }
    l.mesh.userData.slot = l.slot; l.mesh.material = this.wall!;
    if (!first && l.D > l.DB + 0.0004) this.bakeWall(l);
  }
  private at(l: Live, f: number) { const x = Math.max(0, Math.min(l.pts.length - 1.0001, f * (l.pts.length - 1))), i = Math.floor(x), t = x - i; return { p: l.pts[i].clone().lerp(l.pts[i + 1], t), n: l.nrm[i].clone().lerp(l.nrm[i + 1], t).normalize(), dep: l.dep[i] * (1 - t) + l.dep[i + 1] * t, half: l.half[i] * (1 - t) + l.half[i + 1] * t }; }
  /** Painting the wall of a cut takes about 100 ms. In one piece it held the first frame of every operation up; now it takes a few milliseconds of each frame while the lips begin to part. */
  private spent = 0;      // milliseconds the painting took of this frame; the packing takes what is left of eleven
  private bakes = new Map<Live, { to: number; run: Generator<void> }>();
  private bakeWall(l: Live) {
    if (l.pts.length < 2) return; const to = Math.max(l.D, l.mesh.userData.procedure ? 0.055 : 0), now = this.bakes.get(l); if (now && now.to >= to - 0.0004) return;      // an operation deepens step by step: bake once for all of them
    if (!l.DB) {      // until then: skin over fat
      l.DB = to; l.wall.fill(l.mesh.userData.procedure ? 0.022 : to * 1.5); const d = bake.image.data as unknown as Float32Array, o = l.slot * FW * FH * 4, fat = this.ctx.services.anatomy?.byKey('subcutaneous_fat')?.id ?? 0, wz = 0.0015 + Math.min(9000, Math.round(l.wall[0] * 1e4)); for (let k = o; k < o + FW * FH * 4; k += 4) { d[k] = fat; d[k + 1] = TI.fat; d[k + 2] = to * 1.02; d[k + 3] = wz; } bake.needsUpdate = true;
    }
    this.bakes.set(l, { to, run: this.paint(l, to) });
  }
  private bakeOn(dt: number) {
    for (const [l, b] of this.bakes) { if (!this.live.includes(l)) { this.bakes.delete(l); continue; } const t = performance.now(), wide = (l.mesh.userData.aperture ?? 0) > 0.02 && l.age > 0.25, share = 6 * Math.max(1, Math.min(4, dt * 60)); let done = false; try { do done = !!b.run.next().done; while (!done && (wide || performance.now() - t < share)); } catch (e) { this.bakes.delete(l); throw e; } if (done) this.bakes.delete(l); return; }
  }
  private *paint(l: Live, DB: number): Generator<void> {
    const A = this.ctx.services.anatomy, d = bake.image.data as unknown as Float32Array, o = l.slot * FW * FH * 4, border = new Float32Array(BW).fill(DB), ids = new Int32Array(BW * BH), raw = new Int32Array(BW * BH), even0 = new Int32Array(BW * BH), fatId = A?.byKey('subcutaneous_fat')?.id ?? 0;
    const known = new Map<number, number>(), tis = (id: number) => { let t = known.get(id); if (t === undefined) { const s = A?.byId(id); known.set(id, (t = s ? TI[s.tissue] ?? 0 : TI.fat)); } return t; }, soft = new Set([TI.fat, TI.skin]), behind = (id: number) => { const s = A?.byId(id); return !!s && (DEEP.has(s.tissue) || /omentum|mesenter|mesocolon|mesoappendix/.test(s.key)); }, thin = new Set([TI.fascia, TI.ligament]), bones = new Set([TI.bone_cortical, TI.bone_cancellous, TI.marrow]), dy = DB / BH, wallT = new Float32Array(BW).fill(DB * 1.5);
    for (let i = 0; i < BW; i++) {
      if (i % 16 === 15) yield; const q = this.at(l, (i + 0.5) / BW), col = new Int32Array(BH); let last = fatId, firm = 0;
      for (let j = 0; j < BH; j++) { const y = (j + 0.5) * dy, id = labelsReady() ? sampleStructure(q.p.x + q.n.x * y, q.p.y + q.n.y * y, q.p.z + q.n.z * y) : 0; if (id) last = id; if (wallT[i] > DB && id && !behind(id) && (tis(id) === TI.muscle || thin.has(tis(id)) || tis(id) === TI.tendon || (bones.has(tis(id)) && y < 0.05))) firm = y + dy; if (id && wallT[i] > DB && firm > 0.008 && y > firm + 0.004 && y > 0.015 && (tis(id) === TI.artery || tis(id) === TI.vein)) wallT[i] = firm + 0.0045; if (y > 0.006 && wallT[i] > DB && behind(id)) wallT[i] = firm > 0.008 ? Math.min(y, firm + 0.0045) : y; if (y < 0.05 && bones.has(tis(id)) && id) wallT[i] = wallT[i] > DB ? wallT[i] : Math.max(wallT[i], y + 0.0015); col[j] = last; }
      // no organ straight behind it (above the thymus): the wall still ends at the back of the bone. Without this the opening cut the aortic arch and the great veins in half
      if (wallT[i] > DB && firm > 0.008 && l.mesh.userData.procedure) wallT[i] = firm + 0.0045;
      // sheets of connective tissue are millimetres thin; the atlas draws the midline ones as slabs. Keep the middle, the rest is fat.
      for (let j = 0; j < BH;) { let e = j; const t = tis(col[j]); while (e < BH && tis(col[e]) === t) e++; if (thin.has(t) && (e - j) * dy > 0.0035) { const m = (j + e) / 2, k = 0.0013 / dy; for (let r = j; r < e; r++) if (Math.abs(r + 0.5 - m) > k) col[r] = fatId; } j = e; }
      raw.set(col, i * BH);
    }
    // the packing behind the opening needs no more than this and is laid while the rest of the wall is painted: seen empty for half a second, a chest looked hollow
    const even = (src: Float32Array, R: number) => src.map((_, i) => { const a: number[] = []; for (let k = -R; k <= R; k++) a.push(src[Math.max(0, Math.min(BW - 1, i + k))]); a.sort((x, y) => x - y); return a[Math.floor(R * 0.8)]; }), soft2 = (a: Float32Array, R: number) => a.map((_, i) => { let s = 0, w = 0; for (let k = -R; k <= R; k++) { const j = Math.max(0, Math.min(BW - 1, i + k)), g = Math.exp(-3 * (k / R) ** 2); s += a[j] * g; w += g; } return s / w; });
    const RW = Math.max(2, Math.round(0.006 / l.L * BW)), wt = soft2(even(wallT, 2 * RW), 4 * RW); for (let i = 0; i < 48; i++) l.wall[i] = wt[Math.min(BW - 1, Math.floor(i / Math.max(1, l.pts.length - 1) * BW))];
    l.thick = labelsReady(); this.dropBed(l); yield;
    // 2 mm voxels alternate from column to column: every cell takes what most of its surroundings are
    const ru = Math.max(2, Math.round(0.0026 / (l.L / BW))), rd = Math.max(2, Math.round(0.0022 / dy)), su = Math.max(1, ru >> 1), sd = Math.max(1, rd >> 1);
    const vi = new Int32Array(25), vw = new Float32Array(25), off: number[][] = []; for (let a = -ru; a <= ru; a += su) for (let b = -rd; b <= rd; b += sd) off.push([a, b, 1.2 - 0.5 * (Math.abs(a) / ru + Math.abs(b) / rd)]);
    for (let i = 0; i < BW; i++) { if (i % 16 === 15) yield; for (let j = 0; j < BH; j++) { let k = 0, top = 0; for (const [a, b, w] of off) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= BW || y >= BH) continue; const id = raw[x * BH + y]; let q = 0; while (q < k && vi[q] !== id) q++; if (q === k) { if (k > 23) continue; vi[k] = id; vw[k++] = 0; } vw[q] += w; if (vw[q] > vw[top]) top = q; } even0[i * BH + j] = vi[top]; } }
    for (let i = 0; i < BW; i++) { let top = -1; for (let j = 0; j < BH; j++) { const k = i * BH + j, t = tis(even0[k]); if (top < 0) { if (t === TI.muscle) top = j; } else if ((j - top) * dy > 0.007) break; else if (thin.has(t)) even0[k] = even0[i * BH + top]; } }
    yield; { const seen = new Uint8Array(BW * BH), cell = (l.L * 1000 / BW) * (dy * 1000), keep = new Set([TI.artery, TI.vein, TI.nerve, TI.lymph]); const todo: number[] = [];
      for (let k0 = 0; k0 < seen.length; k0++) { if (seen[k0]) continue; const t = tis(even0[k0]), part = [k0], round = new Map<number, number>(); seen[k0] = 1; todo.push(k0); while (todo.length) { const k = todo.pop()!, i = Math.floor(k / BH), j = k % BH; for (const [x, y] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) { if (x < 0 || y < 0 || x >= BW || y >= BH) continue; const q = x * BH + y; if (tis(even0[q]) === t) { if (!seen[q]) { seen[q] = 1; part.push(q); todo.push(q); } } else round.set(even0[q], (round.get(even0[q]) ?? 0) + 1); } }
        const between = /thoracotomy|y_incision/.test(l.mesh.userData.procedure ?? ''), sawn = !between && (!!l.mesh.userData.saw || /sternotomy|craniotomy|amputation|osteotomy/.test(l.mesh.userData.procedure ?? '')); if (part.length * cell < (between && (bones.has(t) || t === TI.cartilage) ? 420 : t === TI.tendon || thin.has(t) || bones.has(t) ? 60 : t === TI.muscle && l.mesh.userData.procedure === 'laparotomy' ? 130 : 9) && !keep.has(t) && !(bones.has(t) && sawn) && round.size) { let best = 0, n = 0; for (const [id, c] of round) if (c > n) { n = c; best = id; } for (const k of part) even0[k] = best; } } }      // a 2 mm voxel or two of tendon amid muscle would look like a staple, and the tip of an inner tendon or a scrap of fascia like a splash of paint
    yield; layBands(raw, even0, BW, BH, dy, l.L / BW, (id) => (A?.byId(id)?.key === 'linea_alba' ? 0.0024 : 0), (id) => soft.has(tis(id)) || thin.has(tis(id)));
    for (let i = 0; i < BW; i++) { const col = even0.subarray(i * BH, i * BH + BH); let b = -1;
      for (let j = 0; j < BH; j++) { const id = col[j], y = (j + 0.5) * dy, tt = A?.byId(id)?.tissue; ids[j * BW + i] = id; if (b < 0 && y > 0.0012 && id && !soft.has(tis(id)) && tt !== 'vein' && tt !== 'nerve' && tt !== 'artery' && tt !== 'lymph') b = y; } border[i] = b < 0 ? DB * 1.02 : b;
    }
    // bone: a smooth share instead of steps, so the sawn edge runs clean and its hard shell has an even thickness; the cell itself keeps what lies beside the bone
    const own = (i: number, j: number) => ids[j * BW + i], share = new Float32Array(BW * BH), tmp = new Float32Array(BW * BH); let anyBone = false; for (let i = 0; i < BW; i++) for (let j = 0; j < BH; j++) if (bones.has(tis(own(i, j)))) { share[j * BW + i] = 1; anyBone = true; }
    if (anyBone) {
      let open = new Uint8Array(BW * BH); for (let k = 0; k < open.length; k++) open[k] = share[k] ? 1 : 0;
      for (let pass = 0; pass < 10; pass++) { const next = open.slice(); for (let j = 0; j < BH; j++) for (let i = 0; i < BW; i++) { const k = j * BW + i; if (!open[k]) continue; const q = j && !open[k - BW] ? k - BW : i && !open[k - 1] ? k - 1 : i < BW - 1 && !open[k + 1] ? k + 1 : j < BH - 1 && !open[k + BW] ? k + BW : -1; if (q >= 0) { ids[k] = ids[q]; next[k] = 0; } } open = next; }
      for (let k = 0; k < open.length; k++) if (open[k]) ids[k] = fatId;
      const blur = (src: Float32Array, dst: Float32Array, cell: number, along: boolean) => { const R = Math.max(1, Math.min(14, Math.ceil(0.0030 / cell))), g = Array.from({ length: 2 * R + 1 }, (_, k) => Math.exp(-0.5 * (((k - R) * cell) / 0.0012) ** 2)), G0 = g.reduce((a, b) => a + b, 0); for (let j = 0; j < BH; j++) for (let i = 0; i < BW; i++) { let v = 0; for (let k = -R; k <= R; k++) v += g[k + R] * src[along ? j * BW + Math.max(0, Math.min(BW - 1, i + k)) : Math.max(0, Math.min(BH - 1, j + k)) * BW + i]; dst[j * BW + i] = v / G0; } };
      if (l.mesh.userData.procedure === 'fasciotomy') share.fill(0);      // it opens the muscle's sheath and stays clear of the bone; where the floor just touched it, it showed as white specks
      yield; blur(share, tmp, l.L / BW, true); yield; blur(tmp, share, dy, false);
    }
    // 2 mm voxels give a staircase: smooth it along the cut
    const R = Math.max(2, Math.round(0.006 / l.L * BW)), sm = border.map((_, i) => { let s = 0, w = 0; for (let k = -R; k <= R; k++) { const j = i + k; if (j < 0 || j >= BW) continue; const g = Math.exp(-3 * (k / R) ** 2); s += border[j] * g; w += g; } return s / w; });
    yield; const fine = finer(ids, BW, BH); yield;
    for (let i = 0; i < FW; i++) { if (i % 64 === 63) yield; const q = this.at(l, (i + 0.5) / FW), y = q.p.y, trunk = Math.abs(q.p.x) < 0.19 && y > 0.85 && y < 1.45, derm = y > 1.5 ? 0.0012 : trunk ? (q.p.z < -0.01 ? 0.0023 : 0.0017) : 0.0012; const c0 = Math.max(0, Math.min(BW - 1, (i + 0.5) / 2 - 0.5)), ci = Math.min(BW - 2, Math.floor(c0)), cf = c0 - ci, sz = sm[ci] * (1 - cf) + sm[ci + 1] * cf, wz = derm + Math.min(9000, Math.round((wt[ci] * (1 - cf) + wt[ci + 1] * cf) * 1e4));
      for (let j = 0; j < FH; j++) { const k = o + (j * FW + i) * 4, id = fine[j * FW + i], r0 = Math.max(0, Math.min(BH - 1, (j + 0.5) / 2 - 0.5)), ri = Math.min(BH - 2, Math.floor(r0)), rf = r0 - ri, at = ri * BW + ci; d[k] = id; d[k + 1] = tis(id) + Math.min(0.99, (share[at] * (1 - cf) + share[at + 1] * cf) * (1 - rf) + (share[at + BW] * (1 - cf) + share[at + BW + 1] * cf) * rf); d[k + 2] = sz; d[k + 3] = wz; } }
    l.DB = DB; bake.needsUpdate = true; l.baked = labelsReady();
    // raw surfaces ooze from many small vessels: dermis and muscle most, fat least
    const rnd = (a: number, b: number) => { const s = Math.sin(a * 127.1 + b * 311.7 + l.w.id * 17.3) * 43758.5453; return s - Math.floor(s); }; let sum = 0;
    for (let s = 0; s < 2; s++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const y = (j + 0.5) / NY * l.D, t = Math.floor(d[o + (Math.floor(Math.min(0.999, y / DB) * FH) * FW + Math.floor((i + 0.5) / NX * FW)) * 4 + 1]), base = y < 0.0018 ? 3 : t === TI.muscle ? 2 : t === TI.fat ? 0.8 : 1.2, r = rnd(i + s * 400, j); const v = base * (0.01 + 14 * Math.pow(r, 34)); l.ooze[(s * NY + j) * NX + i] = v; sum += v; }
    for (let i = 0; i < l.ooze.length; i++) l.ooze[i] /= sum;
  }
  private worldOf(p: THREE.Vector3) { const b = this.ctx.services.body, q = b ? b.restToWorld([p.x, p.y, p.z]) : [p.x, p.y, p.z]; return new V3(q[0], q[1], q[2]); }
  /** gravity as seen in rest space at p */
  private down(p: THREE.Vector3) { if (!this.ctx.services.body) return new V3(0, -1, 0); const o = this.worldOf(p), e = 0.01, r = new V3(); r.x = -(this.worldOf(p.clone().setX(p.x + e)).y - o.y); r.y = -(this.worldOf(p.clone().setY(p.y + e)).y - o.y); r.z = -(this.worldOf(p.clone().setZ(p.z + e)).y - o.y); return r.lengthSq() > 1e-9 ? r.normalize() : new V3(0, -1, 0); }

  /** Where the opening of the running operation is, for the light in it (lamp.ts). Three cuts of one operation count as one opening. */
  private theatre(dt: number) {
    const ops = this.live.filter((l) => l.mesh.parent && l.pts.length > 1 && (l.mesh.userData.aperture ?? 0) > 0.01), open = ops.length ? Math.max(...ops.map((l) => (l.mesh.userData.aperture ?? 0) / 0.72)) : 0, want = ops.length && covered.value > 0.5 && !this.ctx.scene.userData.sections?.active ? Math.min(1, open * 1.6) : 0, k = Math.min(1, dt * 6);
    OP.on.value += (want - OP.on.value) * k; if (OP.on.value < 0.002) OP.on.value = 0; const chest = ops.some((l) => l.mesh.userData.procedure === 'sternotomy'); W.sac.value += ((chest ? 1 : 0) - W.sac.value) * k; if (!chest && W.sac.value < 0.01) W.sac.value = 0; if (!ops.length) return;
    const c = new V3(), n = new V3(), e = new V3(); let half = 0, len = 0, m = 0; for (const l of ops) for (let i = 0; i < l.pts.length; i++) { c.add(l.pts[i]); n.sub(l.nrm[i]); m++; } c.multiplyScalar(1 / m); n.normalize(); const l0 = ops.length === 1 ? ops[0] : null; if (l0) e.copy(l0.pts[l0.pts.length - 1]).sub(l0.pts[0]); else e.set(0, 1, 0);
    e.addScaledVector(n, -e.dot(n)).normalize(); const x = new V3().crossVectors(n, e), r = new V3(); for (const l of ops) for (let i = 0; i < l.pts.length; i++) { r.copy(l.pts[i]).sub(c); half = Math.max(half, l.half[i] + Math.abs(r.dot(x)) * (l0 ? 0.6 : 0.85)); len = Math.max(len, Math.abs(r.dot(e))); }
    OP.c.value.copy(c); OP.n.value.copy(n); OP.e.value.copy(e); OP.a.value = Math.max(0.006, half); OP.b.value = Math.max(0.01, len); const o = this.worldOf(c), w = this.worldOf(c.clone().addScaledVector(n, 0.02)).sub(o).normalize(); OP.to.value.copy(w).add(r.set(-0.22, 0.38, 0)).normalize();
  }
  update(dt: number, t: number) {
    if (OP.on.value > 0 || W.sac.value > 0 || this.live.length) this.safe(() => this.theatre(dt));
    const t0 = performance.now(); if (this.bakes.size) this.safe(() => this.bakeOn(dt)); this.spent = performance.now() - t0;
    count.value = this.live.length ? Math.max(...this.live.map((l) => l.slot)) + 1 : 0; if (!this.live.length) return; const A0 = this.ctx.services.anatomy, sk0 = A0?.byKey('skin')?.id; covered.value = A0 && sk0 && A0.state.get(sk0).opacity > 0.98 ? 1 : 0; this.t = t; this.acc += Math.min(dt, 0.05); this.tick++;
    const step = this.acc >= 1 / 32 ? this.acc : 0; if (step) this.acc = 0;
    const c = cav.image.data as unknown as Float32Array;
    for (const l of this.live) this.safe(() => {
      if (!l.mesh.parent) return; if (l.mesh.material !== this.wall) l.mesh.material = this.wall!; if (!l.pts.length || l.mesh.geometry !== l.geo) this.shape(l);
      const src = l.mesh.userData.cavity as Float32Array; if (!src) return; const n = src.length / 8, o = l.slot * CW * 4, lo = [9, 9, 9], hi = [-9, -9, -9]; c.set(src, o);
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const a = src[i * 8 + k], b = a + src[i * 8 + 4 + k] * Math.max(src[i * 8 + 7], (l.mesh.userData.stage ?? 0) > 0.6 ? 0.16 : l.mesh.userData.saw ? 0.07 : 0), r = src[i * 8 + 3] + 0.003; lo[k] = Math.min(lo[k], a - r, b - r); hi[k] = Math.max(hi[k], a + r, b + r); }
      c.set([...lo, n, ...hi, l.mesh.userData.aperture ?? 0, 1, l.mesh.userData.saw || l.mesh.userData.procedure === 'fasciotomy' ? 1 : 0, l.L, l.D, l.DB, (l.mesh.userData.stage ?? 0) > (l.mesh.userData.procedure === 'laparotomy' ? 0.65 : 0.82) ? (l.mesh.userData.procedure === 'laparotomy' && l.mesh.userData.stage > 0.92 ? 2 : 1) : 0, l.g.u, l.g.d], o + HD * 4); for (let i = 0; i < 48; i++) c[o + (96 + i) * 4] = l.wall[i]; l.age += dt;
      if (step) this.flow(l, step); if (this.tick % 20 === l.slot || l.packing || l.bed === undefined && l.thick && ((l.mesh.userData.aperture ?? 0) > 0.01 || l.mesh.userData.procedure)) this.bed(l, dt);
    });
    cav.needsUpdate = true; if (step) film.needsUpdate = true;
  }
  /** An opened chest or belly gets its packing of fat; it follows what the atlas shows, and is never seen through transparent skin or in a section. */
  private bed(l: Live, dt: number) {
    const A = this.ctx.services.anatomy, wide = (l.mesh.userData.aperture ?? 0) > 0.01, open = (wide || !!l.mesh.userData.procedure) && l.thick && l.pts.length > 1;      // an operation gets it before the lips part
    if (!A || !open) { if (l.bed) l.bed.mesh.visible = false; return; }
    // the old packing stays in view until the new one is ready: other organs shown, or a longer cut
    if (!l.packing && (l.bed === undefined || l.bed && (l.bed.seen !== seenKey(this.ctx, l.bed.ids) || Math.abs(l.bed.L - l.L) > 0.006))) l.packing = buildBed(this.ctx, l.mesh, l.cols, l.rows, (f) => this.at(l, f), l.L, (f) => l.wall[Math.round(f * (l.pts.length - 1))]);
    if (l.packing) { const t = performance.now(); let r = l.packing.next(); const may = dt > 0.03 ? (l.age > 0.5 ? 24 : 12) : Math.max(1, Math.min(5, 11 - this.spent)); while (!r.done && performance.now() - t < may) r = l.packing.next(); if (r.done) { this.dropBed(l); l.bed = r.value; if (l.bed) this.ctx.scene.add(l.bed.mesh); } }
    const skin = A.byKey('skin')?.id; let inner = false; for (const o of this.ctx.scene.children) if (o.visible && o.name.startsWith('inner-wound-')) { inner = true; break; }      // an organ that is itself cut open must not show the packing through its floor
    if (l.bed) l.bed.mesh.visible = wide && !inner && !this.ctx.scene.userData.sections?.active && (!skin || A.state.get(skin).opacity > 0.9);
  }
  private dropBed(l: Live) { if (l.bed) { l.bed.mesh.removeFromParent(); l.bed.mesh.geometry.dispose(); if (l.bed.mesh.skeleton !== l.mesh.skeleton) l.bed.mesh.skeleton.dispose(); } l.bed = undefined; l.packing = undefined; }
  private flow(l: Live, dt: number) {
    const { h, clot, art, pool } = l, cavity = (l.mesh.userData.aperture ?? 0) > 0.01 /* the surgeon seals the vessels of the wall and keeps the field dry */, ph = this.ctx.services.physio?.state, Q = Math.max(0, l.w.bleedMlMin) * 1000 / 60, dx = l.L * 1000 / NX, dy = l.D * 1000 / NY, area = dx * dy;      // mm
    if (this.tick % 12 === 0 || !l.age) { const m = this.at(l, 0.5), g = this.down(m.p), e = this.at(l, 0.55).p.sub(this.at(l, 0.45).p).normalize(); l.g3 = g; l.g = { u: g.dot(e), d: g.dot(m.n), a: g.dot(new V3().crossVectors(e, m.n).normalize()) }; }
    // sources
    const beat = ph ? Math.exp(-(((ph.heart.phase - 0.32 + 1.5) % 1 - 0.5) ** 2) * 30) : 0.5, B = (l.mesh.userData.bleeders ?? []) as { p: any; mlMin: number; arterial: boolean }[]; let named = 0;
    const put = (i: number, v: number, a: number) => { const old = h[i]; h[i] += v / area; const f = v / area / Math.max(h[i], 1e-6); art[i] += (a - art[i]) * f; clot[i] *= 1 - f; void old; };
    const cf = l.mesh.userData.cutFraction, done = Number.isFinite(cf) ? Math.max(0, Math.min(1, cf)) : 1, last = done >= 1 ? NX : Math.floor(done * NX);      // columns the blade has passed
    if (Q > 0 && last > 0) {
      for (const b of B) { if (!(b.mlMin > 0)) continue; const p = Array.isArray(b.p) ? new V3(...(b.p as [number, number, number])) : new V3(b.p.x, b.p.y, b.p.z); let bi = 0, bd = 1e9; l.pts.forEach((q, i) => { const e = q.clone().sub(p), y = -e.dot(l.nrm[i]), r = e.addScaledVector(l.nrm[i], y).lengthSq(); if (r < bd) { bd = r; bi = i; } });
        const y = Math.max(0, Math.min(1, p.clone().sub(l.pts[bi]).dot(l.nrm[bi]) / l.D)), q = b.mlMin * 1000 / 60 * dt * (b.arterial ? 0.35 + 2.4 * beat : 1) * (cavity ? Math.min(1, 400 / Q) : 1); named += b.mlMin * 1000 / 60; const ci = Math.min(NX - 2, Math.max(1, Math.floor(bi / (l.pts.length - 1) * NX))), cj = Math.min(NY - 1, Math.floor(y * NY)); if (ci >= last) continue;
        for (let s = 0; s < 2; s++) for (let e = -1; e <= 1; e++) put((s * NY + cj) * NX + ci + e, q / 6, b.arterial ? 1 : 0.15); }
      const o = Math.min(cavity ? 150 : Infinity, Math.max(0, Q - named)) * dt;
       for (let i = 0; i < h.length; i++) if (l.ooze[i] > 0 && i % NX < last) put(i, o * l.ooze[i] / Math.max(done, 0.05), 0.4);
    }
    // thin-film flow: speed goes with thickness squared, clots stand still
    const up = l.g.d < 0.3 ? l.g.d - 0.35 : l.g.d, ts = (ph?.timeScale ?? 1), sub = 2, dts = dt / sub;
    for (let r = 0; r < sub; r++) for (let s = 0; s < 2; s++) {
      const O = s * NY * NX, vj0 = up > 0 ? NY - 1 : 0, dj = up > 0 ? -1 : 1, vi0 = l.g.u > 0 ? NX - 1 : 0, di = l.g.u > 0 ? -1 : 1;
      for (let b = 0; b < NY; b++) for (let a = 0; a < NX; a++) {
        const j = vj0 + dj * b, i = vi0 + di * a, k = O + j * NX + i, m = h[k] - 0.012; if (m <= 0) continue; const v = 870 * h[k] * h[k] * (1 - clot[k]) ** 2 * dts, fy = Math.min(0.45, v * Math.abs(up) / dy) * m, fx = Math.min(0.45, v * Math.abs(l.g.u) / dx) * m;
        if (fy > 0) { h[k] -= fy; const nj = j - dj; if (nj >= NY) pool[i] += fy * area; else if (nj < 0) l.lip[s * NX + i] += fy * area; else { const q = O + nj * NX + i, f = fy / (h[q] + fy); h[q] += fy; art[q] += (art[k] - art[q]) * f; clot[q] += (clot[k] - clot[q]) * f; } }
        if (fx > 0) { h[k] -= fx; const ni = i - di; if (ni >= NX || ni < 0) l.lip[s * NX + i] += fx * area; else { const q = O + j * NX + ni, f = fx / (h[q] + fx); h[q] += fx; art[q] += (art[k] - art[q]) * f; clot[q] += (clot[k] - clot[q]) * f; } }
        if (h[k] > 0.9) { const e = (h[k] - 0.9) * area; h[k] = 0.9; if (up > 0) pool[i] += e; else l.lip[s * NX + i] += e; }
      }
    }
    // surface tension levels thick films along the flow and across it
    const side = Math.abs(l.g.u) / dx > Math.abs(up) / dy;      // it runs along the cut
    for (let s = 0; s < 2; s++) for (let j = 0; j < NY - 1; j++) for (let i = 0; i < NX - 1; i++) { const k = (s * NY + j) * NX + i; for (const q of [k + 1, k + NX]) { const a = h[k], b = h[q], g = Math.min(0.22, Math.max(a, b) * 0.9) * (a - b) * ((q === k + 1) !== side ? 0.35 : 1); if (Math.max(a, b) > 0.03) { h[k] -= g; h[q] += g; } } }
    for (let s = 0; s < 2; s++) for (let j = side ? 1 : 0; j < (side ? NY - 1 : NY); j++) for (let i = 1; i < NX - 1; i++) { const k = (s * NY + j) * NX + i, v = h[k], n = side ? NX : 1; if (v < 0.014 || v > 0.25) continue; const a = h[k - n], b = h[k + n], q = a > b ? k - n : k + n; if (h[q] <= v || h[q] > 0.7) continue; const m = (v - 0.012) * Math.min(0.5, 5 * dt); h[k] -= m; const f = m / (h[q] + m); h[q] += m; art[q] += (art[k] - art[q]) * f; clot[q] += (clot[k] - clot[q]) * f; }
    if (cavity) { pool.fill(0); l.lip.fill(0); const k = Math.min(1, dt * 2); for (let i = 0; i < h.length; i++) if (h[i] > 0.015) h[i] -= (h[i] - 0.015) * k; }      // suction and swabs
    // pool: a liquid stands level with the ground, not with the skin. It fills the trough up to the lower lip and then runs over it
    const S = l.surface, tr = l.tr; if (!cavity) this.troughs(l); let wetted = false; for (let i = 0; i < NX; i++) if (pool[i] > 0.01) { wetted = true; break; }
    const cap = l.cap; if (wetted) {
      for (let i = 0; i < NX; i++) if (pool[i] > cap[i]) { let e = pool[i] - cap[i], j = i; pool[i] = cap[i]; for (let n = 0; n < NX && cap[NX + j] >= 0; n++) { j = cap[NX + j]; const f = Math.min(e, Math.max(0, cap[j] - pool[j])); pool[j] += f; e -= f; } const o = j * RN * 7; l.lip[(tr[o + 2] > tr[o + (RN - 1) * 7 + 2] ? 0 : 1) * NX + j] += e; }      // what has no room runs on along the cut, or over the lip
      for (let i = 0; i < NX; i++) {
        const o = i * RN * 7, top = Math.max(tr[o + 2], tr[o + (RN - 1) * 7 + 2]); let deep = top; for (let k = 0; k < RN; k++) deep = Math.max(deep, tr[o + k * 7 + 2]); if (pool[i] < 0.01) { S[i] = deep; l.show[i] = 0; continue; }
        let a = top, b = deep + 1e-6; for (let k = 0; k < 10; k++) { const m = (a + b) / 2; this.held(l, i, m) * dx > pool[i] ? (a = m) : (b = m); } S[i] = (a + b) / 2; l.show[i] = Math.min((deep - S[i]) / 0.0003, pool[i] / dx / 0.6);
      }
      for (let r = 0; r < 4; r++) for (let i = 0; i < NX - 1; i++) { let f = Math.max(-0.2 * pool[i + 1], Math.min(0.2 * pool[i], (S[i + 1] - S[i]) * 250)); if (f > 0) f = Math.min(f, Math.max(0, cap[i + 1] - pool[i + 1])); else f = -Math.min(-f, Math.max(0, cap[i] - pool[i])); pool[i] -= f; pool[i + 1] += f; }
    }
    // ageing: a still film clots in minutes (body time)
    const F = film.image.data as unknown as Uint16Array, H = THREE.DataUtils.toHalfFloat, o = l.slot * NX * NY * 2 * 4; let vol = 0;
    for (let i = 0; i < h.length; i++) { if (h[i] > 0.004) clot[i] = Math.min(1, clot[i] + dt * ts / 330); vol += h[i]; F[o + i * 4] = H(h[i]); F[o + i * 4 + 1] = H(clot[i]); F[o + i * 4 + 2] = H(art[i]); F[o + i * 4 + 3] = H(l.sub[i % NX + (i >= NX * NY ? NX : 0)]); }
    this.poolMesh(l); this.spill(l, dt);
  }
  /** The trough at every place along the cut, from lip A down to the bottom and up to lip B, taken from the wall as it stands now: [across, deep, metres down along gravity, rest x, y, z, relative depth] */
  private troughs(l: Live) {
    const W0 = l.mesh.geometry, P = W0.attributes.position as any, uv = W0.attributes.uv, g = l.g3 ?? new V3(0, -1, 0), key = `${P.version ?? P.data?.version}|${W0.uuid}|${g.x.toFixed(3)},${g.y.toFixed(3)},${g.z.toFixed(3)}`; if (key === l.trSeen || !l.rows) return; l.trSeen = key;
    const p = new V3(), q = new V3(), ac = new V3(), tr = l.tr, R = l.rows, C = l.cols;
    for (let i = 0; i < NX; i++) {
      const m = this.at(l, (i + 0.5) / NX), e = this.at(l, Math.min(1, (i + 3) / NX)).p.sub(this.at(l, Math.max(0, (i - 2) / NX)).p).normalize(), cf = (i + 0.5) / NX * (C - 1), c0 = Math.min(C - 2, Math.floor(cf)), ct = cf - c0; ac.crossVectors(e, m.n).normalize();
      for (let k = 0; k < RN; k++) {
        const side = k <= RK ? 0 : 1, h = ((side ? 2 * RK - k : k) / RK) ** 1.5, b = (side * C + c0) * R, full = uv.getY(b + R - 1) || 1; let r = 0; while (r < R - 2 && uv.getY(b + r + 1) / full < h) r++;
        const y0 = uv.getY(b + r) / full, y1 = uv.getY(b + r + 1) / full, t = Math.max(0, Math.min(1, (h - y0) / Math.max(1e-6, y1 - y0))), o = (i * RN + k) * 7;
        p.set(0, 0, 0); for (const [v, w] of [[b + r, (1 - t) * (1 - ct)], [b + r + 1, t * (1 - ct)], [b + R + r, (1 - t) * ct], [b + R + r + 1, t * ct]] as const) p.addScaledVector(q.fromBufferAttribute(P, v), w);
        tr[o + 2] = p.dot(g); tr[o + 3] = p.x; tr[o + 4] = p.y; tr[o + 5] = p.z; tr[o + 6] = h; p.sub(m.p); tr[o] = p.dot(ac); tr[o + 1] = p.dot(m.n); l.trv[i * RN + k] = b + r + (ct > 0.5 ? R : 0);
      }
    }
    // height to which every place can fill: its own lower lip, or less where the way along the cut leads to a lower gap (metres above the ground, F = max(bed, min(lip, neighbours)))
    const lip = new Float32Array(NX), bed = new Float32Array(NX), F = new Float32Array(NX), to = new Int16Array(NX).fill(-1), dx = l.L * 1000 / NX; for (let i = 0; i < NX; i++) { const o = i * RN * 7; lip[i] = -Math.max(tr[o + 2], tr[o + (RN - 1) * 7 + 2]); let d = -1e9; for (let k = 0; k < RN; k++) d = Math.max(d, tr[o + k * 7 + 2]); bed[i] = -d; F[i] = Math.max(bed[i], lip[i]); }
    for (let r = 0, ch = true; r < 12 && ch; r++) { ch = false; for (let b = 0; b < 2 * NX; b++) { const i = b < NX ? b : 2 * NX - 1 - b, x = i ? F[i - 1] : 9, y = i < NX - 1 ? F[i + 1] : 9, m = Math.max(bed[i], Math.min(F[i], x, y)); if (m < F[i] - 1e-7) { F[i] = m; to[i] = x < y ? i - 1 : i + 1; ch = true; } } }
    for (let i = 0; i < NX; i++) { l.cap[i] = this.held(l, i, -F[i]) * dx * 0.97; l.cap[NX + i] = to[i]; }      // and the neighbour it drains to, -1 = over the lip here
  }
  /** cross-section in mm2 at column i that lies lower than the level c */
  private held(l: Live, i: number, c: number) {
    const T0 = l.tr, o = i * RN * 7; let area = 0, fx = 0, fy = 0, px = 0, py = 0, any = false; const add = (x: number, y: number) => { if (any) area += px * y - x * py; else { fx = x; fy = y; any = true; } px = x; py = y; };
    for (let k = 0; k < RN; k++) { const a = o + k * 7, b = o + ((k + 1) % RN) * 7, f0 = T0[a + 2] - c, f1 = T0[b + 2] - c; if (f0 >= 0) add(T0[a], T0[a + 1]); if (f0 >= 0 !== f1 >= 0) { const t = f0 / (f0 - f1); add(T0[a] + (T0[b] - T0[a]) * t, T0[a + 1] + (T0[b + 1] - T0[a + 1]) * t); } } if (any) area += px * fy - fx * py; return Math.abs(area) * 0.5e6;
  }
  private poolMesh(l: Live) {
    const g = l.surf.geometry, W0 = l.mesh.geometry, { pool, surface: S, sub, tr } = l; sub.fill(1); let some = false; const seen = new Uint8Array(NX); for (let i = 0; i < NX;) { let e = i, m = 0; while (e < NX && l.show[e] > 0.5) m = Math.max(m, l.show[e++]); if (e - i >= 4 && m > 1) { seen.fill(1, i, e); some = true; } i = Math.max(e, i + 1); } l.surf.visible = some && !!l.rows && !!l.trSeen; if (!l.surf.visible) return;
    const pos = g.attributes.position, nr = g.attributes.normal, bl = g.attributes.aBlood, A = new V3(), B = new V3(), Q = new V3(), up = (l.g3 ?? new V3(0, -1, 0)).clone().negate();
    const even = (i: number) => { let s = 0, w = 0; for (let k = -6; k <= 6; k++) { const j = i + k; if (j < 0 || j >= NX || !seen[j]) continue; const g = 7 - Math.abs(k); s += S[j] * g; w += g; } return w ? s / w : S[i]; };      // a liquid has no creases
    const on = (i: number, x: number, out: THREE.Vector3) => { const k = Math.min(RN - 2, Math.floor(x)), t = x - k, o = (i * RN + k) * 7; out.set(tr[o + 3] + (tr[o + 10] - tr[o + 3]) * t, tr[o + 4] + (tr[o + 11] - tr[o + 4]) * t, tr[o + 5] + (tr[o + 12] - tr[o + 5]) * t); return tr[o + 6] + (tr[o + 13] - tr[o + 6]) * t; };
    for (let i = 0; i < NX; i++) {
      const o = i * RN * 7, lv = Math.max(tr[o + 2], tr[o + (RN - 1) * 7 + 2], even(i)) - 1e-6; let first = -1, last = -1;
      if (seen[i]) for (let k = 0; k < RN - 1; k++) { const a = tr[o + k * 7 + 2] - lv, b = tr[o + k * 7 + 9] - lv; if (a >= 0 !== b >= 0) { const x = k + a / (a - b); if (first < 0) first = x; last = x; } }
      if (first >= 0) { if (tr[o + 2] >= lv) first = 0; if (tr[o + (RN - 1) * 7 + 2] >= lv) last = RN - 1; } const wet = first >= 0 && last > first + 1e-3, a = wet ? first : RK, b = wet ? last : RK, ha = on(i, a, A), hb = on(i, b, B);
      if (wet) { if (a <= RK) sub[i] = ha; if (b >= RK) sub[NX + i] = hb; }
      const v = l.trv[i * RN + Math.round(a)], w = A.distanceTo(B) || 1, k0 = Math.floor(a), k1 = Math.min(RN - 1, Math.ceil(b)), xa = tr[o + k0 * 7] + (tr[o + Math.min(RN - 1, k0 + 1) * 7] - tr[o + k0 * 7]) * (a - k0), xb = b >= RN - 1 ? tr[o + (RN - 1) * 7] : tr[o + Math.floor(b) * 7] + (tr[o + Math.floor(b) * 7 + 7] - tr[o + Math.floor(b) * 7]) * (b - Math.floor(b));
      const deepAt = (x: number) => { const y = xa + (xb - xa) * x; let best = 0; for (let k = k0; k < k1; k++) { const p = tr[o + k * 7], q = tr[o + k * 7 + 7]; if ((y - p) * (y - q) <= 0 && p !== q) best = Math.max(best, tr[o + k * 7 + 2] + (tr[o + k * 7 + 9] - tr[o + k * 7 + 2]) * (y - p) / (q - p) - lv); } return best; };
      const lean = [-0.36, -0.08, -0.01, 0, 0, 0, 0.01, 0.08, 0.36], span = Math.max(w, 1e-5); for (let j = 0; j < ACROSS; j++) { const k = i * ACROSS + j, x = j / (ACROSS - 1), m = lean[j] / span; Q.copy(A).lerp(B, x); pos.setXYZ(k, Q.x, Q.y, Q.z); nr.setXYZ(k, up.x - (B.x - A.x) * m, up.y - (B.y - A.y) * m, up.z - (B.z - A.z) * m); bl.setXYZW(k, Math.min(x, 1 - x) * w, this.t - (l.w.bleedMlMin > 0.4 ? 0 : 60), 0.35, wet ? 0.55 + 0.45 * Math.min(1, deepAt(x) / 0.004) : 0); ride(g.attributes, k, W0.attributes, v); }
    }
    pos.needsUpdate = nr.needsUpdate = bl.needsUpdate = true; rode(g.attributes);
  }
  /** Blood that leaves the wound finds its way down the skin. */
  private spill(l: Live, dt: number) {
    let total = 0; for (const v of l.lip) total += v;
    if (total > 1.2 && l.runs.length < RUNS && l.age > l.next) {       // a new rivulet starts where most has gathered, away from the others
      const S = new Float32Array(NX * 2); for (let s = 0; s < 2; s++) for (let i = 0; i < NX; i++) for (let k = -6; k <= 6; k++) if (i + k >= 0 && i + k < NX) S[s * NX + i] += l.lip[s * NX + i + k] * (1 - Math.abs(k) / 8) * (0.7 + 0.6 * Math.abs(Math.sin(i * 1.7 + l.w.id)));
      for (let i = 0; i < NX * 2; i++) if (S[i] > 0 && !this.leaves(l, i)) S[i] = 0;
      { const H = this.gape(l), ok = (i: number) => this.at(l, (i + 0.5) / NX).half > Math.max(0.0004, 0.42 * H); let a = 0, b = NX - 1; while (a < b && !ok(a)) a++; while (b > a && !ok(b)) b--; if (b - a > 4) for (const o of [0, NX]) for (let i = 0; i < NX; i++) { const t = i < a ? a : i > b ? b : i; if (t !== i) { if (this.leaves(l, o + t)) S[o + t] = Math.max(S[o + t], S[o + i]); S[o + i] = 0; } } }      // towards its ends the skin is still closed over the cut
      for (const r of l.runs) { const f = Math.floor(r.phase); for (let k = -14; k <= 14; k++) { const i = f % NX + k; if (i >= 0 && i < NX) S[Math.floor(f / NX) * NX + i] *= 0.05; } } let b = 0; S.forEach((v, i) => { if (v > S[b]) b = i; });
      if (S[b] > 1.0) { const f = (b % NX + 0.5) / NX, q = this.at(l, f), o = this.nearest(l, q.p.x, q.p.y, q.p.z), out = new V3(o.ax, o.ay, o.az).multiplyScalar(this.lipSide(b)); this.skin(); const p = q.p.clone().addScaledVector(out, 0.0004), g = this.down(p); g.addScaledVector(q.n, -g.dot(q.n)).normalize(); l.runs.push({ p, dir: g.multiplyScalar(3).add(out).normalize(), rows: 0, vol: 0, rate: 0, art: 0.5, phase: b, done: false, head: 0, path: [], th: new Float32Array(ROWS), flow: 0, width: 0.00105 + 0.0009 * Math.abs(Math.sin(b * 7.7)) }); l.next = l.age + 0.7; }
    }
    if (l.runs.length) { for (let i = 0; i < l.lip.length; i++) { if (l.lip[i] <= 0) continue; let b: Run | undefined, bd = 1e9; for (const r of l.runs) { if (r.dead) continue; const d = Math.abs((r.phase % NX) - (i % NX)) + ((r.phase >= NX) === (i >= NX) ? 0 : 60); if (d < bd) { bd = d; b = r; } } if (!b) break; while (b.into) b = b.into; b.vol += l.lip[i]; l.lip[i] = 0; } l.runs.forEach((r, i) => this.advance(l, r, i, dt)); if (this.tick % 6 === 0) this.anchor(l); }
  }
  /** nearest place on the cut line of the uncut skin: distance, signed distance across, half gape there, whether it is abreast of the cut (not beyond an end) */
  private near = { dist: 1, d: 0, half: 0, abreast: false, ax: 0, ay: 0, az: 0, nx: 0, ny: 0, nz: 0 };
  private nearest(l: Live, x: number, y: number, z: number) {
    const o = this.near, { P, N: NN, A: AA, H: HH } = l.line, n = P.length; let best = 1e9, bi = 0, bt = 0;
    for (let i = 0; i < n - 1; i++) { const a = P[i], b = P[i + 1], ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z, qx = x - a.x, qy = y - a.y, qz = z - a.z, t = Math.max(0, Math.min(1, (qx * ex + qy * ey + qz * ez) / Math.max(1e-12, ex * ex + ey * ey + ez * ez))), rx = qx - ex * t, ry = qy - ey * t, rz = qz - ez * t, r = rx * rx + ry * ry + rz * rz; if (r < best) { best = r; bi = i; bt = t; } }
    const a = P[bi], b = P[bi + 1], N = NN[bi], M = NN[bi + 1], E = AA[bi], F = AA[bi + 1]; let nx = N.x + (M.x - N.x) * bt, ny = N.y + (M.y - N.y) * bt, nz = N.z + (M.z - N.z) * bt, ax = E.x + (F.x - E.x) * bt, ay = E.y + (F.y - E.y) * bt, az = E.z + (F.z - E.z) * bt; const nl = Math.hypot(nx, ny, nz) || 1, al = Math.hypot(ax, ay, az) || 1; nx /= nl; ny /= nl; nz /= nl; ax /= al; ay /= al; az /= al;
    o.dist = Math.sqrt(best); o.d = (x - a.x - (b.x - a.x) * bt) * ax + (y - a.y - (b.y - a.y) * bt) * ay + (z - a.z - (b.z - a.z) * bt) * az; o.half = HH[bi] * (1 - bt) + HH[bi + 1] * bt; o.abreast = !(bi === 0 && bt <= 0) && !(bi === n - 2 && bt >= 1); o.ax = ax; o.ay = ay; o.az = az; o.nx = nx; o.ny = ny; o.nz = nz; return o;
  }
  /** Where a point of the uncut skin lies now that the wound is spread: the same field astra-motion moves the lips and the skin around them with. `side` is the lip it belongs to. */
  private shift(l: Live, H: number, side: number, x: number, y: number, z: number, out: THREE.Vector3) {
    out.set(x, y, z); this.push(l, H, side, x, y, z, out); for (const m of this.live) if (m !== l && m.line.box.distanceToPoint(this.at0.set(x, y, z)) < 0.095) this.push(m, this.gape(m), 0, x, y, z, out); return out;
  }
  private at0 = new V3();
  private push(l: Live, H: number, side: number, x: number, y: number, z: number, out: THREE.Vector3) {
    if (H < 1e-5 || !l.line.P.length) return out; const o = this.nearest(l, x, y, z), R = Math.max(0.014, Math.min(/^(sterno|laparo)tomy$/.test(l.mesh.userData.procedure ?? '') ? 0.095 : 0.048, H * 2.15 + 0.005)), t = o.dist / R; if (t >= 1 || o.half <= 0) return out;
    const edge = t < 0.72 ? 1 - t / 0.86 : (1 - t) ** 2 / (0.28 * 1.72), s = side && o.abreast && Math.abs(o.d) < 0.0025 ? side : Math.sign(o.d) || side || 1, m = o.half * edge * s, fall = Math.exp(-Math.abs(o.d) / 0.004), up = (Math.min(0.0019, 0.21 * H) + 0.0002) * (o.half / H) * edge * fall;      // 0.2 mm more: the skin's triangles run a little above the curve
    out.x += o.ax * m + o.nx * up; out.y += o.ay * m + o.ny * up; out.z += o.az * m + o.nz * up; return out;
  }
  /** Does this trail step across another open cut between rows i-1 and i? Its blood falls in there. */
  private crosses(l: Live, ri: number, i: number) {
    if (i < 1 || this.live.length < 2) return false; const R = l.rest, side = (m: Live, k: number) => { const c = 3 * ((ri * ROWS + k) * ACROSS + 4), o = this.nearest(m, R[c], R[c + 1], R[c + 2]); return o.abreast && o.dist < 0.012 ? Math.sign(o.d) : 0; };
    for (const m of this.live) { if (m === l || !m.line.P.length || this.gape(m) < 0.0012) continue; const c = 3 * ((ri * ROWS + i) * ACROSS + 4); if (m.line.box.distanceToPoint(this.at0.set(R[c], R[c + 1], R[c + 2])) > 0.012) continue; if (side(m, i - 1) * side(m, i) < 0) return true; } return false;
  }
  private gape(l: Live) { let H = 0; for (const h of l.half) if (h > H) H = h; return H; }
  /** has blood that left over this lip come back to the cut? */
  private back(l: Live, side: number, p: THREE.Vector3) { const o = this.nearest(l, p.x, p.y, p.z); return o.abreast && o.dist < 0.03 && o.d * side < 0; }
  /** which way is out over this lip, as the sign along `nearest().a` */
  private lipSide(i: number) { return i >= NX ? 1 : -1; }
  /** does blood that brims over here run away from the wound? */
  private leaves(l: Live, i: number) { const f = (i % NX + 0.5) / NX, q = this.at(l, f), s = this.lipSide(i), o = this.nearest(l, q.p.x, q.p.y, q.p.z), p = q.p.clone().add(new V3(o.ax, o.ay, o.az).multiplyScalar(0.0006 * s)), d = l.g3 ?? (l.g3 = this.down(this.at(l, 0.5).p)), t = d.clone().addScaledVector(q.n, -d.dot(q.n)); for (const k of [0.004, 0.012, 0.03]) if (this.back(l, s, p.clone().addScaledVector(t, k))) return false; return true; }
  private skin() { if (this.field) return this.field; let g: THREE.BufferGeometry | null = null; this.ctx.scene.traverse((o: any) => { if (o.isSkinnedMesh && o.userData.envelope) g = o.geometry; }); if (g) this.field = new SkinField(g); return this.field; }
  private advance(l: Live, r: Run, ri: number, dt: number) {
    const g = l.blood.geometry, F = this.field; if (!F) return; const H = this.gape(l), side = this.lipSide(r.phase), area = r.width * 1000 * 2 * 0.42 * 0.45; r.head += r.vol / area / 1000; r.flow += (r.vol / Math.max(dt, 1e-3) - r.flow) * Math.min(1, dt / 0.6); r.vol = 0; const STEP = 0.0021, pos = g.attributes.position, nr = g.attributes.normal, bl = g.attributes.aBlood; let grew = false, guard = 0;
    r.head = Math.min(r.head, (r.rows + 5) * STEP);                                                                                   // it cannot run faster than about 0.3 m/s
    while (!r.done && r.head > r.rows * STEP && guard++ < 5) {
      if (r.rows >= ROWS) { r.done = true; break; }
      const n = new V3(), v = F.snap(r.p, n); if (v < 0) { r.done = true; break; } const d = this.down(r.p), hang = d.dot(n); d.addScaledVector(n, -hang); if (hang > 0.93 || d.length() < 0.10 || r.rows > 3 && this.back(l, this.lipSide(r.phase), r.p)) { r.done = true; break; }
      // two trails that meet run on as one
      if (r.rows > 5 && !r.into) { const near = l.runs.find((o) => { if (o === r || o.into) return false; const lim = (r.width + o.width) * 0.8; return o.path.some((q, k) => k > 3 && Math.abs(q.x - r.p.x) < lim && q.distanceToSquared(r.p) < lim * lim); }); if (near) { let k = 0, bd = 1e9; near.path.forEach((q, i) => { const d = q.distanceToSquared(r.p); if (d < bd) { bd = d; k = i; } }); r.into = near; r.join = near.path[Math.min(near.path.length - 1, k + 3)].clone(); near.vol += Math.max(0, r.head - r.rows * STEP) * 1000 * area; r.head = (r.rows + 5) * STEP; } }
      if (r.join) { const to = r.join.clone().sub(r.p), len = to.length(); if (len < STEP * 0.8) { r.done = true; break; } r.head = Math.max(r.head, (r.rows + 1.5) * STEP); r.dir.copy(to).addScaledVector(n, -to.dot(n)).normalize(); }
      r.path.push(r.p.clone()); const seed = ri * 37.7 + l.w.id * 5.3, wig = new V3().crossVectors(n, d).multiplyScalar(1.15 * wander(r.rows / 11, seed) + 0.75 * wander(r.rows / 37, seed + 9)); { const o = this.nearest(l, r.p.x, r.p.y, r.p.z), sd = this.lipSide(r.phase), cross = (d.x * o.ax + d.y * o.ay + d.z * o.az) / Math.max(1e-6, d.length()), hug = o.abreast && o.dist < 0.014 ? Math.max(0, 1 - (cross / 0.42) ** 2) : 0; if (hug > 0) { wig.multiplyScalar(1 - 0.75 * hug); const to = Math.max(-1, Math.min(1, (r.width * 0.72 - o.d * sd) / 0.0022)) * hug * 0.95 * sd; wig.x += o.ax * to; wig.y += o.ay * to; wig.z += o.az * to; } }
      r.dir.lerp(d.normalize().add(wig).normalize(), r.join ? 0 : r.rows < 4 ? 0.3 : 0.45).addScaledVector(n, -r.dir.dot(n)).normalize();
      const across = new V3().crossVectors(r.dir, n).normalize(), w = r.width * Math.min(1, 0.35 + r.rows * 0.11) * (1 + 0.75 * wander(r.rows / 6, seed + 3) + 0.5 * wander(r.rows / 23, seed + 17)), k0 = (ri * ROWS + r.rows) * ACROSS;
      for (let j = 0; j < ACROSS; j++) { const x = (j / (ACROSS - 1)) * 2 - 1, hgt = 0.00042 * Math.sqrt(Math.max(0, 1 - x * x)), q = r.p.clone().addScaledVector(across, x * w), nq = new V3(); const vq = F.snap(q, nq); if (vq < 0) nq.copy(n); q.addScaledVector(nq, hgt + 0.00006); l.rest[3 * (k0 + j)] = q.x; l.rest[3 * (k0 + j) + 1] = q.y; l.rest[3 * (k0 + j) + 2] = q.z; this.shift(l, H, side, q.x, q.y, q.z, q); pos.setXYZ(k0 + j, q.x, q.y, q.z); nr.setXYZ(k0 + j, nq.x + across.x * x * 0.62, nq.y + across.y * x * 0.62, nq.z + across.z * x * 0.62); bl.setXYZW(k0 + j, x, this.t, 0.45, 1); r.th[r.rows] = 1; ride(g.attributes, k0 + j, F.A, vq < 0 ? v : vq); }
      if (r.rows > 1 && this.crosses(l, ri, r.rows)) { r.done = grew = true; break; }
      r.rows++; r.p.addScaledVector(r.dir, STEP); grew = true;
    }
    if (r.done && r.rows < 9 && !r.into && !r.dead) { r.dead = true; const at = ri * ROWS * ACROSS, A = bl.array as Float32Array; for (let i = 0; i <= r.rows; i++) for (let j = 0; j < ACROSS; j++) A[4 * (at + i * ACROSS + j) + 3] = 0; bl.needsUpdate = true; } if (r.dead) return;      // it ran straight back into the wound
    if (grew) {      // unused rows collapse onto the last one
      const last = (ri * ROWS + r.rows - 1) * ACROSS; for (let i = r.rows; i < Math.min(ROWS, r.rows + 1); i++) for (let j = 0; j < ACROSS; j++) { const k = (ri * ROWS + i) * ACROSS + j; for (let c = 0; c < 3; c++) l.rest[3 * k + c] = l.rest[3 * (last + 4) + c]; pos.setXYZ(k, pos.getX(last + 4), pos.getY(last + 4), pos.getZ(last + 4)); nr.setXYZ(k, nr.getX(last + 4), nr.getY(last + 4), nr.getZ(last + 4)); bl.setXYZW(k, 0, this.t, 0.45, 1); ride(g.attributes, k, g.attributes, last + 4); }
      l.blood.visible = true; pos.needsUpdate = nr.needsUpdate = bl.needsUpdate = true; rode(g.attributes);
    }
    // the front is a bead, behind it the blood drains to a film: thicker while much is flowing, with small beads where the skin holds it
    if (grew) r.still = false; if (r.still && r.flow < 1) return; const on = 0.13 + 0.42 * (1 - Math.exp(-r.flow / 260)), sd = ri * 9.1 + l.w.id; let most = 0;
    for (let i = 0; i < r.rows; i++) { const k = r.rows - 1 - i, bead = r.into ? 0 : Math.max(0, 1 - k / 7), to = Math.max(0.05, Math.min(1, Math.max(on + 0.55 * wander(i / 4.3, sd) * on + 0.35 * Math.max(0, wander(i / 13, sd + 4)), bead * 0.95))), d = to - r.th[i]; r.th[i] += d * Math.min(1, dt / (d > 0 ? 0.35 : 1.3)); most = Math.max(most, Math.abs(d)); }
    if (this.tick % 3 === ri % 3 || grew) { const at = ri * ROWS * ACROSS, A = bl.array as Float32Array; for (let i = 0; i < r.rows; i++) { const k = r.rows - 1 - i, tip = r.into || k > 3 ? 1 : [0.08, 0.70, 0.90, 0.985][k]; for (let j = 0; j < ACROSS; j++) { const a = 4 * (at + i * ACROSS + j); A[a] = (j / (ACROSS - 1) * 2 - 1) / tip; A[a + 3] = r.gap?.has(i) ? 0 : r.th[i]; } } bl.needsUpdate = true; if (most < 0.004) r.still = true; }
  }
  /** the place on this lip, close to column `c`, that now lies nearest to `by`: a second cut can carry the edge and the skin beside it to different sides */
  private nearLip(l: Live, side: number, c: number, by: THREE.Vector3) { const P = l.mesh.geometry.attributes.position; let best = 1e9, at = c; for (let k = Math.max(0, c - 14); k <= Math.min(l.cols - 1, c + 14); k++) { const i = (side * l.cols + k) * l.rows, d = (P.getX(i) - by.x) ** 2 + (P.getY(i) - by.y) ** 2 + (P.getZ(i) - by.z) ** 2; if (d < best) { best = d; at = k; } } return at; }
  /** the drawn edge of the skin where a trail leaves the wound: point, direction along the edge, vertex */
  private lipAt(l: Live, phase: number, by?: THREE.Vector3) { const g = l.mesh.geometry, P = g.attributes.position, side = phase >= NX ? 1 : 0, c0 = Math.min(l.cols - 1, Math.round((phase % NX + 0.5) / NX * (l.cols - 1))), c = by ? this.nearLip(l, side, c0, by) : c0, v = (k: number) => (side * l.cols + Math.max(0, Math.min(l.cols - 1, k))) * l.rows, p = new V3().fromBufferAttribute(P, v(c)), e = new V3().fromBufferAttribute(P, v(c + 1)).sub(new V3().fromBufferAttribute(P, v(c - 1))).normalize(); return { p, e, v: v(c) }; }
  /** The lips move while a wound is spread or closed: the trails move with the skin they lie on, and each begins at the edge as it is drawn now. */
  private anchor(l: Live) {
    const g = l.blood.geometry, W0 = l.mesh.geometry, pos = g.attributes.position, nr = g.attributes.normal, H = this.gape(l), all = this.live.reduce((q, m) => q + this.gape(m), 0), moved = Math.abs(all - l.shown) > 2e-5, q = new V3(); let any = false; if (!l.rows) return;
    l.runs.forEach((r, ri) => { if (r.rows < 2 || r.dead) return; const side = this.lipSide(r.phase), c1 = (ri * ROWS + 1) * ACROSS * 3 + 12, by = this.live.length > 1 ? this.shift(l, H, side, l.rest[c1], l.rest[c1 + 1], l.rest[c1 + 2], new V3()) : undefined, { p, e, v } = this.lipAt(l, r.phase, by), n = this.at(l, (r.phase % NX + 0.5) / NX).n, a0 = (ri * ROWS + 1) * ACROSS;
      if (moved) { const R = l.rest, gap = new Set<number>(); if (this.live.length > 1) for (let i = 2; i < r.rows; i++) if (this.crosses(l, ri, i)) gap.add(i - 1).add(i); if (gap.size !== (r.gap?.size ?? 0)) r.still = false; r.gap = gap; for (let i = 1; i < r.rows; i++) { const c = (ri * ROWS + i) * ACROSS; if (this.nearest(l, R[3 * c + 12], R[3 * c + 13], R[3 * c + 14]).dist > 0.055) { if (i > 40) break; continue; } for (let j = 0; j < ACROSS; j++) { const k = c + j; this.shift(l, H, side, R[3 * k], R[3 * k + 1], R[3 * k + 2], q); pos.setXYZ(k, q.x, q.y, q.z); } } }
      { const R = l.rest, c0 = ri * ROWS * ACROSS + 4, d0 = this.shift(l, H, side, R[3 * c0], R[3 * c0 + 1], R[3 * c0 + 2], new V3()).sub(p).negate(); d0.addScaledVector(n, -d0.dot(n)); const len = Math.min(9, r.rows);
        if (d0.length() < 0.02) for (let i = 1; i < len; i++) { const f = (1 - i / 9) ** 2; for (let j = 0; j < ACROSS; j++) { const k = (ri * ROWS + i) * ACROSS + j; this.shift(l, H, side, R[3 * k], R[3 * k + 1], R[3 * k + 2], q); pos.setXYZ(k, q.x + d0.x * f, q.y + d0.y * f, q.z + d0.z * f); } } }
      { const c = (ri * ROWS + Math.min(3, r.rows - 1)) * ACROSS + 4, f = new V3(pos.getX(c), pos.getY(c), pos.getZ(c)).sub(p), x = new V3().crossVectors(n, f); if (x.lengthSq() > 1e-12) e.copy(x).normalize(); if (e.x * (pos.getX(a0 + ACROSS - 1) - pos.getX(a0)) + e.y * (pos.getY(a0 + ACROSS - 1) - pos.getY(a0)) + e.z * (pos.getZ(a0 + ACROSS - 1) - pos.getZ(a0)) < 0) e.negate(); }      // it lies across the flow, also where that follows the edge
      for (let j = 0; j < ACROSS; j++) { const x = j / (ACROSS - 1) * 2 - 1, a = ri * ROWS * ACROSS + j; q.copy(p).addScaledVector(e, x * r.width * 0.55).addScaledVector(n, -0.00012 - 0.0003 * Math.sqrt(1 - x * x)); pos.setXYZ(a, q.x, q.y, q.z); nr.setXYZ(a, -n.x + e.x * x * 0.8, -n.y + e.y * x * 0.8, -n.z + e.z * x * 0.8); ride(g.attributes, a, W0.attributes, v); } any = true; });
    l.shown = all; if (any) { pos.needsUpdate = nr.needsUpdate = true; rode(g.attributes); }
  }
  private drop(l: Live) { this.dropBed(l); for (const m of [l.blood, l.surf]) { m.removeFromParent(); m.geometry.dispose(); } (cav.image.data as any)[(l.slot * CW + HD + 2) * 4] = 0; cav.needsUpdate = true; }
  clear() { for (const l of this.live) this.drop(l); this.live = []; count.value = 0; }
}
void floor; void vec4; void LI;
