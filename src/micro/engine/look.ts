// Shared look: tiling detail volume, analytic studio light, and the one surface material every micro scene uses.
import * as THREE from 'three/webgpu';
import { Fn, vec2, vec3, vec4, float, int, uniform, uniformArray, attribute, varying, texture3D, positionLocal, positionWorld, normalWorldGeometry, normalViewGeometry, cameraPosition, modelWorldMatrix, modelWorldMatrixInverse, mix, smoothstep, saturate, clamp, dot, normalize, reflect, pow, exp, max, min, abs, sign, step, fract, floor, select, screenCoordinate, faceDirection, shadow as shadowNode, bool, sqrt, length, log2, sin } from 'three/tsl';
import { guess } from './stains';
import { RIGID } from './lod';

export type N = any;                                    // TSL nodes: the published types fight every other line
/* ---------- detail volume: RGB = gradient, A = height of two mixed noises, tiles in 64 cells ---------- */
const making: Promise<void>[] = [];
function makeNoise(size: number, cells: number, kind: 'soft' | 'pebble') {
  const out = new Uint8Array(size ** 3 * 4).fill(128), t = new THREE.Data3DTexture(out, size, size, size); t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType; t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1;
  /* a tenth of a second of arithmetic, in slices of a few milliseconds */ making.push((async () => { const work = fillNoise(out, size, cells, kind); let since = performance.now(); while (!work.next().done) if (performance.now() - since > 6) { await new Promise((f) => setTimeout(f, 0)); since = performance.now(); } t.needsUpdate = true; })()); return t;
}
/** Levels wait for this before they are built, so none is ever drawn with an empty table. */
export const lookReady = () => Promise.all(making);
function* fillNoise(out: Uint8Array, size: number, cells: number, kind: 'soft' | 'pebble'): Generator<void> {
  const n = size, h = new Float32Array(n * n * n); const rnd = (x: number, y: number, z: number, s: number) => { let k = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ Math.imul(s, 1103515245); k = Math.imul(k ^ (k >>> 13), 1274126177); return ((k ^ (k >>> 16)) >>> 0) / 4294967296; };
  for (let o = 0, amp = 1, c = cells; o < (kind === 'soft' ? 3 : 1); o++, amp *= 0.5, c *= 2) {
    const cell = n / c; const G = new Float32Array(c * c * c * 3); for (let z = 0, i = 0; z < c; z++) for (let y = 0; y < c; y++) for (let x = 0; x < c; x++, i += 3) { if (kind === 'soft') { const a = rnd(x, y, z, 1 + o) * 6.2832, u = rnd(x, y, z, 5 + o) * 2 - 1, r = Math.sqrt(1 - u * u); G[i] = r * Math.cos(a); G[i + 1] = r * Math.sin(a); G[i + 2] = u; } else { G[i] = rnd(x, y, z, 11); G[i + 1] = rnd(x, y, z, 12); G[i + 2] = rnd(x, y, z, 13); } }
    for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) { if (!(y & 15)) yield; for (let x = 0; x < n; x++, i++) {
      const fx = x / cell, fy = y / cell, fz = z / cell, ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz), dx = fx - ix, dy = fy - iy, dz = fz - iz;
      if (kind === 'soft') { const u = dx * dx * dx * (dx * (dx * 6 - 15) + 10), v = dy * dy * dy * (dy * (dy * 6 - 15) + 10), w = dz * dz * dz * (dz * (dz * 6 - 15) + 10); let s = 0; for (let k = 0; k < 8; k++) { const a = k & 1, b = (k >> 1) & 1, e = k >> 2; const q = (((iz + e) % c) * c * c + ((iy + b) % c) * c + ((ix + a) % c)) * 3; s += (G[q] * (dx - a) + G[q + 1] * (dy - b) + G[q + 2] * (dz - e)) * (a ? u : 1 - u) * (b ? v : 1 - v) * (e ? w : 1 - w); } h[i] += s * amp; }
      else { let m1 = 9, m2 = 9; for (let e = -1; e <= 1; e++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const q = (((iz + e + c) % c) * c * c + ((iy + b + c) % c) * c + ((ix + a + c) % c)) * 3; const d = (a + G[q] - dx) ** 2 + (b + G[q + 1] - dy) ** 2 + (e + G[q + 2] - dz) ** 2; if (d < m1) { m2 = m1; m1 = d; } else if (d < m2) m2 = d; } h[i] = 0.55 - Math.sqrt(m1); void m2; }
    } }
  }
  const at = (x: number, y: number, z: number) => h[(((z + n) % n) * n + ((y + n) % n)) * n + ((x + n) % n)]; const g = n / cells / 2;      // gradient per cell of the lowest octave
  for (let z = 0, i = 0; z < n; z++) { yield; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, i += 4) { const e = [(at(x + 1, y, z) - at(x - 1, y, z)) * g, (at(x, y + 1, z) - at(x, y - 1, z)) * g, (at(x, y, z + 1) - at(x, y, z - 1)) * g, at(x, y, z)]; for (let k = 0; k < 4; k++) out[i + k] = Math.max(0, Math.min(255, Math.round((e[k] * (k < 3 ? 0.25 : 0.8) + 0.5) * 255))); } }
}
let soft: THREE.Data3DTexture, pebble: THREE.Data3DTexture;
export function initLook() { soft ??= makeNoise(64, 8, 'soft'); pebble ??= makeNoise(64, 8, 'pebble'); }
/** xyz gradient (per unit of p), w height; p in noise cells. */
export const detail = (p: N, kind: 'soft' | 'pebble' = 'soft'): N => { const s = texture3D(kind === 'soft' ? soft : pebble, (p as N).div(8), int(0)).sub(0.5); return vec4(s.xyz.mul(4), s.w.mul(1.25)); };

