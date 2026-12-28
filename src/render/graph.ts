/**
 * Frame graph, written out by hand so every step is visible:
 *   scene (5 targets) -> scattering -> ambient occlusion (used by the next frame) -> temporal AA or accumulation -> depth of field -> bloom -> film
 */
import { Pipelines, late } from './compile';
import * as THREE from 'three/webgpu';
import {
  Fn, If, Loop, abs, bool, dot, exp, float, floor, fract, int, ivec2, log2, max, min, mix, mrt, normalize, output, pow, select, smoothstep, sqrt, texture, uniform, uv,
  vec2, vec3, vec4, velocity, renderOutput, screenCoordinate, getViewPosition, clamp, cameraProjectionMatrixInverse,
} from './tsl';
import { G, MRT_NODES, aoTexture, octDecode, pixelNoise, unpackAlbedo } from './shared';

const HF = THREE.HalfFloatType;
const quad = new (THREE.QuadMesh as any)();
const mk = (w: number, h: number, o: any = {}) => { const r = new THREE.RenderTarget(w, h, { type: HF, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, ...o }); r.texture.generateMipmaps = false; return r; };
const mat = (n: any, name: string) => { const m = new THREE.NodeMaterial(); m.fragmentNode = n; m.name = name; m.depthTest = m.depthWrite = false; return m; };
const halton = (i: number, b: number) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };

export interface View { scene: THREE.Scene; camera: THREE.PerspectiveCamera; enabled: () => boolean; mode: 'replace' | 'overlay'; exposure?: number; dof?: { focus: number; aperture: number }; onBefore?: (dt: number) => void; raw?: boolean; render?: (renderer: THREE.WebGPURenderer, target: THREE.RenderTarget) => void }
/** opus-micro's hand-over: one finished HDR picture that I cross-fade before the film pass. */
export interface MicroHook { active: boolean; blend: number; blendNode: any; output: any; render(): void; bypass: number }
export interface Tier { ssao: number; sss: number; dof: number; bloom: boolean; scale: number; accumulate: boolean }
export const TIERS: Record<string, Tier> = {
  low: { ssao: 0, sss: 8, dof: 0, bloom: false, scale: 0.7, accumulate: false },
  medium: { ssao: 6, sss: 12, dof: 20, bloom: true, scale: 0.85, accumulate: false },
  high: { ssao: 9, sss: 18, dof: 36, bloom: true, scale: 1, accumulate: false },
  ultra: { ssao: 16, sss: 32, dof: 64, bloom: true, scale: 1, accumulate: true },
};

