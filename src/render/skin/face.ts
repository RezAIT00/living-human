import { fetchAsset } from '@/core/assets';
/** Facial shapes on the CPU, blinking, gaze. One small pair of textures carries the summed deltas; every head surface reads them by `hid`. */
import * as THREE from 'three/webgpu';
import { attribute, float, int, ivec2, normalLocal, positionLocal, select, texture, varying, vec4 } from '../tsl';
import type { Ctx } from '../../core/contracts';
import { restBack } from './bones';

const W = 512;
interface Shape { idx: Uint32Array; q: Int16Array; s: number[] }
export interface LidCurve { c: number[]; xa: number; xb: number; up: number[]; lo: number[] }
/** Named expressions as mixes of units. L and R are added automatically for units with a side. */
const MIX: Record<string, Record<string, number>> = {
  smile: { 'mouth-corner-puller': 0.75, 'mouth-retraction': 0.15, cheek_raise_L: 1, cheek_raise_R: 0.9, squint_L: 0.6, squint_R: 0.55, 'eyebrows-left-down': 0.08 }, frown: { 'eyebrows-left-down': 0.8, 'eyebrows-right-down': 0.8, 'mouth-depression': 0.35, squint_L: 0.2, squint_R: 0.2 },
  surprise: { 'eyebrows-left-up': 0.9, 'eyebrows-right-up': 0.9, 'eye-left-opened-up': 0.8, 'eye-right-opened-up': 0.8 }, pain: { 'eyebrows-left-down': 1, 'eyebrows-right-down': 1, squint_L: 1, squint_R: 1, 'nose-compression': 0.7, cheek_raise_L: 0.8, cheek_raise_R: 0.8, 'mouth-upward-retraction': 0.45, 'mouth-retraction': 0.4, blink_L: 0.35, blink_R: 0.35 },
  effort: { 'eyebrows-left-down': 0.6, 'eyebrows-right-down': 0.6, squint_L: 0.6, squint_R: 0.6, 'mouth-compression': 0.6, 'nose-left-dilatation': 0.7, 'nose-right-dilatation': 0.7 }, sad: { 'eyebrows-left-inner-up': 0.8, 'eyebrows-right-inner-up': 0.8, 'mouth-depression': 0.5 },
  fear: { 'eyebrows-left-inner-up': 0.9, 'eyebrows-right-inner-up': 0.9, 'eyebrows-left-up': 0.45, 'eyebrows-right-up': 0.45, 'eye-left-opened-up': 0.9, 'eye-right-opened-up': 0.9, 'mouth-retraction': 0.45, 'nose-left-dilatation': 0.4, 'nose-right-dilatation': 0.4 },
  disgust: { 'nose-compression': 0.8, 'nose-left-elevation': 0.7, 'nose-right-elevation': 0.7, 'mouth-elevation': 0.4 }, brow_raise: { 'eyebrows-left-up': 1, 'eyebrows-right-up': 1 }, wrinkle_nose: { 'nose-compression': 1 }, pucker: { 'mouth-pursing': 1 }, lips_closed: { 'mouth-compression': 0.15 },
  chew_l: { cheek_puff_L: 0.45, 'mouth-compression': 0.25 }, chew_r: { cheek_puff_R: 0.45, 'mouth-compression': 0.25 }, cheek_puff_l: { cheek_puff_L: 1 }, cheek_puff_r: { cheek_puff_R: 1 }, blow: { cheek_puff_L: 0.8, cheek_puff_R: 0.8, 'mouth-pursing': 0.5 }, breath: { 'nose-left-dilatation': 1, 'nose-right-dilatation': 1 },
  aa: {}, ee: { 'mouth-retraction': 0.6 }, oo: { 'mouth-pursing': 0.8, 'mouth-protusion': 0.4 }, mm: { 'mouth-compression': 0.5 }, ff: { 'mouth-elevation': 0.3 },
};
export class Face {
  shapes = new Map<string, Shape>(); want: Record<string, number> = {}; now: Record<string, number> = {}; blink = [0, 0]; gazeV = 0; droop = 0; private last = '';
  pos!: Float32Array; nor!: Float32Array; tp!: THREE.DataTexture; tn!: THREE.DataTexture; private was!: Float32Array; private tw!: THREE.DataTexture; private moved = false; /** 1 while lids or features move, fading over the next frames */ busy = 0; hid!: Float32Array; meta: any; bin!: ArrayBuffer; lids!: Record<'L' | 'R', LidCurve>;
  /** opening of the mouth asked for by speech, 0..1 = 15 degrees at the jaw joint */
  get jaw() { return this.now['aa'] ?? 0; }
  /** opening of the jaw in degrees as the skeleton has it; with `lips_closed` the lips stay shut over it (`lip_seal` in expr.py is made for 5) */
  jawDeg = 0; private doze = 0; private rest = 0;
  /** gaze target in world space, null: he decides */
  lookAt: THREE.Vector3 | null = null; /** what he reaches for at a meal (world space) */ meal: THREE.Vector3 | null = null; gaze = [new THREE.Vector2(), new THREE.Vector2()]; private aim = new THREE.Vector3(0, 1.6, 2); private fix = new THREE.Vector2(); private nextFix = 0; private nextIdle = 14; private idle = new THREE.Vector3(0, 1.55, 3); private camOn = true; private onCam = false; private jump = false;
  private cam0 = new THREE.Vector3(); private settle = 0; private blinkAt = 1.7; private blinkT = -1; private again = false; pupil = 1.9; private hip = 0;
  async load(base: string) {
    const [m, b] = await Promise.all([fetchAsset(base + 'expr.json').then((r) => r.json()), fetchAsset(base + 'expr.bin').then((r) => r.arrayBuffer())]); this.meta = m; this.bin = b; this.lids = m.lids;
    for (const s of m.shapes) this.shapes.set(s.name, { idx: new Uint32Array(b, s.idx, s.n), q: new Int16Array(b, s.data, s.n * 7), s: s.scale });
    this.hid = new Float32Array(b, m.hid, m.hidCount); const H = Math.ceil(m.verts / W); this.pos = new Float32Array(W * H * 4); this.nor = new Float32Array(W * H * 4);
    const mk = (a: Float32Array) => { const t = new THREE.DataTexture(a as any, W, H, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t; }; this.tp = mk(this.pos); this.tn = mk(this.nor); this.was = new Float32Array(W * H * 4); this.tw = mk(this.was); return this;
  }
  /** Adds the deltas to positionLocal / normalLocal before skinning. Returns the wrinkle strength node (fragment). */
  nodes(h: any = attribute('hid', 'float'), more?: any) {
    const at = (t: THREE.DataTexture, q: any) => { const i = int((q as any).max(0)); return vec4(texture(t).load(ivec2(i.mod(W), i.div(W))) as any); }, on = select((h as any).greaterThan(-0.5), float(1), float(0));
    const sum = (t: THREE.DataTexture) => (more ? at(t, h).mul(float(1).sub(more.z).sub(more.w)).add(at(t, more.x).mul(more.z)).add(at(t, more.y).mul(more.w)) : at(t, h)).mul(on).toVar(); const p = sum(this.tp), n = sum(this.tn), o = sum(this.tw);          // hair hangs on three skin vertices (more: two further ids and their weights)
    return { apply() { (positionLocal as any).addAssign(p.xyz); (normalLocal as any).addAssign(n.xyz); restBack.assign(o.xyz.sub(p.xyz)); }, wrinkle: varying(p.w, 'vWrinkle') }; }
  /** summed displacement of head vertex h, in head space */
  delta(h: any) { const i = int((h as any).max(0)); return (vec4(texture(this.tp).load(ivec2(i.mod(W), i.div(W))) as any).mul(select((h as any).greaterThan(-0.5), float(1), float(0))) as any).xyz; }
  command(name: string, amount: number) { const k = name.toLowerCase(); if (k === 'neutral') { this.want = {}; return; } this.want[MIX[k] ? k : name] = amount; }
  update(dt: number, t: number, o: { head: THREE.Matrix4; cam: THREE.Vector3; light: number; symp: number; awake: number }) {
    if (this.moved) { this.was.set(this.pos); this.tw.needsUpdate = true; this.moved = false; } this.busy = Math.max(0, this.busy - dt / 0.12);
    /* gaze */
    const inv = new THREE.Matrix4().copy(o.head).invert(), camL = o.cam.clone().applyMatrix4(inv), yaw = Math.atan2(camL.x, camL.z - 0.07), far = camL.length();
    if (t > this.nextIdle) {                                                                              // mostly he looks at whoever looks at him, now and then for a moment just past them
      this.nextIdle = t + (this.camOn ? 0.8 + Math.random() * 1.3 : 7 + Math.random() * 8); this.camOn = !this.camOn; const near = Math.abs(yaw) < 0.72 && far > 0.2, sd = Math.random() < 0.5 ? -1 : 1, off = 0.12 + Math.random() * 0.16;
      if (near) this.idle.copy(camL).add(new THREE.Vector3(sd * off * far, (Math.random() - 0.55) * 0.16 * far, 0)); else this.idle.set((Math.random() - 0.5) * 1.4, 1.5 + (Math.random() - 0.45) * 0.5, 2.5);
    }
    const goal = this.lookAt ?? this.meal, tgt = goal ? goal.clone().applyMatrix4(inv) : Math.abs(yaw) < (this.onCam ? 0.72 : 0.55) && far > 0.2 && (this.camOn || far < 2.2) ? camL : this.idle;
    this.onCam = tgt === camL;                                                                                                              // with some slack, or his eyes flicker between two targets when the camera stands at the edge
    if (this.aim.distanceTo(tgt) > 0.02) { const k = 1 - Math.exp(-dt / 0.022), d = this.aim.angleTo(tgt); this.aim.lerp(tgt, k); if (d > 0.35 && !this.jump && this.blinkT < 0 && this.settle === 0 && Math.random() < 0.35) this.blinkT = 0; this.jump = d > 0.1; } else this.jump = false;     // large shifts of gaze often come with a blink
    if (t > this.nextFix) { this.nextFix = t + 0.25 + Math.random() * 0.9; this.fix.set((Math.random() - 0.5) * 0.011, (Math.random() - 0.5) * 0.008); }                                                // micro-saccades of up to a third of a degree
    let pv = 0; (['L', 'R'] as const).forEach((s, i) => { const c = this.lids[s].c, d = new THREE.Vector3(this.aim.x - c[0], this.aim.y - c[1], this.aim.z - c[2]); const y = THREE.MathUtils.clamp(Math.atan2(d.x, d.z) + this.fix.x, -0.62, 0.62), p = THREE.MathUtils.clamp(Math.atan2(d.y, Math.hypot(d.x, d.z)) + this.fix.y, -0.55, 0.42); this.gaze[i].set(y, p); pv += p / 2; }); this.gazeV = pv;
    if (this.cam0.distanceTo(camL) > Math.max(0.02, 0.8 * dt) && dt < 0.2) this.settle = t + 0.12; else if (this.settle > 0 && t > this.settle) { this.settle = 0; this.blinkAt = Math.max(this.blinkAt, t + 3.6 + Math.random() * 2); } this.cam0.copy(camL);                  // whoever is approached looks first and blinks later
    /* blinking: 75 ms down, 30 ms shut, 180 ms up, about 17 a minute */
    if (t > this.blinkAt && this.blinkT < 0) { this.blinkT = 0; this.again = Math.random() < 0.12; this.blinkAt = t + 1.4 + -Math.log(1 - Math.random() * 0.95) * 2.6; }
    let b = 0; if (this.blinkT >= 0) { this.blinkT += dt; const x = this.blinkT; b = x < 0.075 ? THREE.MathUtils.smoothstep(x, 0, 0.075) : x < 0.105 ? 1 : 1 - THREE.MathUtils.smoothstep(x, 0.105, 0.29); if (x > 0.29) { this.blinkT = this.again ? -0.0001 : -1; if (this.again) { this.again = false; this.blinkT = 0; } } }
    const tired = 1 - THREE.MathUtils.smoothstep(o.awake, 0.08, 0.4), asleep = this.doze += (tired - this.doze) * (1 - Math.exp(-dt / (tired > this.doze ? 0.55 : 0.16)));        /* lids sink, and open quickly */
    this.blink[0] = Math.max(b, asleep); this.blink[1] = Math.max(b * 0.97, asleep);
    /* pupils: light reflex plus arousal, with a slow unrest */
    this.hip += dt; const target = THREE.MathUtils.clamp(3.05 - 1.0 * Math.log10(1 + 9 * o.light) - 0.0 + 0.9 * (o.symp - 0.35), 1.0, 4.0) + 0.05 * Math.sin(this.hip * 1.9) * Math.sin(this.hip * 0.63); this.pupil += (target - this.pupil) * (1 - Math.exp(-dt / (target < this.pupil ? 0.18 : 0.7)));
    /* sum */
    for (const k of new Set([...Object.keys(this.want), ...Object.keys(this.now)])) { const a = this.now[k] ?? 0, w = this.want[k] ?? 0, n = a + (w - a) * (1 - Math.exp(-dt / 0.09)); if (Math.abs(n) < 1e-3 && !w) delete this.now[k]; else this.now[k] = n; }
    const u: Record<string, number> = {}; const add = (k: string, v: number) => { if (v) u[k] = (u[k] ?? 0) + v; }; let bl = [...this.blink];
    for (const [k, v] of Object.entries(this.now)) for (const [n, w] of Object.entries(MIX[k] ?? { [k]: 1 })) { if (n === 'blink_L') bl[0] = Math.max(bl[0], w * v); else if (n === 'blink_R') bl[1] = Math.max(bl[1], w * v); else add(n, w * v); }
    if (this.now.lips_closed && this.jawDeg > 0.05) add('lip_seal', this.now.lips_closed * Math.min(this.jawDeg, 9) / 5);
    /* a face at rest is never quite still: over many seconds the corners of the mouth, the lips and the brows move by fractions of a millimetre up to about one. Gone in sleep, under stress, at meals, while speaking and with any asked-for expression. */
    let other = 0; for (const [k, v] of Object.entries(this.now)) if (k !== 'breath') other += Math.abs(v);
    const calm = (1 - asleep) * Math.max(0, 1 - 4 * other) * Math.max(0, 1 - this.jawDeg / 1.5) * (1 - THREE.MathUtils.smoothstep(o.symp, 0.5, 0.75)) * (this.meal ? 0 : 1), slow = (a: number, c: number) => 0.5 + 0.25 * (Math.sin(this.hip * a + 2) + Math.sin(this.hip * c)), fine = (v: number) => Math.round(v * 250) / 250;
    this.rest += (calm - this.rest) * (1 - Math.exp(-dt / 0.4)); add('mouth-corner-puller', fine(this.rest * (0.03 + 0.10 * slow(0.23, 0.387)))); add('mouth-compression', fine(this.rest * 0.16 * THREE.MathUtils.smoothstep(slow(0.31, 0.523), 0.62, 0.92))); const brow = fine(this.rest * 0.12 * (slow(0.19, 0.433) - 0.5));
    for (const s of ['left', 'right']) { const d = `eyebrows-${s}-down`; add(d, (s === 'left' ? 0.34 + brow : 0.28 + brow * 0.7) * (1 - Math.min(1, (u[d] ?? 0) + (u[`eyebrows-${s}-up`] ?? 0) + (u[`eyebrows-${s}-inner-up`] ?? 0)))); }      // his brows at rest: low and not quite level
    if (u['wink_l']) bl[0] = u['wink_l']; const dn = Math.max(0, -pv) / 0.5, up = Math.max(0, pv) / 0.42 + (0.34 + 0.6 * o.symp) * (1 - asleep) * Math.max(0, 1 - 2 * dn);        // an alert man holds his upper lids half a millimetre to a millimetre higher
    (['L', 'R'] as const).forEach((s, i) => { const q = bl[i], open = 1 - q; add(`blink_a_${s}`, q); add(`blink_b_${s}`, q * q); add(`gaze_down_${s}`, dn * open); add(`gaze_up_${s}`, up * open); }); if (Math.abs(bl[0] - this.lidNow.bl[0]) + Math.abs(bl[1] - this.lidNow.bl[1]) > 0.006 || Math.abs(dn - this.lidNow.dn) + Math.abs(up - this.lidNow.up) > 0.05) this.busy = 1; this.lidNow = { bl, dn, up, sq: [u.squint_L ?? 0, u.squint_R ?? 0] };
    const key = Object.entries(u).map(([k, v]) => k + v.toFixed(3)).join(); if (key === this.last) return; this.last = key;
    this.pos.fill(0); this.nor.fill(0);
    for (const [k, v] of Object.entries(u)) { const s = this.shapes.get(k); if (!s || Math.abs(v) < 1e-3) continue; const a = (v * s.s[0]) / 32767, c = (v * s.s[1]) / 32767, w = (v * s.s[2]) / 32767, { idx, q } = s; for (let i = 0, j = 0; i < idx.length; i++, j += 7) { const o4 = idx[i] * 4; this.pos[o4] += q[j] * a; this.pos[o4 + 1] += q[j + 1] * a; this.pos[o4 + 2] += q[j + 2] * a; this.pos[o4 + 3] += q[j + 6] * w; this.nor[o4] += q[j + 3] * c; this.nor[o4 + 1] += q[j + 4] * c; this.nor[o4 + 2] += q[j + 5] * c; } }
    this.tp.needsUpdate = this.tn.needsUpdate = this.moved = true;
  }
  lidNow = { bl: [0, 0], dn: 0, up: 0, sq: [0, 0] };
}