/* ---------- frame-wide uniforms ---------- */
export const U = {
  key: uniform(new THREE.Vector3(-0.5, 0.7, 0.5)), right: uniform(new THREE.Vector3(1, 0, 0)), up: uniform(new THREE.Vector3(0, 1, 0)), fwd: uniform(new THREE.Vector3(0, 0, -1)),
  sem: uniform(0), slide: uniform(0), tem: uniform(0), time: uniform(0), frame: uniform(0), exposure: uniform(1),
  /** living tissue: 1 = wet, translucent and never quite still; 0 = the dry look for comparison (?look=dry) */ wet: uniform(1), sway: uniform(0), /** how the wet look is made up: light smooths the small relief it has passed under (0..1), strength of the wet highlights, strength of the light from inside */ film: uniform(new THREE.Vector3(0.8, 2.4, 1.3)),
  ambient: uniform(new THREE.Color(0.36, 0.36, 0.385)), warm: uniform(new THREE.Color(0.24, 0.1, 0.075)),
};
export const light = new THREE.DirectionalLight(0xffffff, 1); light.castShadow = true; light.shadow.mapSize.set(2048, 2048); const sc = light.shadow.camera; sc.left = sc.bottom = -5.5; sc.right = sc.top = 5.5; sc.near = 1; sc.far = 46; light.shadow.bias = -0.0008; light.shadow.normalBias = 0.02; light.shadow.radius = 5;
let shadowTerm: N; export const shadowOf = () => (shadowTerm ??= shadowNode(light));

/** Studio round the specimen, in camera space: a big softbox upper left, a strip on the right, a warm bounce from tissue below. */
export const studio: N = Fn(([dir, rough]: N[]) => {
  const x = dot(dir, U.right), y = dot(dir, U.up), z = dot(dir, U.fwd).negate(), w = rough.mul(0.9).add(0.05);
  const boxL = smoothstep(w.negate(), w, float(0.36).sub(abs(x.add(0.52)))).mul(smoothstep(w.negate(), w, float(0.3).sub(abs(y.sub(0.62))))).mul(smoothstep(-0.2, 0.3, z.add(0.2)));
  const strip = smoothstep(w.negate(), w, float(0.09).sub(abs(x.sub(0.8)))).mul(smoothstep(w.negate(), w, float(0.62).sub(abs(y.sub(0.1)))));
  const sky = smoothstep(-0.7, 1.0, y); const spread = float(1).div(w.mul(2.2).add(0.6));
  return mix(U.warm, U.ambient, sky).mul(0.75).add(vec3(1.0, 0.97, 0.92).mul(boxL).mul(5.0).mul(spread)).add(vec3(0.72, 0.85, 1.0).mul(strip).mul(1.7).mul(spread));
}).setLayout({ name: 'studio', type: 'vec3', inputs: [{ name: 'dir', type: 'vec3' }, { name: 'rough', type: 'float' }] });