export class Graph {
  tier: Tier = TIERS.high;
  views = new Map<string, View>();
  exposure = uniform(1); focus = uniform(3); aperture = uniform(0); fstopFocal = uniform(0.05); grain = uniform(0.012); vignette = uniform(0.16); warmth = uniform(0);
  micro: MicroHook | null = null; /** picture and share of the microscope; always part of the film pass, so attaching it compiles nothing */
  private micPic: any = texture(mk(1, 1).texture); private micMix = uniform(0); private bypass = uniform(0); private rawOn = uniform(0);
  frozen = false;                                 // true: nothing in the scene moves, so accumulate
  private n = 0; private jitterIndex = 0; private histReset = true; private since = 0;
  private scenePass!: THREE.RenderTarget; private sssRT!: THREE.RenderTarget; private ao!: THREE.RenderTarget; private aoRaw!: THREE.RenderTarget; private hist: THREE.RenderTarget[] = []; private dofRT!: THREE.RenderTarget; private pickRT = mk(1, 1, { type: THREE.FloatType, count: 2, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  private bloomRT: THREE.RenderTarget[] = [];
  private w = 0; private h = 0; private mrtNode: any;
  private T: Record<string, any> = {}; private M: Record<string, THREE.NodeMaterial> = {};
  private U = { still: uniform(0), blend: uniform(0.1), first: uniform(0), res: uniform(new THREE.Vector2(1, 1)), projInv: uniform(new THREE.Matrix4()), proj: uniform(new THREE.Matrix4()), camWorld: uniform(new THREE.Matrix4()), near: uniform(0.01), far: uniform(60), pick: uniform(new THREE.Vector2()), mmToPx: uniform(1), bloomPx: uniform(new THREE.Vector2()), aoRadius: uniform(0.12), aoOn: uniform(1), eyes: uniform(new THREE.Vector4()), lids: uniform(new THREE.Vector2()) };
  private lastCam = new THREE.Matrix4(); private lastProj = new THREE.Matrix4();
  readonly pipes: Pipelines;
  constructor(private renderer: THREE.WebGPURenderer) {
    this.pipes = new Pipelines(renderer);
    this.mrtNode = mrt({ output, ...MRT_NODES() } as any);
  }
  private build(w: number, h: number) {
    for (const r of [this.scenePass, this.sssRT, this.ao, this.aoRaw, this.dofRT, ...this.hist, ...this.bloomRT]) r?.dispose();
    this.w = w; this.h = h; this.U.res.value.set(w, h);
    const s = (this.scenePass = mk(w, h, { count: 5, depthBuffer: true }));
    ['output', 'sss', 'gbuf', 'velocity', 'albedo'].forEach((n, i) => { s.textures[i].name = n; });
    s.textures[2].minFilter = s.textures[2].magFilter = THREE.NearestFilter;
    s.textures[3].format = THREE.RGFormat;
    s.textures[4].format = THREE.RedFormat; s.textures[4].type = THREE.FloatType; s.textures[4].minFilter = s.textures[4].magFilter = THREE.NearestFilter;
    s.depthTexture = new THREE.DepthTexture(w, h, THREE.FloatType); s.depthTexture.name = 'depth';
    this.sssRT = mk(w, h); this.ao = mk(Math.ceil(w / 2), Math.ceil(h / 2), { format: THREE.RedFormat }); this.aoRaw = mk(Math.ceil(w / 2), Math.ceil(h / 2), { format: THREE.RedFormat });
    this.hist = [mk(w, h), mk(w, h)]; this.dofRT = mk(w, h);
    this.bloomRT = [1, 2, 3, 4, 5].map((k) => mk(Math.max(2, w >> k), Math.max(2, h >> k)));
    const tex: Record<string, THREE.Texture> = { col: s.textures[0], sss: s.textures[1], gbuf: s.textures[2], vel: s.textures[3], alb: s.textures[4], depth: s.depthTexture!, lit: this.sssRT.texture, aoRaw: this.aoRaw.texture, hist: this.hist[0].texture, taa: this.hist[1].texture, dof: this.dofRT.texture, src: this.hist[0].texture, bloom: this.bloomRT[0].texture }; this.histReset = true;
    /* another size is no reason to compile every pass again: the same programs read the new pictures */
    if (this.madeFor === this.tier) { for (const k in tex) this.T[k].value = tex[k]; return; }
    this.madeFor = this.tier; this.T = Object.fromEntries(Object.entries(tex).map(([k, t]) => [k, texture(t)]));
    this.materials();
  }
  private madeFor: Tier | null = null;
  private viewZ = (d: any) => this.U.near.mul(this.U.far).div(this.U.far.sub(d.mul(this.U.far.sub(this.U.near))));   // positive metres
  /** on WebGL2 the clip space runs from -1 to 1 in depth, on WebGPU from 0 to 1 */
  private viewPos = (p: any, d: any) => { const c = vec4(p.x.mul(2).sub(1), p.y.oneMinus().mul(2).sub(1), (this.renderer as any).backend?.isWebGLBackend ? d.mul(2).sub(1) : d, 1); const v = this.U.projInv.mul(c); return v.xyz.div(v.w); };
  private materials() {
    const { T, U } = this; for (const m of Object.values(this.M)) m.dispose();
    const N = this.tier.sss;
    /* Burley normalized diffusion, importance sampled on the widest (red) channel, bilateral in depth. */
    this.M.sss = mat(Fn(() => {
      const p = uv(), c = T.col.sample(p), s = T.sss.sample(p).toVar();
      const out = vec3(c.rgb.add(s.rgb)).toVar();
      If(s.a.greaterThan(0.001), () => {
        const alb = unpackAlbedo(T.alb.load(ivec2(p.mul(U.res))).r).max(0.012).toVar();
        const z = this.viewZ(T.depth.load(ivec2(p.mul(U.res))).r).toVar();
        const rgbD = vec3(1.0, 0.44, 0.29).mul(s.a);                                       // millimetres per channel: blood lets red travel furthest
        const pxPerMm = U.mmToPx.div(z).toVar();
        const dmax = rgbD.x, prof = (r: any, d: any) => exp(r.negate().div(d)).add(exp(r.negate().div(d.mul(3)))).div(d);
        const acc = s.rgb.div(alb).mul(prof(float(0.02), rgbD)).mul(0.0).toVar(), wsum = vec3(0).toVar();
        const phi = pixelNoise(5).mul(6.2831853), off = pixelNoise(9);
        If(dmax.mul(pxPerMm).greaterThan(0.35), () => {
          Loop({ start: int(0), end: int(N), type: 'int', condition: '<' }, ({ i }: any) => {
            const x = float(i).add(off).div(N).mul(0.985);
            // inverse CDF of the Burley profile (Golubev 2018 closed form)
            const uu = x.oneMinus(), g = float(1).add(uu.mul(4).mul(uu.mul(2).add(sqrt(uu.mul(uu).mul(4).add(1))))), g13 = pow(g, -1 / 3), t = float(1).add(g.mul(g13)).add(g13);
            const r = log2(t.div(uu.mul(4))).mul(3 / 1.4426950408889634).mul(dmax).toVar();
            const a = float(i).mul(2.39996323).add(phi), o = vec2(a.cos(), a.sin()).mul(r).mul(pxPerMm).div(U.res);
            const q = p.add(o), ip = ivec2(q.mul(U.res)), s2 = T.sss.load(ip), z2 = this.viewZ(T.depth.load(ip).r);
            const dz = z2.sub(z).mul(1000), rr = sqrt(r.mul(r).add(dz.mul(dz)));
            const pdf = prof(r, dmax), wgt = prof(rr, rgbD).div(pdf).mul(select(s2.a.greaterThan(0.001), float(1), float(0)));
            const e2 = s2.rgb.div(unpackAlbedo(T.alb.load(ip).r).max(0.012));
            acc.addAssign(e2.mul(wgt)); wsum.addAssign(wgt);
          });
          const e = select(wsum.greaterThan(vec3(0.001)), acc.div(max(wsum, vec3(0.001))), s.rgb.div(alb));
          out.assign(c.rgb.add(e.mul(alb)));
        });
      });
      return vec4(out, c.a);
    })(), 'LH scatter');
    /* Horizon-based ambient occlusion at half resolution. */
    const S = Math.max(4, this.tier.ssao);
    this.M.ao = mat(Fn(() => {
      const p = uv(), ip = ivec2(p.mul(U.res)), d = T.depth.load(ip).r.toVar(), res = float(1).toVar();
      If(d.lessThan(1), () => {
        const P = this.viewPos(p, d).toVar(), V = P.negate().normalize().toVar(), Nn = octDecode(T.gbuf.load(ip).xy).toVar();
        const rad = U.aoRadius, rpx = rad.mul(U.mmToPx).mul(1000).div(P.z.negate()).min(U.res.y.mul(0.25)).toVar();
        const ang = pixelNoise(11).mul(Math.PI), jit = pixelNoise(13), sumAO = float(0).toVar();
        for (let k = 0; k < 2; k++) {
          const a = ang.add(k * Math.PI / 2), dir = vec2(a.cos(), a.sin());
          const occ = (sgn: number) => {
            const h = float(0.0).toVar();
            Loop({ start: int(0), end: int(S), type: 'int', condition: '<' }, ({ i }: any) => {
              const t = float(i).add(jit).add(0.08).div(S), o = dir.mul(sgn).mul(t.mul(t).mul(rpx).add(1.5)).div(U.res), q = p.add(o), dq = T.depth.load(ivec2(q.mul(U.res).clamp(vec2(0), U.res.sub(1)))).r;
              const D = this.viewPos(q, dq).sub(P), L = D.length().max(1e-5), cosv = dot(D.div(L), Nn).sub(0.03), fall = L.div(rad).pow(2).oneMinus().max(0);
              h.assign(max(h, cosv.mul(fall)));
            });
            return h;
          };
          const h1 = occ(1), h2 = occ(-1);
          sumAO.addAssign(h1.mul(h1).add(h2.mul(h2)).mul(0.5));
        }
        res.assign(sumAO.mul(0.5).oneMinus().clamp(0, 1));
      });
      return vec4(res, 0, 0, 1);
    })(), 'LH ao');
    /* Each point looked in two random directions only. The mean of 3 x 3 neighbours on the same surface takes the grain out before anything reads it: on a swinging leg there is no old picture that could. */
    this.M.aoSoft = mat(Fn(() => {
      const ip = ivec2(uv().mul(U.res).div(2)), mx = ivec2(U.res.div(2).ceil()).sub(1), full = (q: any) => this.viewZ(T.depth.load(q.mul(2).add(1).min(ivec2(U.res).sub(1))).r), z = full(ip).toVar(), sum = float(0).toVar(), ws = float(0).toVar();
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) { const q = ip.add(ivec2(x, y)).clamp(ivec2(0), mx), w = smoothstep(0.02, 0.006, abs(full(q).sub(z)).div(z)).add(1e-3); sum.addAssign(T.aoRaw.load(q).r.mul(w)); ws.addAssign(w); }
      return vec4(sum.div(ws), 0, 0, 1);
    })(), 'LH ao soft');
    /* Temporal anti-aliasing with variance clipping in YCoCg, or plain accumulation when nothing moves. */
    const ycc = (c: any) => vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))), rgb = (c: any) => vec3(c.x.add(c.y).sub(c.z), c.x.add(c.z), c.x.sub(c.y).sub(c.z));
    const squash = (c: any) => c.div(max(c.x, max(c.y, c.z)).add(1)), unsquash = (c: any) => c.div(max(float(1).sub(max(c.x, max(c.y, c.z))), 1e-4));
    this.M.taa = mat(Fn(() => {
      const p = uv(), ip = ivec2(p.mul(U.res)), mx = ivec2(U.res).sub(1);
      const cur = T.lit.load(ip).rgb.max(0).min(400).toVar(), out = vec3(0).toVar(), zn = float(1).toVar();
      If(U.still.greaterThan(0.5), () => {
        out.assign(mix(T.hist.load(ip).rgb, cur, U.blend)); zn.assign(this.viewZ(T.depth.load(ip).r));
      }).Else(() => {
        const best = float(1).toVar(), bo = ivec2(0).toVar(), m1 = vec3(0).toVar(), m2 = vec3(0).toVar(), lo = vec3(1e5).toVar(), hi = vec3(-1e5).toVar(), dk = vec3(1e5).toVar();
        for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
          const q = ip.add(ivec2(x, y)).clamp(ivec2(0), mx), dd = T.depth.load(q).r;
          If(dd.lessThan(best), () => { best.assign(dd); bo.assign(q); });
          const c = ycc(squash(T.lit.load(q).rgb.max(0).min(400))); m1.addAssign(c); m2.addAssign(c.mul(c)); lo.assign(min(lo, c)); hi.assign(max(hi, c)); If(c.x.lessThan(dk.x), () => { dk.assign(c); });
        }
        const v = select(best.lessThan(1), T.vel.load(bo).xy, vec2(0)).mul(vec2(0.5, -0.5)).toVar();
        const hp = p.sub(v).toVar();
        // 5-tap Catmull-Rom keeps the history sharp
        const tp = hp.mul(U.res), c0 = floor(tp.sub(0.5)).add(0.5), f = tp.sub(c0), w0 = f.mul(f.mul(f.mul(-0.5).add(1)).sub(0.5)), w1 = f.mul(f).mul(f.mul(1.5).sub(2.5)).add(1), w2 = f.mul(f.mul(f.mul(-1.5).add(2)).add(0.5)), w3 = f.mul(f).mul(f.mul(0.5).sub(0.5));
        const w12 = w1.add(w2), t12 = c0.add(w2.div(w12)).div(U.res), t0 = c0.sub(1).div(U.res), t3 = c0.add(2).div(U.res);
        const hs = vec3(0).toVar(), ws = float(0).toVar();
        const tap = (a: any, w: any) => { hs.addAssign(T.hist.sample(a).rgb.mul(w)); ws.addAssign(w); };
        tap(vec2(t12.x, t0.y), w12.x.mul(w0.y)); tap(vec2(t0.x, t12.y), w0.x.mul(w12.y)); tap(t12, w12.x.mul(w12.y)); tap(vec2(t3.x, t12.y), w3.x.mul(w12.y)); tap(vec2(t12.x, t3.y), w12.x.mul(w3.y));
        const hist = ycc(squash(hs.div(ws).max(0))).toVar();
        const spd = v.mul(U.res).length();
        /* Same surface as last frame (its distance is kept in alpha): believe the history more, or hairs thinner than a pixel, which only show up in some frames, are thrown away each time. */
        zn.assign(this.viewZ(best)); const zp = T.hist.load(ivec2(tp).clamp(ivec2(0), mx)).a, same = smoothstep(0.012, 0.004, abs(zp.sub(zn)).div(zn)).mul(smoothstep(1, 10, spd).mul(0.75).oneMinus()).toVar();
        /* lids are as far away as the eye they slide over: while they move, no old picture is trusted there */
        const near = (c: any) => smoothstep(U.lids.y, U.lids.y.mul(0.7), p.sub(c).mul(vec2(U.res.x.div(U.res.y), 1)).length()); same.mulAssign(max(near(U.eyes.xy), near(U.eyes.zw)).mul(U.lids.x).oneMinus());
        /* A surface that was hidden a moment ago: the old picture there is of something else. One dark hair among the nine pixels would widen the range so far that the old dark colour comes through as a square; so the darkest of them is left out of it. */
        const fresh = same.oneMinus().mul(smoothstep(0.5, 3, spd)).toVar(), nn = float(9).sub(fresh), mean = m1.sub(dk.mul(fresh)).div(nn).toVar(), sig = sqrt(m2.sub(dk.mul(dk).mul(fresh)).div(nn).sub(mean.mul(mean)).max(0)).toVar();
        const g = mix(float(1.5), float(0.85), smoothstep(0, 12, spd)).mul(same.mul(1.5).add(1)), wa = mean.sub(sig.mul(g)), wb = mean.add(sig.mul(g));
        const a = mix(max(wa, lo), wa, same), b = mix(min(wb, hi), wb, same), cc = a.add(b).mul(0.5), e = b.sub(a).mul(0.5).add(1e-4);
        const dv = hist.sub(cc), k = max(abs(dv.x.div(e.x)), max(abs(dv.y.div(e.y)), abs(dv.z.div(e.z)))).max(1);
        const clipped = cc.add(dv.div(k));
        const off = hp.x.lessThan(0).or(hp.x.greaterThan(1)).or(hp.y.lessThan(0)).or(hp.y.greaterThan(1));
        const al = select(off, float(1), max(U.blend.mul(same.mul(0.45).oneMinus()), max(smoothstep(0, 40, spd).mul(0.12), U.first)));
        out.assign(unsquash(rgb(mix(clipped, ycc(squash(cur)), al)).max(0).min(0.9975)));
      });
      return vec4(out, zn);
    })(), 'LH taa');
    /* Depth of field: scatter-as-gather over a disc, before the temporal pass, which averages its grain away. */
    const D = Math.max(8, this.tier.dof);
    const coc = (z: any) => this.aperture.mul(this.fstopFocal).mul(z.sub(this.focus)).div(max(z.mul(this.focus.sub(this.fstopFocal)), 1e-4)).div(0.024).mul(U.res.y).mul(0.5);   // signed blur radius in pixels, aperture = lens diameter in metres
    this.M.dof = mat(Fn(() => {
      const p = uv(), z = this.viewZ(T.depth.load(ivec2(p.mul(U.res))).r), c0 = T.lit.sample(p).rgb.max(0).min(400);
      const cc = coc(z).clamp(-26, 26).toVar(), big = abs(cc).toVar();
      /* search only as far as blur really reaches here: a small disc gets all the samples and stays free of grain */
      const fg = float(0).toVar();                                                                          // blur radius of something nearer that reaches this point
      for (const [r, n, o] of [[2, 6, 0.25], [5, 6, 0], [13, 6, 0.5], [24, 8, 0.2]]) for (let i = 0; i < n; i++) { const a = ((i + o) / n) * Math.PI * 2, q = p.add(vec2(Math.cos(a) * r, Math.sin(a) * r).div(U.res)).clamp(0, 1), zi = this.viewZ(T.depth.load(ivec2(q.mul(U.res).min(U.res.sub(1)))).r), ci = abs(coc(zi)).min(26); const hit = select(zi.lessThan(z.mul(0.985)).and(ci.greaterThan(r * 0.6)), ci, float(0)); fg.assign(max(fg, hit)); big.assign(max(big, hit)); }
      /* A slightly soft body before a far, very soft background: the wide disc hits the body only once or twice, which drew a thin dark orange line along its outline. The body gets its own small disc and is laid over the rest. */
      const split = fg.greaterThan(0.3).and(fg.lessThan(abs(cc).mul(0.6))).toVar();
      const R = big.add(0.8).min(26).toVar(), acc = c0.toVar(), w = float(1).toVar(), phi = pixelNoise(21).mul(6.2831853);
      Loop({ start: int(0), end: int(D), type: 'int', condition: '<' }, ({ i }: any) => {
        const r = sqrt(float(i).add(0.5).div(D)).mul(R), a = float(i).mul(2.39996323).add(phi), q = p.add(vec2(a.cos(), a.sin()).mul(r).div(U.res)).clamp(0, 1);
        const zi = this.viewZ(T.depth.load(ivec2(q.mul(U.res).min(U.res.sub(1)))).r), ci = coc(zi).clamp(-26, 26);
        const s = select(zi.greaterThan(z), min(abs(ci), abs(cc)), abs(ci));                                 // background never bleeds over a sharp foreground
        const k = smoothstep(r.sub(0.9), r.add(0.9), s).mul(select(split.and(zi.lessThan(z.mul(0.985))), float(0), float(1)));
        acc.addAssign(mix(acc.div(w), T.lit.sample(q).rgb.max(0).min(400), k)); w.addAssign(1);
      });
      const res = mix(c0, acc.div(w), smoothstep(0.35, 1.1, big)).toVar();                                  // what is in focus stays untouched
      If(split, () => {
        const fc = vec3(0).toVar(), fw = float(0).toVar(), n = 12;
        Loop({ start: int(0), end: int(n), type: 'int', condition: '<' }, ({ i }: any) => {
          const r = sqrt(float(i).add(0.5).div(n)).mul(fg), a = float(i).mul(2.39996323).add(phi), q = p.add(vec2(a.cos(), a.sin()).mul(r).div(U.res)).clamp(0, 1);
          const zi = this.viewZ(T.depth.load(ivec2(q.mul(U.res).min(U.res.sub(1)))).r), on = select(zi.lessThan(z.mul(0.985)), float(1), float(0));
          fc.addAssign(T.lit.sample(q).rgb.max(0).min(400).mul(on)); fw.addAssign(on);
        });
        res.assign(mix(res, fc.div(max(fw, 1)), fw.div(n).mul(smoothstep(0.35, 1.1, fg))));
      });
      return vec4(res, 1);
    })(), 'LH dof');
    const box = (t: any, p: any, px: any) => { let s: any = t.sample(p).mul(4); for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) s = s.add(t.sample(p.add(vec2(x, y).mul(px)))); return s.div(8); };
    this.M.down = mat(box(T.src, uv(), U.bloomPx), 'LH bloom down');
    this.M.up = mat(box(T.src, uv(), U.bloomPx.mul(1.5)), 'LH bloom up'); this.M.up.blending = THREE.CustomBlending; (this.M.up as any).blendSrc = THREE.OneFactor; (this.M.up as any).blendDst = THREE.OneFactor; this.M.up.transparent = true;
    /* Film response: AgX base, slight toe and saturation shaping, halation, grain that sits in the midtones, soft vignette. */
    this.M.film = mat(Fn(() => {
      const p = uv(), src = T.src.sample(p).rgb, b = T.bloom.sample(p).rgb.div(5);
      let c: any = src.add(b.sub(src).max(-1).mul(this.tier.bloom ? float(0.035).mul(this.rawOn.oneMinus()) : 0));
      c = mix(c, this.micPic.sample(p).rgb, this.micMix);
      const plain = c.clamp(0, 1).pow(1 / 2.2);
      const q = p.sub(0.5), vig = float(1).sub(dot(q, q).mul(this.vignette).mul(1.6));
      c = c.mul(vig).mul(this.exposure).mul(vec3(this.warmth.mul(0.06).add(1), 1, this.warmth.mul(-0.07).add(1)));
      let o: any = agx(c);
      const n = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy.add(G.frame.mod(97).mul(3.7)), vec2(0.06711056, 0.00583715))))).sub(0.5), n2 = fract(float(52.9829189).mul(fract(dot(screenCoordinate.yx.add(G.frame.mod(89).mul(7.1)), vec2(0.06711056, 0.00583715))))).sub(0.5);
      const l = dot(o, vec3(0.3, 0.59, 0.11));
      o = o.add(n.add(n2).mul(this.grain).mul(l.oneMinus().mul(l).mul(3).add(0.18))).add(n.div(255));
      return vec4(mix(o, plain, max(this.bypass, this.rawOn)), 1);
    })(), 'LH film');
    /* Picking: world position + id, and world normal, for one pixel. */
    this.M.pick = mat(Fn(() => {
      const ip = ivec2(U.pick), d = T.depth.load(ip).r, g = T.gbuf.load(ip), p = vec2(ip).add(0.5).div(U.res);
      const wp = U.camWorld.mul(vec4(this.viewPos(p, d), 1)).xyz;
      return vec4(wp, select(d.lessThan(1), floor(g.z).mul(256).add(g.w).add(0.25), float(0)));
    })(), 'LH pick');
    this.M.pickN = mat(Fn(() => { const ip = ivec2(U.pick); return vec4(U.camWorld.mul(vec4(octDecode(T.gbuf.load(ip).xy), 0)).xyz, 1); })(), 'LH pick normal');
  }
  private resize() { const size = this.renderer.getDrawingBufferSize(new THREE.Vector2()).multiplyScalar(this.tier.scale), w = Math.max(8, Math.floor(size.x)), h = Math.max(8, Math.floor(size.y)); if (w !== this.w || h !== this.h) this.build(w, h); return [w, h]; }
  setTier(name: string) { this.tier = TIERS[name] ?? TIERS.high; this.w = 0; }
  /** false: its pipeline is still being compiled and nothing was drawn */
  private run(m: THREE.NodeMaterial, rt: THREE.RenderTarget | null) { const k = this.pipes.missing; this.renderer.setRenderTarget(rt); quad.material = m; quad.render(this.renderer); return this.pipes.missing === k; }
  private active(): View | null { for (const v of this.views.values()) if (v.mode === 'replace' && v.enabled()) return v; return null; }
  attachMicro(m: MicroHook) { this.micro = m; }
  reset() { this.histReset = true; this.n = 0; }
  /** something other than the camera still moves: start the still over */
  hold() { this.n = 0; }

  /** true while something is still being compiled: the last whole picture stands still, or a new part is not in it yet */
  get waiting() { return this.held > 0 || this.pipes.soft > 0; }
  /** ms for which the last whole picture has been standing because programs of the new one are still being compiled; 0 while pictures are drawn */
  get heldMs() {
    if (this.still) return performance.now() - this.held + (this.gl ? 401 : 0);
    return this.gl && (this.held > 0 || this.ahead > 0) ? 401 : 0;                    // WebGL2: the browser stands still for seconds while it builds programs, with no picture in between to say so. The line has to be there before, and as long as anything is missing
  }
  /** WebGL2 only: something with many new programs is about to be drawn. Called at the press, some pictures before the work begins, so that the line "Preparing the view" is on the screen when the browser stops drawing. */
  expect() { if (this.gl) this.ahead = 45; }
  private ahead = 0;
  private get gl() { return !!(this.renderer as any).backend?.isWebGLBackend; }
  private still = false;
  /** whole pictures since the start, up to 4 */
  boot = 0; private held = 0; private whole = false;
  /** Asks for the pipelines of all full-screen passes while the files still load; `render` finds them ready. */
  warm() {
    this.resize(); const t = this.hist[0], b = this.bloomRT[0]; this.pipes.begin(); this.T.lit.value = this.sssRT.texture; this.T.src.value = this.sssRT.texture; this.T.hist.value = this.hist[1].texture;
    this.run(this.M.sss, this.sssRT); this.run(this.M.ao, this.aoRaw); this.run(this.M.aoSoft, this.ao); if (this.tier.dof) this.run(this.M.dof, this.dofRT); this.run(this.M.taa, t); if (b) { this.run(this.M.down, b); this.run(this.M.up, b); } this.run(this.M.film, null); this.run(this.M.pick, this.pick1); this.run(this.M.pickN, this.pick2); this.pipes.end();
  }
  /** Draws until nothing is missing: the first picture anybody sees is a whole one. Gives up after `ms`, then the rest joins as it gets ready. */
  async first(scene: THREE.Scene, camera: THREE.PerspectiveCamera, ms: number) {
    /* parts nobody can see from there are not even asked for yet, so that they do not take the compiler's time from the rest */
    const end = performance.now() + ms, off = new Map<THREE.Object3D, THREE.Object3D | null>(), hide = () => scene.traverse((o) => { if (late(o) && o.visible) { off.set(o, o.parent); o.visible = false; } });
    do { hide(); this.render(scene, camera, 0); if (!this.pipes.missing) break; await Promise.race([this.pipes.idle(), new Promise((ok) => setTimeout(ok, 400))]); } while (performance.now() < end);
    off.forEach((up, o) => { o.visible = true; if (!o.parent && up) { up.add(o); setTimeout(() => o.removeFromParent(), 12000); } });
  }
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, dt: number) {
    if (this.ahead) this.ahead--;
    const r = this.renderer, v = this.active(); if (v) { v.onBefore?.(dt); scene = v.scene; camera = v.camera; }
    const [w, h] = this.resize();
    const mic = this.micro, mb = mic ? mic.blend : 0; if (mic && mb > 0) { mic.render(); const pic = mic.output?.value; if (pic) this.micPic.value = pic; } this.micMix.value = mb;
    this.bypass.value = mic ? mic.bypass * mb : 0; this.rawOn.value = v?.raw ? 1 : 0;
    if (mb >= 1 || v?.raw || v?.render) {
      const t = this.hist[0]; if (mb >= 1) { this.held = 0; this.still = false; this.pipes.soft = 0; }          // nothing of the body is drawn: whatever it was still waiting for holds no picture any more
      if (mb < 1) { const auto = r.autoClear; r.autoClear = true; if (v!.render) v!.render(r, t); else { r.setRenderTarget(this.scenePass); r.render(scene, camera); this.T.lit.value = this.scenePass.textures[0]; } r.autoClear = auto; }
      this.T.src.value = v?.raw && !v.render && mb < 1 ? this.scenePass.textures[0] : t.texture; this.T.lit.value = this.sssRT.texture; this.run(this.M.film, null); this.histReset = true; return;
    }
    camera.updateMatrixWorld();
    const moved = !this.lastCam.equals(camera.matrixWorld) || !this.lastProj.equals(camera.projectionMatrix);
    /* a jump of the camera leaves nothing of the old picture: start over, or the first noisy picture stays in the average for 0.2 s */
    const e = camera.matrixWorld.elements, l = this.lastCam.elements; if (Math.hypot(e[12] - l[12], e[13] - l[13], e[14] - l[14]) > Math.max(0.3, 12 * dt) || e[8] * l[8] + e[9] * l[9] + e[10] * l[10] < 0.94) this.histReset = true;
    this.since = this.histReset ? 0 : this.since + 1; this.U.first.value = this.since < 16 ? 1 / (this.since + 1) : 0;
    this.lastCam.copy(camera.matrixWorld); this.lastProj.copy(camera.projectionMatrix);
    if (moved || !this.frozen || !this.tier.accumulate) this.n = 0; else this.n++;
    const still = this.n > 1;
    G.frame.value = (G.frame.value + 1) % 65536;
    this.U.still.value = still ? 1 : 0; this.U.blend.value = this.histReset ? 1 : still ? 1 / Math.min(this.n, 512) : Math.min(0.2, Math.max(0.06, 1 - Math.exp(-dt / 0.2)));          // a memory of 0.2 s, not of so many frames: at 8 pictures a second shadows would trail for more than a second
    this.U.near.value = camera.near; this.U.far.value = camera.far; this.U.camWorld.value.copy(camera.matrixWorld);
    this.U.mmToPx.value = (h / 2) / Math.tan(camera.fov * Math.PI / 360) / 1000;                     // pixels per mm at 1 m
    // jitter
    const proj = camera.projectionMatrix.clone(), inv = camera.projectionMatrixInverse.clone();
    (velocity as any).setProjectionMatrix(proj);
    this.jitterIndex = (this.jitterIndex + 1) % (still ? 1024 : 16);
    const jx = halton(this.jitterIndex + 1, 2) - 0.5, jy = halton(this.jitterIndex + 1, 3) - 0.5;
    camera.projectionMatrix.premultiply(new THREE.Matrix4().makeTranslation(2 * jx / w, 2 * jy / h, 0)); camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    this.U.projInv.value.copy(camera.projectionMatrixInverse); this.U.proj.value.copy(camera.projectionMatrix);
    const la = scene.userData.lidArea as { at: THREE.Vector3[]; busy: number } | undefined; this.U.lids.value.x = 0;
    if (la && la.busy > 0) { const q = la.at.map((c) => { const e = c.clone().applyMatrix4(camera.matrixWorldInverse), z = -e.z; e.applyMatrix4(camera.projectionMatrix); return { x: e.x * 0.5 + 0.5, y: 0.5 - e.y * 0.5, z }; }), z = Math.min(q[0].z, q[1].z); if (z > 0.02) { this.U.eyes.value.set(q[0].x, q[0].y, q[1].x, q[1].y); this.U.lids.value.set(Math.min(1, la.busy * 1.5), (0.026 * camera.projectionMatrix.elements[5]) / (2 * z)); } }
    const auto = r.autoClear; r.autoClear = true; this.pipes.begin();
    r.setRenderTarget(this.scenePass); r.setMRT(this.mrtNode); r.render(scene, camera); r.setMRT(null);
    camera.projectionMatrix.copy(proj); camera.projectionMatrixInverse.copy(inv); (velocity as any).setProjectionMatrix(null);
    /* something is still being compiled: the last whole picture stays on screen instead of one with a hole in it. Long only if a part would vanish that was there before; a new part (blood, the wall of a wound) may join a moment later. */
    if (this.pipes.missing && (performance.now() - (this.held ||= performance.now()) < (this.pipes.lost || !this.boot ? 25000 : 1500) || this.pipes.vital)) { this.still = true; this.n = 0; this.pipes.end(); r.autoClear = auto; return; }
    this.still = false;
    if (!this.pipes.missing) this.held = 0; if (this.boot < 4) this.boot++;
    /* At the start the first picture needs only the scene and the film pass; scattering, occlusion, depth of field, temporal filter and glow join as their pipelines get ready (`waiting` stays true until then).
     * Once every pass has been drawn, one that turns up later (another quality) is compiled in line: without it the screen would be black. */
    this.pipes.on = !this.whole; const parts = this.pipes.missing;
    let lit: THREE.Texture = this.run(this.M.sss, this.sssRT) ? this.sssRT.texture : this.scenePass.textures[0]; this.T.lit.value = lit;
    if (this.tier.ssao) { const ok = this.run(this.M.ao, this.aoRaw), soft = this.run(this.M.aoSoft, this.ao); aoTexture.value = this.ao.texture; G.aoOn.value = ok && soft ? 1 : 0; } else G.aoOn.value = 0;
    const ap = v?.dof ? v.dof.aperture : this.aperture.value; if (v?.dof) { this.aperture.value = v.dof.aperture; this.focus.value = v.dof.focus; }
    this.fstopFocal.value = 0.012 / Math.tan(camera.fov * Math.PI / 360);                          // focal length for a 24 mm high sensor
    if (this.tier.dof && ap > 0 && this.run(this.M.dof, this.dofRT)) this.T.lit.value = lit = this.dofRT.texture;
    const [a, b] = this.hist; this.T.hist.value = a.texture; let src = lit; if (this.run(this.M.taa, b)) { this.hist = [b, a]; this.T.taa.value = src = b.texture; this.histReset = false; } this.T.lit.value = this.sssRT.texture;
    if (this.tier.bloom) {
      let s = src, sw = b.width, sh = b.height; for (const t of this.bloomRT) { this.T.src.value = s; this.U.bloomPx.value.set(1 / sw, 1 / sh); this.run(this.M.down, t); s = t.texture; sw = t.width; sh = t.height; }
      r.autoClear = false; for (let i = this.bloomRT.length - 1; i > 0; i--) { this.T.src.value = this.bloomRT[i].texture; this.U.bloomPx.value.set(1 / this.bloomRT[i].width, 1 / this.bloomRT[i].height); this.run(this.M.up, this.bloomRT[i - 1]); } r.autoClear = true;
    }
    const late_ = this.pipes.missing - parts; this.T.src.value = src; const film = this.run(this.M.film, null); this.pipes.missing = film ? parts : parts + 1; this.pipes.soft += late_; if (film && !late_) this.whole = true; this.pipes.end();
    r.autoClear = auto;
  }
  async pick(x: number, y: number) {
    if (!this.w) return null; this.U.pick.value.set(Math.min(this.w - 1, Math.max(0, Math.floor(x * this.w))), Math.min(this.h - 1, Math.max(0, Math.floor(y * this.h))));
    const prev = this.renderer.getRenderTarget(); const rt = this.pick1, rn = this.pick2;
    this.run(this.M.pick, rt); this.run(this.M.pickN, rn); this.renderer.setRenderTarget(prev);
    const [p, n] = await Promise.all([this.renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1), this.renderer.readRenderTargetPixelsAsync(rn, 0, 0, 1, 1)]) as any[];
    if (!(p[3] >= 0.2)) return null;
    return { id: Math.floor(p[3]), point: [p[0], p[1], p[2]] as [number, number, number], normal: [n[0], n[1], n[2]] as [number, number, number] };
  }
  private pick1 = mk(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }); private pick2 = mk(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
}

