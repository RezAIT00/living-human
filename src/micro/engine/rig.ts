// The descent: one path in world metres from wherever the visible camera is, through every stop, to the molecule.
import * as THREE from 'three/webgpu';
import { TAN, FOV, type Level, type V3 } from './stage';
export interface Label { text: string; at: V3; note?: string }
export interface Stop { level: string; at: V3; dir: V3; up?: V3; fov: number; title: string; caption: string; labels?: Label[]; range?: number; blur?: number; em?: 'tem' | 'sem' | 'none'; light?: boolean }
interface Key { T: THREE.Vector3; dir: THREE.Vector3; up: THREE.Vector3; h: number; face?: THREE.Vector3 }
const UP = new THREE.Vector3(0, 1, 0);
const S = (x: number) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
export class Rig {
  s = -1; goal = -1; keys: Key[] = []; start: Key = { T: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(0, 1, 0), h: 1 }; yaw = 0; pitch = 0; v = 0; private dec = 0; private at = -1; pace = 0.42;   // decades per second
  T = new THREE.Vector3(); dir = new THREE.Vector3(0, 0, 1); up = new THREE.Vector3(0, 1, 0); h = 1; fov = FOV; startFov = FOV; jump?: number; flat = 0;
  /** Head and neck stand on shoulders and carry a chin: there the ride first comes up level, `dir` seen from the way in, has the place in the middle at picture height `h`, and turns to the view of the first stop only between the two heights of `turn`. */
  via?: { dir: THREE.Vector3; h: number; turn: [number, number] };
  begin(cam: THREE.PerspectiveCamera, focus: THREE.Vector3) { const d = cam.position.clone().sub(focus), dist = d.length(); this.start = { T: focus.clone(), dir: d.normalize(), up: new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion), h: 2 * dist * Math.tan((cam.fov * Math.PI) / 360) }; this.startFov = cam.fov; this.s = -1; this.via = undefined; this.yaw = this.pitch = this.v = 0; }
  /** Goes out to `home`: from a stop the usual way, from half-way in by a straight glide from where the camera is now. */
  leave(home: { key: Key; fov: number } | null) { this.goal = -1; this.jump = undefined; if (!home || home.key === this.start) return; if (this.s < 0) { this.keys = [{ T: this.T.clone(), dir: this.dir.clone(), up: this.up.clone(), h: this.h }]; this.s = 0; this.v = this.yaw = this.pitch = 0; } this.start = home.key; this.startFov = home.fov; }
  setStops(stops: Stop[], level: (id: string) => Level) { this.keys = stops.map((q) => { const m = level(q.level).abs, r = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(); m.decompose(p, r, sc); return { T: new THREE.Vector3(...q.at).applyMatrix4(m), dir: new THREE.Vector3(...q.dir).normalize().applyQuaternion(r), up: new THREE.Vector3(...(q.up ?? [0, 1, 0])).applyQuaternion(r), h: q.fov, face: new THREE.Vector3(0, 0, 1).applyQuaternion(r) }; }); }
  key(i: number) { return i < 0 ? this.start : this.keys[Math.min(i, this.keys.length - 1)]; }
  /** Moves towards the goal at a constant number of decades per second, easing in and out. limit = deepest place that has loaded. */
  update(dt: number, limit: number, drift: number) {
    const goal = Math.min(this.goal, limit), i = Math.floor(Math.min(this.s, this.keys.length - 1.0001)), dec = this.length(i);
    /* v counts sections, and sections differ in length: carry the speed in powers of ten across the border, or the ride would leap out of the first stop and stall on the way in */
    if (this.dec && i !== this.at) this.v *= this.dec / dec; this.dec = dec; this.at = i;
    if (this.jump !== undefined) { this.s = Math.min(this.jump, limit); if (this.s === this.jump) this.jump = undefined; this.v = 0; } else { const d = goal - this.s, want = Math.sign(d) * Math.min(((this.goal < 0 ? (i < 0 ? (this.via ? 1.5 : 2.1) : 3) : i < 0 ? (this.via ? 1.15 : 1.7) : 1.15) * this.pace * (this.goal > limit ? (i < 0 ? Math.max(0.06, Math.min(1, d / 0.55)) : Math.max(0.1, Math.min(1, d / 0.3))) : 1)) / dec, Math.abs(d) * (this.goal < 0 ? 2.6 : 1.6) + 0.0005); this.v += (want - this.v) * Math.min(1, dt * (this.goal < 0 ? 5 : 2.4)); if (Math.abs(d) < 2e-4) { this.s = goal; this.v = 0; } else { let n = this.s + this.v * dt; { const e = this.v > 0 ? i + 1 : i; /* the rest of a step that runs over a border belongs to the next section */ if ((n - e) * this.v > 0 && e > -1 && e < this.keys.length - 1) n = e + ((n - e) * dec) / this.length(this.v > 0 ? e : e - 1); } this.s = d > 0 ? Math.min(n, goal) : Math.max(n, goal); } }
    this.sample(this.s, drift);
  }
  /** Where on the way from the body to the first stop the picture is `h` metres high. */
  between(i: number, h: number) { const a = this.key(i - 1), b = this.key(i); return h >= a.h || a.h < b.h * 1.01 || this.hop(a, b) > 0 ? i - 1 : i - 1 + Math.min(1, Math.log(a.h / h) / Math.log(a.h / b.h)); }
  depthAt(h: number) { const a = this.key(-1), b = this.key(0); return a.h > b.h * 1.01 ? -1 + Math.max(0, Math.min(1, Math.log(a.h / h) / Math.log(a.h / b.h))) : -0.62; }
  /** Length of the section below key i in powers of ten, the way up and down again included. */
  private length(i: number) { const a = this.key(i), b = this.key(i + 1), d = Math.abs(Math.log10(a.h / b.h)); return Math.max(0.35, d, i >= 0 ? 2 * this.hop(a, b) / 2.3026 + d * 0.5 : 0); }
  /** Two places far apart for their size (an airway, then an air sac): rise until both are in view, cross, and go down again. Returns how far to rise, as a natural logarithm above the halfway height. */
  private hop(a: Key, b: Key) { const d = a.T.distanceTo(b.T); return d > 2.2 * Math.max(a.h, b.h) ? Math.log(d * 0.95) - (Math.log(a.h) + Math.log(b.h)) / 2 : 0; }
  sample(s: number, drift = 0) {
    const n = this.keys.length - 1, i = Math.max(-1, Math.min(Math.floor(s), n - 1)), f = Math.max(0, Math.min(1, s - i)), a = this.key(i), b = this.key(i + 1); this.h = Math.exp(Math.log(a.h) * (1 - f) + Math.log(b.h) * f); let w = Math.abs(a.h - b.h) < 1e-3 * a.h ? 1 - f : (this.h - b.h) / (a.h - b.h); const up = i >= 0 ? this.hop(a, b) : 0; if (up > 0) { this.h *= Math.exp(up * 16 * f * f * (1 - f) * (1 - f)); w = 1 - S((f - 0.22) / 0.56); }
    const via = i < 0 && this.via && a.h > this.via.h * 1.2 ? this.via : undefined; if (via) { const x = Math.max(0, Math.min(1, (this.h - via.h) / (a.h - via.h))); w = x * x * (2 - x); }
    this.T.copy(a.T).sub(b.T).multiplyScalar(w).add(b.T); const e = i < 0 ? S(f * 1.15) : S(f), mine = i < 0 ? S(f * 1.4) : 1; /* the drift and the turning fade out on the way back, so that the ride ends exactly where it began */ const qa = this.frame(a), qb = this.frame(b); const ln = Math.log(a.h / Math.max(this.h, 1e-12)); const q = via ? qa.slerp(this.frame({ ...a, dir: via.dir, up: UP }), S(ln / Math.log(a.h / via.h))).slerp(qb, S(Math.log(via.turn[0] / this.h) / Math.log(via.turn[0] / via.turn[1]))) : qa.slerp(qb, e); const user = new THREE.Quaternion().setFromEuler(new THREE.Euler((this.pitch + Math.sin(drift * 0.23) * 0.018) * (1 - this.flat) * mine, (this.yaw + Math.sin(drift * 0.17) * 0.045) * (1 - this.flat) * mine, 0, 'YXZ')); q.multiply(user); this.dir.set(0, 0, 1).applyQuaternion(q); this.up.set(0, 1, 0).applyQuaternion(q); this.fov = i < 0 ? this.startFov + (FOV - this.startFov) * S(f * 1.6) : FOV;
  }
  private frame(k: Key) { const z = k.dir.clone(); if (k.face && this.flat > 0) z.lerp(k.face, this.flat); z.normalize(); const x = k.up.clone().cross(z).normalize(), y = z.clone().cross(x); return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); }
  /** Puts the macro camera where the micro camera is. */
  drive(cam: THREE.PerspectiveCamera) { const dist = this.h / (2 * Math.tan((this.fov * Math.PI) / 360)); cam.position.copy(this.T).addScaledVector(this.dir, dist); cam.up.copy(this.up); cam.lookAt(this.T); cam.fov = this.fov; cam.near = Math.min(0.01, dist * 0.08); cam.updateProjectionMatrix(); cam.updateMatrixWorld(); }
}
void TAN;