/** Violet is what a stain does to a nucleus. Unstained it is a pale, faintly rosy body, so the live view takes most of the violet out; the slide view keeps it. */
const DRY = typeof location !== 'undefined' && /[?&]look=dry/.test(location.search);
export function living(c: THREE.Color): THREE.Color { if (DRY) return c; const hsl = { h: 0, s: 0, l: 0 }; c.getHSL(hsl); const h = hsl.h * 360, w = Math.max(0, Math.min(1, (h - 232) / 14)) * Math.max(0, Math.min(1, (330 - h) / 16)) * Math.max(0, Math.min(1, hsl.s / 0.12)); if (w <= 0) return c; const l = 0.3 * c.r + 0.5 * c.g + 0.2 * c.b; return c.lerp(new THREE.Color(l * 1.5, l * 1.1, l * 0.96), 0.84 * w); }

/* ---------- palette ---------- */
export interface Part { c: number; r?: number; s?: number; t?: number; d?: number; g?: number; f?: number; k?: 'soft' | 'pebble'; v?: number; h?: number; e?: number; he?: number; em?: number }
/** c colour, r roughness .5, s subsurface colour (default from c), t translucency .35, d bump depth .5, g specular .5, f fuzzy rim .25, v colour variation .3, h tint of the 0..1 channel a, e self-light */
const lin = (h: number) => new THREE.Color(h);
export function paletteNodes(parts: Record<number, Part>) {
  const n = Math.max(...Object.keys(parts).map(Number)) + 1; const A: THREE.Vector4[] = [], B: THREE.Vector4[] = [], C: THREE.Vector4[] = [], D: THREE.Vector4[] = []; const def: Part = { c: 0xb08878 };
  for (let i = 0; i < n; i++) { const p = parts[i] ?? def, raw = lin(p.c), c = living(raw.clone()); const s = p.s !== undefined ? living(lin(p.s)) : new THREE.Color(Math.min(1, c.r * 1.25 + 0.05), c.g * 0.62, c.b * 0.5); A.push(new THREE.Vector4(c.r, c.g, c.b, p.r ?? 0.5)); B.push(new THREE.Vector4(s.r, s.g, s.b, p.t ?? 0.35)); C.push(new THREE.Vector4(p.g ?? 0.5, p.d ?? 0.5, p.f ?? 0.25, p.v ?? 0.3)); const q = guess(raw.r, raw.g, raw.b), T = lin(p.he ?? q[0]); D.push(new THREE.Vector4(-Math.log(T.r), -Math.log(T.g), -Math.log(T.b), p.em ?? q[1])); }
  return { A: uniformArray(A, 'vec4') as N, B: uniformArray(B, 'vec4') as N, C: uniformArray(C, 'vec4') as N, D: uniformArray(D, 'vec4') as N };
}
/** Per level: how to cross-fade it, where its child replaces it, and how big a pixel is. */
export class LevelUniforms { fade = uniform(1); px = uniform(1); hole = uniform(new THREE.Vector4(0, 0, 0, 0)); holeZ = uniform(new THREE.Vector4(-1e9, 1e9, 1, 0)); self = uniform(new THREE.Vector4(0, 0, 1e9, 1e9)); selfZ = uniform(new THREE.Vector4(-1e9, 1e9, 1, 1)); near = uniform(3.2); scale = uniform(1); cut = uniform(new THREE.Vector4(0, 0, 1, 0)); flat = uniform(1); /** how ragged the edges of this level's own window (x) and of the hole for its child (y) are, as a share of their size; how far each of them has opened (z, w): 0 closed, 1 a rounded patch inside the box, WIDE the whole box */ rag = uniform(new THREE.Vector4(0, 0, WIDE, WIDE)); }
/** How far the ragged edge of a window reaches inwards. It depends on the direction from the middle alone (the corners are rounded besides), so the window is always one piece without loose islands. */
/** A window opens as one uneven patch that dissolves outwards from its middle; its box is only seen once the box fills the picture. Share of the box's half size by which this point lies inside the patch. */
export const WIDE = 2.7, BAND = 0.24;
const patch = (nx: N, ny: N, open: N): N => { const r: N = max(sqrt(nx.mul(nx).add(ny.mul(ny))), 1e-3), c: N = nx.div(r), s: N = ny.div(r); const star = sin(c.mul(-4.2).add(s.mul(4.9)).add(0.9)).mul(0.22).add(sin(c.mul(5.5).add(s.mul(-5.1)).add(2.1)).mul(0.17)).add(sin(c.mul(13).add(s.mul(13)).add(2)).mul(0.07)).add(0.5); return open.mul(star.mul(-0.42).add(1)).sub(pow(pow(abs(nx), 3).add(pow(abs(ny), 3)).add(1e-6), 1 / 3)); };
const wander = (nx: N, ny: N): N => { const r: N = max(sqrt(nx.mul(nx).add(ny.mul(ny))), 1e-3), c: N = nx.div(r), s: N = ny.div(r); return sin(c.mul(-4.2).add(s.mul(4.9)).add(0.9)).mul(0.22).add(sin(c.mul(5.5).add(s.mul(-5.1)).add(2.1)).mul(0.17)).add(sin(c.mul(13).add(s.mul(13)).add(2)).mul(0.07)).add(0.5).add(nx.mul(ny).mul(nx.mul(ny)).mul(1.6)); };
const boxMask = (p: N, c: N, z: N, rag: N, open: N): N => { const s = z.z; const nx = p.x.sub(c.x).div(c.z), ny = p.y.sub(c.y).div(c.w); /* a wandering coast instead of a ruled edge: the same for the hole and for what fills it */ const w = wander(nx, ny).mul(rag).mul(min(c.z, c.w)); const m = smoothstep(0, 1, c.z.sub(abs(p.x.sub(c.x))).sub(w).div(s)).mul(smoothstep(0, 1, c.w.sub(abs(p.y.sub(c.y))).sub(w).div(s))); return m.mul(smoothstep(0, BAND, patch(nx, ny, open))).mul(smoothstep(0, 1, p.z.sub(z.x).div(s))).mul(smoothstep(0, 1, z.y.sub(p.z).div(s))); };
/** How far a point of the cut face lies inside a level's own window; below zero outside. For the sheets that lie round that window. */
export const inWindow = (x: N, y: N, L: LevelUniforms): N => { const c: N = L.self, dx = x.sub(c.x), dy = y.sub(c.y); return min(min(c.z.sub(abs(dx)), c.w.sub(abs(dy))).sub(wander(dx.div(c.z), dy.div(c.w)).mul(L.rag.x).mul(min(c.z, c.w))).sub((L.selfZ as N).z.mul(0.5)), patch(dx.div(c.z), dy.div(c.w), (L.rag as N).z).sub(BAND / 2).mul(min(c.z, c.w))); };
/** How far the level's own window is open at a point of the cut face, 0..1: exactly what the block itself is dithered with. */
export const windowMask = (x: N, y: N, L: LevelUniforms): N => boxMask(vec3(x, y, 0), L.self, vec4(-1e9, 1e9, (L.selfZ as N).z, 0), L.rag.x, (L.rag as N).z).mul((L.selfZ as N).w);
/** Interleaved gradient noise, moved every frame so that TRAA turns it into true transparency. */
export const dither: N = Fn(() => { const p = screenCoordinate.xy.add(U.frame.mod(64).mul(5.588238)); return fract(float(52.9829189).mul(fract(dot(p, vec2(0.06711056, 0.00583715))))); })();

