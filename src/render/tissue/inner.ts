/** Cut face inside an organ that was incised on its own: capsule, wall layers and parenchyma from the photographs of real tissue, at true depth, under a thin smear of blood.
 *  For astra-motion's inner wounds. Needs `restPosition`, `depth` (metres below the organ's surface) and `uv.x` (metres along the cut). One material per structure. */
import * as THREE from 'three/webgpu';
import type { StructureRecord, TissueId } from '../../core/contracts';
import { abs, attribute, cross, dFdx, dFdy, dot, exp, float, floor, fract, int, max, mix, normalView, normalize, positionGeometry, positionViewDirection, sin, smoothstep, uniform, uv, varying, vec2, vec3, vec4, cameraPosition, positionView, positionWorld } from '../tsl';
import { BodyMaterial } from '../shared';
import { operated } from './lamp';
import { CAPS, type Cap } from './capspec';
import { LI, T, TILE, W, blooded, bump, flatten, n3, tableAt, triLayer, pick } from './lib';

/** below their wall there is nothing: you look into the organ */
const HOLLOW = new Set<TissueId>(['stomach', 'small_bowel', 'large_bowel', 'bladder', 'gallbladder', 'airway', 'artery', 'vein', 'oesophagus']);
/** vessels (and, in the lung, bronchioles) that the knife opens: share of cells that hold one, cell size, largest radius, open (0) or full of blood (1) */
const HOLES: Partial<Record<TissueId, [number, number, number, number]>> = { liver: [0.42, 0.0085, 0.0017, 0.8], spleen: [0.25, 0.007, 0.0008, 1], lung: [0.5, 0.0075, 0.0015, 0.25], kidney_cortex: [0.2, 0.008, 0.0007, 1], muscle: [0.10, 0.010, 0.0006, 1], myocardium: [0.16, 0.009, 0.0007, 1], pancreas: [0.12, 0.009, 0.0006, 0.5], thyroid: [0.3, 0.006, 0.0005, 1] };
/** how much blood the raw face carries, in tenths of a millimetre */
const RAW: Partial<Record<TissueId, number>> = { liver: 0.8, spleen: 1.2, lung: 0.9, myocardium: 0.8, muscle: 0.7, kidney_cortex: 0.9, bone_cortical: 0.5, tendon: 0.2, ligament: 0.2, fascia: 0.25, fat: 0.5, cartilage: 0.12, brain_grey: 0.5, nerve: 0.2 };
const made = new Map<number, THREE.Material>();
const bleeding = uniform(0.5).onObjectUpdate(({ object }: any) => { const b = object?.userData?.blood; return Number.isFinite(b) ? Math.max(0, Math.min(1.5, b)) : 0.6; }) as any;

const fed = uniform(1).onObjectUpdate(({ object }: any) => { const b = object?.userData?.perfusion; return Number.isFinite(b) ? b : 1; }) as any;