/** AgX (Troy Sobotka / Benjamin Wrensch fit) with a slightly punchier look, output already display-encoded. */
const agx = /*@__PURE__*/ Fn(([c]: any) => {
  const m = (a: number[], v: any) => vec3(dot(v, vec3(a[0], a[1], a[2])), dot(v, vec3(a[3], a[4], a[5])), dot(v, vec3(a[6], a[7], a[8])));
  let v: any = m([0.842479062253094, 0.0784335999999992, 0.0792237451477643, 0.0423282422610123, 0.878468636469772, 0.0791661274605434, 0.0423756549057051, 0.0784336, 0.879142973793104], c.max(0));
  v = log2(v.max(1e-10)).clamp(-12.47393, 4.026069).add(12.47393).div(16.5);
  const x2 = v.mul(v), x4 = x2.mul(x2);
  v = x4.mul(x2).mul(15.5).sub(x4.mul(v).mul(40.14)).add(x4.mul(31.96)).sub(x2.mul(v).mul(6.868)).add(x2.mul(0.4298)).add(v.mul(0.1191)).sub(0.00232).toVar();
  const l = dot(v, vec3(0.2126, 0.7152, 0.0722)), L = l.max(0).pow(1.32).mul(1.06).toVar(); v = pow(v.max(0), vec3(1.32)).mul(1.06);
  v = mix(vec3(L), v, smoothstep(0.08, 0.62, L).mul(0.27).add(0.87));                               // the contrast curve alone would turn half-lit skin orange, so the shadows give some colour back
  v = m([1.19687900512017, -0.0980208811401368, -0.0990297440797205, -0.0528968517574562, 1.15190312990417, -0.0989611768448433, -0.0529716355144438, -0.0980434501171241, 1.15107367264116], v);
  return v.clamp(0, 1);
}, { c: 'vec3', return: 'vec3' } as any);