export interface BioOpts { /** stays solid right up to the camera */ solid?: boolean; /** is not bound to the level's own window: what lies round the block */ free?: boolean; level: LevelUniforms; /** a swarm whose members keep their places for good: it may be divided into blocks */ still?: boolean; palette?: Record<number, Part>; part?: Part; baked?: boolean; unit?: number; detail?: number; color?: N; alpha?: N; /** share by which this gives way to what the level's window shows, dithered against it so that together they always cover the pixel */ yields?: N; glass?: boolean; position?: N; glow?: N; aoNode?: N; side?: THREE.Side; tint?: N; tintZ?: (p: N, mid: N, is: (...ids: number[]) => N) => N; /** the same per vertex: use it when there are many rules */ tintV?: (mid: N, is: (...ids: number[]) => N) => N; localScale?: N; edge?: number; origin?: [number, number, number]; kind?: 'soft' | 'pebble'; shadow?: boolean; normal?: N; thick?: N; bias?: number }
/** Restarts three.js' running numbers for uniforms, variables and constants at a fixed value, so that names further down do not depend on how much the vertex stage used. Placed after everything that stage hands over has been read once. */
class Renumber extends (THREE as any).Node { static get type() { return 'Renumber'; } constructor() { super('float'); } generate(b: any, out: any) { for (const c of [b.vars, b.globalVars]) if (c) for (const k of ['_var', '_const']) if ((c[k] ?? 0) < 400) c[k] = 400; if (b.uniforms?.index < 400) b.uniforms.index = 400; return b.format('0.0', 'float', out); } }
/** Reads every uniform once in a fixed order. three.js numbers uniforms as it meets them; met in the same order, two materials that do the same work come out as the same text, and the browser compiles that text once instead of 150 times. */
const inOrder = (L: LevelUniforms, K: N, d: N, handed: N[]): N => { let s: N = float(0); for (const u of [U.key, U.right, U.up, U.fwd, U.ambient, U.warm, U.sem, U.slide, U.tem, U.time, U.frame, U.exposure, U.wet, U.sway, U.film, L.fade, L.px, L.hole, L.holeZ, L.self, L.selfZ, L.near, L.scale, L.cut, L.flat, L.rag, K, d] as N[]) s = s.add(typeof u.value === 'number' ? u : u.x); s = s.add((modelWorldMatrix as N).mul(vec4(0)).x).add(cameraPosition.x); for (const v of handed) s = s.add(v); return s.mul(0); };
/** The one surface shader. Baked meshes bring occlusion, thickness, curvature and a part id; instanced props bring a single Part. */
export function bio(o: BioOpts): THREE.MeshBasicNodeMaterial {
  const L = o.level, m = new THREE.MeshBasicNodeMaterial(); m.side = o.side ?? THREE.FrontSide; m.lights = false; m.userData.bends = !!o.position && !RIGID.has(o.position as any); const pal = paletteNodes(o.palette ?? { 0: o.part ?? { c: 0xc09080 } });
  /* sizes travel as uniforms, not as numbers in the code, so that meshes can share one compiled shader */ const K: N = uniform(new THREE.Vector4(...(o.origin ?? [0, 0, 0]), o.unit ?? 1)), kDetail: N = uniform(o.detail ?? 1);
  const midA: N = o.palette ? attribute('mid', 'vec4') : null; const id: N = o.palette ? int((midA.x as N).mul(255).add(0.5)) : int(0);
  const A: N = varying(pal.A.element(id)), B: N = varying(pal.B.element(id)), C: N = varying(pal.C.element(id)), ST: N = varying(pal.D.element(id)); /* a GPU hands at most 16 values from corner to pixel, so the part tests of a tint rule travel four to a value: the rule is asked once beforehand which tests it needs */ const asked: number[][] = [], packs: N[] = []; const slot = (ids: number[]) => { const key = ids.join(); let i = asked.findIndex((q) => q.join() === key); if (i < 0) i = asked.push(ids) - 1; return i; }; if (o.tintZ) o.tintZ(vec3(0), midA ?? vec4(0), (...ids: number[]): N => { slot(ids); return float(0); }); { const one = (ids?: number[]): N => (ids ?? []).reduce((a: N, k) => a.add(select(id.equal(k), float(1), float(0))), float(0) as N); for (let i = 0; i < asked.length; i += 4) packs.push(varying(asked.length - i === 1 ? one(asked[i]) : vec4(one(asked[i]), one(asked[i + 1]), one(asked[i + 2]), one(asked[i + 3])))); } const is = (...ids: number[]): N => { const i = slot(ids), v = packs[i >> 2]; return (i >> 2) * 4 === asked.length - 1 ? v : v['xyzw'[i & 3]]; }; const ground: N = varying(select(id.greaterThanEqual(100), select(id.greaterThanEqual(102).and(id.lessThanEqual(105)), float(0.5), float(0.2)), float(0)));        // cell interiors are never empty: ground substance, thicker in the nucleus
  const surf: N = o.baked ? attribute('surf', 'vec4') : vec4(1, 0.6, 0.5, 1); const mid: N = midA ?? vec4(0, 0.5, 0, 1);
  /* the pulse goes through everything: a slow swell of a pixel or two, in the picture's own size */ { const q: N = o.position ?? positionLocal, w: N = (modelWorldMatrix as N).mul(vec4(q, 1)).xyz, t: N = U.time; const d = vec3(sin(w.y.mul(0.83).add(t.mul(1.3))).add(sin(w.z.mul(1.31).sub(t.mul(0.9))).mul(0.6)), sin(w.x.mul(0.71).sub(t.mul(1.1))).add(sin(w.z.mul(0.97).add(t.mul(1.5))).mul(0.5)), sin(w.x.mul(0.93).add(w.y.mul(0.57)).add(t.mul(1.2))).mul(0.8)).mul(U.sway); m.positionNode = q.add((modelWorldMatrixInverse as N).mul(vec4(d, 0)).xyz); }
  // visibility: level cross-fade, hole for the child level, own edge, and clearing right in front of the lens
  const pv: N = positionLocal; const tv: N = o.tintV ? varying(o.tintV(mid, (...ids: number[]): N => ids.reduce((a: N, k) => a.add(select(id.equal(k), float(1), float(0))), float(0) as N))) : null; const handed: N[] = [A.x, B.x, C.x, ST.x, ground, surf.x, mid.x, positionWorld.x, normalWorldGeometry.x, ...(tv ? [tv.x] : [])]; const visible = (first: N[]): N => Fn(() => { const seen = inOrder(L, K, kDetail, first).toVar('seenAll'); seen.addAssign(new (Renumber as any)()); const p = pv.mul(K.w).add(K.xyz); const d = dither; const vis = (o.free ? float(L.fade as any) : boxMask(p, L.self, L.selfZ, L.rag.x, (L.rag as N).z).mul((L.selfZ as N).w)).toVar(); const inh = boxMask(p, L.hole, L.holeZ, L.rag.y, (L.rag as N).w).mul(L.holeZ.w);
    const dist = length(cameraPosition.sub(positionWorld)); const nr: N = o.solid ? float(1) : smoothstep(L.near.mul(0.45), L.near, dist); let ok: N = d.lessThan(vis.mul(nr)).and(d.greaterThanEqual(inh)); if (o.yields) ok = ok.and(d.greaterThanEqual(o.yields)); if (o.alpha && !o.glass) ok = ok.and(fract(d.mul(7.13).add(0.37)).lessThan(o.alpha)); return ok.and(seen.lessThan(1)); })(); m.maskShadowNode = visible([]);
  // place in level units: baked meshes are stored 0..1 and scaled by `unit`
  const P: N = (positionLocal as N).mul(K.w);
  m.colorNode = Fn(() => {
    const V = normalize(cameraPosition.sub(positionWorld)).toVar(), N0 = (o.normal ? normalize(modelWorldMatrix.mul(vec4(o.normal, 0)).xyz) : normalize(normalWorldGeometry as N)).toVar(); if (o.side === THREE.DoubleSide) N0.assign(N0.mul(faceDirection));
    const toW = (g: N): N => modelWorldMatrix.mul(vec4(g, 0)).xyz.div(L.scale.mul(K.w));
    // detail that keeps its size on screen: two neighbouring octaves cross-fade as the camera descends
    const oct = log2(L.px.mul(26)), f0 = floor(oct), fr = oct.sub(f0), l0 = exp(f0.mul(0.6931472)), l1 = l0.mul(2); const kd = o.kind ?? 'soft'; const d0 = detail(P.div(l0), kd), d1 = detail(P.div(l1).add(3.7), kd), d2 = detail(P.div(l1.mul(4)).add(1.3), 'soft');
    const g = d0.xyz.mul(fr.oneMinus()).add(d1.xyz).add(d2.xyz.mul(0.7).mul(fr.mul(0.5).add(0.5))).toVar(); const hgt = d0.w.mul(fr.oneMinus()).add(d1.w).add(d2.w.mul(0.8)).toVar();
    const gW = toW(g).toVar(); const amp = C.y.mul(kDetail).mul(0.36); const Nn: N = (normalize as any)(N0.sub(gW.sub(N0.mul(dot(gW, N0))).mul(amp))).toVar();
    const cav = surf.z.sub(0.5).mul(2).toVar(); const ao = saturate(surf.x.mul(o.aoNode ?? 1).mul(float(1).add(hgt.mul(amp).mul(1.1)))).toVar();
    let base: N = (o.color ?? A.xyz).toVar(); const vr = C.w; base.assign(base.mul(float(1).add(d2.w.mul(vr).mul(0.9)).add(hgt.mul(vr).mul(0.35)).add(mid.y.sub(0.5).mul(vr).mul(0.7)))); if (o.tint) base.assign(base.mul(o.tint)); const tz: N = vec3(1).toVar(); if (o.tintZ) tz.assign(o.tintZ(P.add(K.xyz), mid, is)); if (o.tintV) tz.assign(tv); base.assign(base.mul(tz)); base.assign(max(base, 0.002));
    const sss = B.xyz, tr = B.w, rough = clamp(A.w.add(hgt.mul(0.18)), 0.12, 1), thin = (o.thick ?? surf.y).oneMinus().toVar();
    const Ld = U.key, ndl = dot(Nn, Ld).toVar(), ndv = saturate(dot(Nn, V)).toVar(), nd0 = saturate(dot(N0, V)); const sh = o.shadow === false ? (float(1) as N) : (shadowOf as any)().toVar();
    // --- lit specimen
    const wrap = tr.mul(0.55).add(0.12); /* red light travels furthest inside, so it sees the least of the fine relief */ const ndS = mix(vec3(ndl), vec3(dot(N0, Ld)), vec3(0.85, 0.5, 0.3).mul(U.film.x).mul(U.wet).mul(saturate(tr.mul(1.6)))); const lam: N = saturate(ndS.add(wrap).div(wrap.add(1))); const lamS = mix(lam, pow(lam, vec3(0.62, 1.05, 1.25)), tr);                 // red spreads further round the terminator
    const shC = mix(vec3(sh), mix(mix(sss, vec3(dot(sss, vec3(0.3, 0.5, 0.2))), 0.45).mul(0.6), vec3(1), sh), tr.mul(0.7)); const aoC = pow(vec3(ao), vec3(1).sub(base.mul(0.62)));                                                     // light that bounced keeps the colour of the tissue
    const amb = mix(U.warm, U.ambient, dot(Nn, U.up).mul(0.5).add(0.5)).add(vec3(0.16, 0.15, 0.14).mul(saturate(dot(Nn, V))));
    const back = pow(saturate(dot(V.negate(), normalize(Ld.add(Nn.mul(0.35))))), 3).mul(0.6).add(pow(ndv.oneMinus(), 2.2).mul(0.55)).mul(thin.mul(0.85).add(0.15)).mul(tr);
    const lit = base.mul(lamS.mul(shC).mul(1.9).mul(ao.mul(0.55).add(0.45)).add(amb.mul(aoC).mul(1.05))).add(sss.mul(back).mul(1.5).mul(sh.mul(0.6).add(0.4)).mul(ao.mul(0.7).add(0.3))).toVar();
    const Hf = normalize(Ld.add(V)), nh = saturate(dot(Nn, Hf)), al = rough.mul(rough), den = nh.mul(nh).mul(al.mul(al).sub(1)).add(1), D = al.mul(al).div(den.mul(den).mul(3.14159)).min(24); const fr0 = pow(ndv.oneMinus(), 5).mul(0.96).add(0.04);
    const spec = D.mul(0.25).mul(fr0).mul(saturate(ndl)).mul(sh).mul(5).div(max(ndv.mul(rough).add(0.25), 0.2)).add(studio(reflect(V.negate(), Nn), rough).mul(fr0).mul(float(1).sub(rough.mul(0.72))).mul(smoothstep(0.05, 0.75, ao))); lit.addAssign(vec3(1).mul(spec).mul(C.x).mul(1.35));
    lit.addAssign(mix(vec3(1), sss, 0.45).mul(pow(nd0.oneMinus(), 3)).mul(C.z).mul(ao.mul(0.8).add(0.2)).mul(0.55)); lit.mulAssign(float(1).add(saturate(cav).mul(0.35)).sub(saturate(cav.negate()).mul(0.32)));
    if (o.glow) lit.addAssign(o.glow);
    { // living matter: light that has been inside comes out again, deeper things show through the surface and slide under it, and a film of fluid lies on top
      const M: N = modelWorldMatrix, e: N = (L.scale as N).mul(K.w), Vl: N = vec3(dot(M.element(0).xyz, V), dot(M.element(1).xyz, V), dot(M.element(2).xyz, V)).div(e); const under = detail(P.sub(Vl.mul(l1.mul(13))).div(l1.mul(2.3)).add(5.1), 'soft').w, soak = saturate(thin.mul(0.8).add(0.2)).mul(tr);
      const body: N = (lit as N).mul((mix as any)(vec3(1), (sss as N).div(max(dot(sss, vec3(0.3, 0.5, 0.2)), 0.05)).mul(0.88), tr.mul(0.2))).mul(under.mul(tr).mul(0.5).add(0.9)); const inner: N = (sss as N).mul(soak).mul(pow(ndv, 1.4).mul(0.3).add(0.12)).mul(under.mul(1.5).add(1).max(0)).mul(ao.mul(0.6).add(0.4)).mul(sh.mul(0.45).add(0.55));
      const Nw: N = (normalize as any)((mix as any)(N0, Nn, 0.2)), nw = saturate(dot(Nw, V)), fw = pow(nw.oneMinus(), 5).mul(0.94).add(0.035), film = saturate(d2.w.mul(1.6).add(0.72)).mul(clamp(C.x, 0.35, 1.2)), hw = saturate(dot(Nw, Hf)), dw = hw.mul(hw).mul(-0.9975).add(1), glint = float(0.0025).div(dw.mul(dw).mul(3.14159)).min(20).mul(fw).mul(1.5).mul(saturate(dot(Nw, Ld).mul(4))).mul(sh);
      const coat: N = studio((reflect as any)(V.negate(), Nw), float(0.12)).mul(fw).mul(1.25).mul(smoothstep(0.1, 0.8, ao)).add(vec3(1, 0.97, 0.93).mul(glint)).mul(film); lit.assign((mix as any)(lit, body.add(inner.mul(U.film.z)).add(coat.mul(U.film.y)), U.wet)); }
    // --- scanning electron microscope: yield rises as the surface turns away, detector up and to the right
    const lum = dot(base, vec3(0.3, 0.5, 0.2)); const edge = float(1).div(ndv.mul(0.93).add(0.16)).sub(0.92); const semI = float(0.17).add(pow(lum, 0.6).mul(0.13)).add(edge.mul(0.095)).add(saturate(dot(Nn, normalize(U.right.mul(0.7).add(U.up.mul(0.6)).sub(U.fwd.mul(0.35))))).mul(0.21)).mul(pow(ao, 0.95).mul(0.9).add(0.1)).mul(float(1).add(saturate(cav).mul(0.9)).sub(saturate(cav.negate()).mul(0.45)));
    // --- a thin section: white light (or electrons) through whatever lies in the plane of the cut
    const cut = L.cut as N, face = dot(N0, cut.xyz), away = dot(positionWorld, cut.xyz).sub(cut.w), slab = mix(float(1), smoothstep(-0.34, -0.06, away), L.flat); const solid = o.baked ? smoothstep(0.1, 0.8, face) : smoothstep(-0.2, 0.7, face); const dens = solid.mul(slab).mul(smoothstep(0.02, 0.45, surf.x)).mul(clamp(float(1).add(hgt.mul(0.55)).add(d2.w.mul(0.35)), 0.25, 1.9)).mul(clamp(float(2).sub(dot(tz, vec3(0.34))), 0.45, 1.7)).max(ground.mul(clamp(float(1).add(hgt.mul(0.5)).add(d2.w.mul(0.6)), 0.4, 1.6)).mul(smoothstep(-0.05, 0.05, face.add(0.6)))).toVar();
    const he = vec3(0.93, 0.915, 0.93).mul(exp(ST.xyz.mul(dens).negate())), tem = vec3(float(0.62).mul(exp(ST.w.mul(dens).mul(2.9).negate())));
    return vec4(mix(mix(lit.mul(U.exposure), vec3(semI), U.sem), mix(he, tem, U.tem), U.slide), o.glass ? (o.alpha ?? float(0.3)) : float(1));
  })();
  m.maskNode = visible(handed); if (o.glass) { m.transparent = true; m.depthWrite = false; }
  return m;
}
void bool; void sqrt; void sign; void step; void min; void select; void normalViewGeometry;