export function innerMaterial(s: StructureRecord): THREE.Material {
  const old = made.get(s.id); if (old) return old;
  const select = pick, c: Cap = CAPS[s.tissue] ?? CAPS.generic!, m = new BodyMaterial({ side: THREE.DoubleSide }, { structures: false }), id = int(s.id);
  const d = varying(attribute('depth', 'float') as any, 'vDeep').max(0) as any, U = uv().x;
  // The floor that closes a solid organ lies at one depth and has no width in the resting body, so nothing there may follow those two. How fast the depth changes along the face tells wall (1) from floor (0).
  const now = varying(positionGeometry as any, 'vWallNow') as any, gx = dFdx(now).toVar(), gy = dFdy(now).toVar(), sx = dFdx(d).toVar(), sy = dFdy(d).toVar(), F = dot(gx, gy), slope = dot(gy, gy).mul(sx).mul(sx).sub(F.mul(sx).mul(sy).mul(2)).add(dot(gx, gx).mul(sy).mul(sy)).div(dot(gx, gx).mul(dot(gy, gy)).sub(F.mul(F)).max(1e-24)).toVar(), floorOf = select(slope.lessThan(0.09), float(1), float(0)).toVar();
  const p = mix(varying(attribute('restPosition', 'vec3') as any, 'vWallP') as any, now, floorOf).toVar() as any;
  const wob = n3(p, 60).toVar(), slow = n3(p, 15).toVar(), n = normalize(cross(dFdx(p), dFdy(p)).add(vec3(0, 0, 1e-12))).toVar();
  const ax = normalize(tableAt(id, 2).xyz.add(vec3(0, 1e-4, 0))), a1 = normalize(cross(ax, select(abs(ax.y).lessThan(0.9), vec3(0, 1, 0), vec3(1, 0, 0)))), a2 = cross(ax, a1), pw = p.add(n3(p, 9).xyz.sub(0.5).mul(0.004));
  /** a photographed layer: fibres seen end-on or lengthwise as the cut meets them, anything else simply lies in the face */
  const photo = (layer: number, tint: [number, number, number], fibre: boolean) => {
    const sc = c.scale ?? 1; if (!fibre) { const t = triLayer(pw, n, float(layer), float(sc)); return vec4(t.rgb.mul(vec3(...tint)), t.w); }
    const q = vec2(dot(pw, a1), dot(pw, a2)).div(sc * TILE); return vec4(T.albedo.sample(q).depth(int(layer)).rgb.mul(vec3(...tint)), T.detail.sample(q).depth(int(layer)).b.sub(0.5));
  };
  const dd = d.add(wob.r.sub(0.5).mul(0.0005)), edge = (t: any, w: number) => smoothstep(float(t).sub(w), float(t).add(w), dd);
  let v: any = photo(LI[c.core], c.tint ?? [1, 1, 1], !!c.fibre).toVar();
  if (c.core2) v = mix(v, photo(LI[c.core2.layer], c.core2.tint, false), edge(c.core2.from, 0.0005));
  const wall = c.wall, wallT = wall ? float(wall.t).add(tableAt(id, 2).w.mul(wall.rel ?? 0)).toVar() : null; if (wall) v = mix(photo(LI[wall.layer], wall.tint, false), v, edge(wallT, 0.00025));
  let col: any = v.rgb.mul(slow.r.sub(0.5).mul(0.25).add(1)).toVar(), h: any = v.w.mul(0.0010 * Math.abs(c.bump ?? 1)).add(slow.g.mul(0.0005));
  const holes = HOLES[s.tissue];
  if (holes) {      // one vessel per cell at most, well inside it, a pale ring round dark blood or a dark hollow
    const [share, size, big, full] = holes, g = vec2(U, d).add(slow.xy.sub(0.5).mul(0.002)).div(size), cell = floor(g), rnd = (k: number) => fract(sin(dot(cell, vec2(127.1, 311.7)).add(s.id * 0.731 + k * 17.3)).mul(43758.5453)), r = rnd(1).pow(2.5).mul(big * 0.8).add(big * 0.2).div(size).toVar();
    const away = fract(g).sub(vec2(rnd(2), rnd(3)).mul(0.44).add(0.28)).mul(vec2(1, rnd(4).mul(0.5).add(0.75))).length().sub(r).mul(size).toVar(), here = select(rnd(5).lessThan(share).and(d.greaterThan(0.002)).and(floorOf.lessThan(0.5)), float(1), float(0)), walled = select(rnd(6).lessThan(0.45), float(0.8), float(0.12));
    const ring = smoothstep(0.00035, 0.00012, away).mul(here), inside = smoothstep(0.00006, -0.00010, away).mul(here), dark = mix(vec3(0.055, 0.016, 0.013), vec3(0.17, 0.013, 0.011), full);
    col = mix(mix(col, vec3(0.47, 0.285, 0.225), ring.mul(walled)), dark, inside); h = h.add(ring.mul(0.00006)).sub(inside.mul(0.0005));
  }
  if (holes) col = col.mul(slow.r.mul(0.03).add(0.075).div(max(col.r, 0.001)).clamp(1, 2.6));      // the photograph's own vessels would turn into black stars at this size
  if (c.rim && c.rim[3] > 0) col = mix(vec3(c.rim[0], c.rim[1], c.rim[2]), col, edge(c.rim[3] * 1.4, 0.00012));
  // blood wells from everywhere, gathers in patches and leaves the high places bare
  const run = p.add(wob.xyz.sub(0.5).mul(0.0035)), film = n3(run.add(s.id % 7), 26).r.mul(0.62).add(n3(run, 71).r.mul(0.38)), t = smoothstep(0.42, 0.84, film.sub(v.w.mul(0.25))).mul((RAW[s.tissue] ?? 1) * 0.16).mul(bleeding).toVar();
  col = col.mul(exp(vec3(1.5, 15, 17).mul(t.negate())));
  const deep = exp(d.mul(-55)).toVar();      // a narrow cut lets little light down
  (m as any).colorNode = blooded(col, fed, 0.6).mul(deep.mul(0.15).add(0.85)).clamp(0.003, 0.94); (m as any).metalnessNode = float(0); m.ior = 1.42;
  (m as any).roughnessNode = mix(float(c.rough ?? 0.42), float(0.2), smoothstep(0.02, 0.12, t)).clamp(0.05, 1); const flatN = normalize(cross(dFdx(positionWorld), dFdy(positionWorld))), graze = smoothstep(0.10, 0.62, abs(dot(flatN, normalize((cameraPosition as any).sub(positionWorld))))).mul(0.97).add(0.03).mul(smoothstep(0.74, 0.95, abs(dot(normalize(cross(dFdx(positionView), dFdy(positionView))), normalView))).mul(0.97).add(0.03)).toVar(); /* in the seam between wall and floor the normal swings from one to the other and would catch every lamp in between */ 
  h = h.mul(smoothstep(0.02, 0.2, t).mul(0.5).oneMinus()).add(t.mul(0.00025)).mul(max(abs(dFdx(floorOf)), abs(dFdy(floorOf))).oneMinus()); const nv = dot(normalView, positionViewDirection), towards = normalize((normalView as any).add((positionViewDirection as any).mul(nv.negate().add(0.18).max(0)))).toVar(); (m as any).normalNode = bump(h, towards); /* where wall and floor meet, their shared normals may look away from the viewer: that drew black strips */ const slit = mix(float(1).div(d.div(0.0045).pow(2).add(1)), float(0.40), floorOf).clamp(0.30, 1).toVar(); (m as any).specularIntensityNode = deep.mul(0.45).add(0.12).mul(graze).mul(slit); const coat = float(0.24).mul(graze).mul(slit).mul(W.wetness).mul(deep.mul(0.85).add(0.15)), cr = float(0.24).add(wob.r.mul(0.14)); (m as any).clearcoatNode = coat; (m as any).clearcoatRoughnessNode = cr; (m as any).clearcoatNormalNode = bump(h.mul(0.6).add(slow.r.mul(0.0006)), towards);
  // the two walls stand a few millimetres apart: what a point down there could mirror is the other wall, not the room
  operated(m, p, { coat, coatRough: cr, slit, lamp: slit.mul(0.35).add(0.65) });
  m.scatterMm = c.scatter ?? 1.3; if (wallT && HOLLOW.has(s.tissue)) m.setMask(dd.lessThan(wallT)); m.name = 'tissue inner cut ' + s.tissue;
  const out = flatten(m); made.set(s.id, out); return out;
}
