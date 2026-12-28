/** Studio light: large softboxes as shadowed area lights, plus an image-based environment built from the same softboxes. */
import * as THREE from 'three/webgpu';
import { Fn, float, texture, vec2, vec3, vec4, ivec2, Loop, int, uniform, positionLocal, mix, smoothstep, select, sqrt, max, min, uv, abs, fract, length, dFdx, dFdy, mx_noise_float, positionWorld, If } from './tsl';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { pixelNoise, SHADOW_ONLY } from './shared';
import { blockerDistance } from './skin/lighting';

let ltcReady = false;

/** Percentage-closer soft shadows with a real light size: contact-hard, distance-soft. */
export function pcssFilter(lightSize: any, near: any, far: any, quality: { blockers: number; taps: number }) {
  return Fn(({ depthTexture, shadowCoord }: any, b: any) => {
    const size = vec2(depthTexture.image.width, depthTexture.image.height);
    const dt = texture(depthTexture);
    const load = (p: any) => dt.load(ivec2(p.mul(size).clamp(vec2(0), size.sub(1))));
    const lin = (d: any) => near.mul(far).div(far.sub(d.mul(far.sub(near))));         // perspective depth to metres
    const zr = lin(shadowCoord.z).toVar();
    const phi = pixelNoise(3).mul(6.2831853).toVar();
    if (b?.renderer?.backend?.isWebGLBackend) {      // the WebGL2 fallback: GLSL cannot load a compared depth texture, so a fixed soft edge without the blocker search (repair found by opus-tissue)
      const pen = lightSize.mul(0.03).clamp(0.6 / 2048, 0.012).toVar(), ref = shadowCoord.z.sub(float(0.006).mul(near.mul(far)).div(far.sub(near)).div(zr.mul(zr))).toVar(), lit = float(0).toVar(); blockerDistance.assign(0);
      Loop({ start: int(0), end: int(quality.taps), type: 'int', condition: '<' }, ({ i }: any) => { const r = sqrt(float(i).add(0.5).div(quality.taps)), a = float(i).mul(2.39996323).add(phi); lit.addAssign(dt.compare(ref).sample(shadowCoord.xy.add(vec2(a.cos(), a.sin()).mul(r).mul(pen)))); });
      const c = shadowCoord.xy.sub(0.5).abs(); return mix(float(1), lit.div(quality.taps), smoothstep(0.5, 0.43, max(c.x, c.y)).mul(smoothstep(1, 0.72, zr.div(far))));
    }
    const search = lightSize.mul(0.5).mul(0.35).clamp(0, 0.03).toVar();
    const disk = (i: any, n: number) => { const r = sqrt(float(i).add(0.5).div(n)), a = float(i).mul(2.39996323).add(phi); return vec2(a.cos(), a.sin()).mul(r); };
    const sum = float(0).toVar(), cnt = float(0).toVar();
    Loop({ start: int(0), end: int(quality.blockers), type: 'int', condition: '<' }, ({ i }: any) => {
      const z = lin(load(shadowCoord.xy.add(disk(i, quality.blockers).mul(search))).r).toVar();
      const isB = select(z.lessThan(zr.sub(0.0025)), float(1), float(0));
      sum.addAssign(z.mul(isB)); cnt.addAssign(isB);
    });
    const avg = sum.div(max(cnt, 1e-3));
    blockerDistance.assign(select(cnt.lessThan(0.5), float(0), zr.sub(avg)));
    const pen = zr.sub(avg).div(max(avg, 0.05)).mul(lightSize).mul(0.5).clamp(0.6 / 2048, 0.05).toVar();
    /* The casters are coarser than the surfaces: compare a little in front of the surface, more under a wide filter, never more than half way to the blocker. */
    const metres = min(float(0.0022).add(pen.mul(0.7)), zr.sub(avg).mul(0.5).add(0.0012)), ref = shadowCoord.z.sub(metres.mul(near.mul(far)).div(far.sub(near)).div(zr.mul(zr))).toVar();
    const lit = float(0).toVar();
    Loop({ start: int(0), end: int(quality.taps), type: 'int', condition: '<' }, ({ i }: any) => {
      lit.addAssign(dt.compare(ref).sample(shadowCoord.xy.add(disk(i, quality.taps).mul(pen))));
    });
    const c = shadowCoord.xy.sub(0.5).abs(), rim = smoothstep(0.5, 0.43, max(c.x, c.y)).mul(smoothstep(1, 0.72, zr.div(far)));                 // long shadows fade out before the shadow map ends, at its sides and in depth
    return mix(float(1), select(cnt.lessThan(0.5), float(1), lit.div(quality.taps)), rim);
  });
}

interface Lamp { slot: number; pos: [number, number, number]; look: [number, number, number]; w: number; h: number; color: number; nits: number }
export class Softbox extends THREE.RectAreaLight {
  shadow: any; target = new THREE.Object3D(); private nearU = uniform(0.5); private farU = uniform(8); private sizeU = uniform(0.4);
  constructor(shadow = 0, q = { blockers: 10, taps: 14 }) {
    super(0xffffff, 0, 1, 1);
    if (!ltcReady) { (THREE as any).RectAreaLightNode?.setLTC(RectAreaLightTexturesLib.init()); ltcReady = true; }
    if (shadow) {
      this.castShadow = true; const sh: any = (this.shadow = new (THREE.LightShadow as any)(new THREE.PerspectiveCamera(40, 1, 0.5, 8)));
      sh.camera.layers.enable(SHADOW_ONLY); sh.mapSize.set(shadow, shadow); sh.bias = -0.0004; sh.normalBias = 0.0015; sh.filterNode = pcssFilter(this.sizeU, this.nearU, this.farU, q);
    }
  }
  /** moves the lamp to its place in another room; without a place it is switched off and draws no more shadow */
  place(o?: Lamp) {
    this.intensity = o?.nits ?? 0; if (!o) { if (this.shadow) this.shadow.autoUpdate = false; return; }
    this.color.set(o.color); this.width = o.w; this.height = o.h; this.position.set(...o.pos); this.lookAt(...o.look); this.target.position.set(o.look[0], this.shadow ? 0.88 : o.look[1], o.look[2]); this.target.updateMatrixWorld();        // the shadow camera takes in the whole man, soles to raised hands
    if (this.shadow) {
      const d = this.position.distanceTo(this.target.position), cover = 1.18, c = this.shadow.camera; c.fov = 2 * Math.atan(cover / d) * 180 / Math.PI; c.near = Math.max(0.2, d - 1.6); c.far = d + 3.2; c.updateProjectionMatrix();
      this.nearU.value = c.near; this.farU.value = c.far; this.sizeU.value = Math.sqrt(o.w * o.h) / (2 * cover); this.shadow.autoUpdate = this.shadow.needsUpdate = true;
    }
  }
}

export interface Env { name: string; group: THREE.Group; dispose(): void; envIntensity: number; exposure: number; background: THREE.Color }

/** The dim room round him, floor to ceiling, as a prefiltered environment map. The lamps are not in it: as area lights they would count twice. */
function bakeEnvironment(renderer: THREE.WebGPURenderer, ambient: { top: number; mid: number; bottom: number; k: number }, into: any) {
  const s = new THREE.Scene(), dome = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide }), c = (h: number) => { const k = new THREE.Color(h); return vec3(k.r, k.g, k.b); }, y = positionLocal.normalize().y;
  dome.colorNode = vec4(mix(mix(c(ambient.mid), c(ambient.bottom), smoothstep(0, -0.35, y)), c(ambient.top), smoothstep(0.0, 0.8, y)).mul(ambient.k), 1); const ball = new THREE.Mesh(new THREE.SphereGeometry(20, 48, 32), dome); s.add(ball);
  const gen = new THREE.PMREMGenerator(renderer as any), rt = (gen as any).fromScene(s, 0, 0.1, 60, { size: 256, renderTarget: into }); gen.dispose(); ball.geometry.dispose(); dome.dispose(); return rt;
}

const SETS: Record<string, any> = {
  /** Portrait studio: big key from camera left, weak fill, two rim strips, grey paper with a lamp on it behind him. `glow`: radiance of that lamp's pool on the paper, its colour, middle and reach. */
  studio: {
    background: 0x2c2f34, exposure: 1.42, envIntensity: 0.86, floor: 0x43464b,
    glow: { k: 0.095, color: [1.0, 1.005, 1.03], at: [0, 1.0, -4.5], reach: [3.3, 2.5, 3.0] },
    ambient: { top: 0x9aa4b0, mid: 0x7a7c7e, bottom: 0x6a625a, k: 0.30 },      /* the lit floor throws light back: skin turned away from the lamps stays readable */
    boxes: [
      { pos: [-1.75, 2.35, 2.35], look: [0, 1.25, 0], w: 1.1, h: 1.5, color: 0xfff1e2, nits: 25, slot: 0 },
      { pos: [2.6, 1.6, 1.9], look: [0, 1.15, 0], w: 1.6, h: 2.0, color: 0xdfe9ff, nits: 1.35, slot: 1 },
      { pos: [1.55, 2.25, -2.35], look: [0, 1.25, 0], w: 0.8, h: 1.8, color: 0xfbf4ee, nits: 4.6, slot: 2 },
      { pos: [-2.0, 1.7, -2.1], look: [0, 1.1, 0], w: 0.6, h: 1.8, color: 0xfff4e8, nits: 3, slot: 3 },
    ],
  },
  exam: {
    background: 0xb9c0c4, exposure: 0.94, envIntensity: 1.0, floor: 0xa9afb2,
    ambient: { top: 0xffffff, mid: 0xdfe6ea, bottom: 0xa7a9a8, k: 0.36 },
    boxes: [
      { pos: [-0.5, 3.0, 1.3], look: [0, 1.0, 0], w: 1.6, h: 1.0, color: 0xfaffff, nits: 13, slot: 0 },
      { pos: [2.4, 2.0, 1.6], look: [0, 1.1, 0], w: 1.4, h: 1.8, color: 0xf4faff, nits: 4.5, slot: 1 },
    ],
  },
  dark: {
    background: 0x07080a, exposure: 1.2, envIntensity: 0.8, floor: 0x0e0f11,
    ambient: { top: 0x46505c, mid: 0x1c2024, bottom: 0x0d0c0b, k: 0.10 },
    boxes: [
      { pos: [-1.5, 2.6, 1.9], look: [0, 1.2, 0], w: 0.8, h: 1.2, color: 0xfff0dc, nits: 20, slot: 0 },
      { pos: [2.2, 1.9, -1.8], look: [0, 1.2, 0], w: 0.4, h: 1.8, color: 0xcfe0ff, nits: 9, slot: 2 },
    ],
  },
};

/** One set of lamps, one paper sweep and one environment map serve every room. New light objects would make every lit shader compile again, which takes seconds. */
/** 0..1: he has walked away from his place. The camera goes with him and the studio too, so on bare paper he would seem to walk on the spot: then the floor shows the faint clouds and joints of cast concrete, which stay where they are. */
export const trod = uniform(0);
let stage: { group: THREE.Group; lamps: Softbox[]; sweep: THREE.Mesh; floor: any; glow: any; tint: any; at: any; reach: any; rt: any } | null = null;
function build() {
  const group = new THREE.Group(), lamps = [new Softbox(4096), new Softbox(), new Softbox(2048), new Softbox()]; for (const l of lamps) group.add(l, l.target);
  // seamless paper sweep: floor curving into the wall
  const pts: THREE.Vector2[] = []; const R = 3.4, Z = 1.9;
  for (let i = 0; i <= 40; i++) { const a = (i / 40) * Math.PI / 2; pts.push(new THREE.Vector2(Z + Math.sin(a) * R, R - Math.cos(a) * R)); }
  for (let i = 0; i <= 16; i++) { const a = (i / 16) * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(Math.cos(a) * (Z + R), 0.0001), 7 + Math.sin(a) * 4)); }      // closed above like a dome: from below the chin an open rim drew a hard arc behind his head
  const shape = [new THREE.Vector2(0.0001, 0), ...pts], floor = uniform(new THREE.Color()), glow = uniform(0), tint = uniform(new THREE.Vector3(1, 1, 1)), at = uniform(new THREE.Vector3()), reach = uniform(new THREE.Vector3(1, 1, 1));
  const paper = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, side: THREE.BackSide }), d = positionLocal.sub(at).div(reach).length(); paper.colorNode = Fn(() => {
    const c = vec3(floor as any).toVar(), w = (positionWorld as any).xz.toVar(), px = max(length(dFdx(w)), length(dFdy(w))).toVar();
    If(trod.greaterThan(0.002), () => {
      const q = abs(fract(w.div(1.2).add(0.5)).sub(0.5)).mul(-1.2).add(0.6).toVar(), joint = smoothstep(px.add(0.003), 0.0, min(q.x, q.y)).mul(min(1, float(0.006).div(px.add(0.003)))), cloud = mx_noise_float(vec3(w.x, 7, w.y).mul(1.3)).mul(0.07).add(mx_noise_float(vec3(w.x, 3, w.y).mul(5.5)).mul(0.05));
      c.mulAssign(cloud.sub(joint.mul(0.30)).mul(trod).mul(smoothstep(3.6, 2.2, length((positionLocal as any).xz))).add(1));
    });
    return vec4(c, 1);
  })(); paper.emissiveNode = (tint as any).mul(glow).mul(d.mul(d).mul(-0.9).exp());
  const sweep = new THREE.Mesh(new THREE.LatheGeometry(shape, 128), paper);                     // seen from inside only: a camera further away looks in through the wall
  sweep.receiveShadow = true; sweep.name = 'sweep'; group.add(sweep); return { group, lamps, sweep, floor, glow, tint, at, reach, rt: null as any };
}
export function makeEnvironment(renderer: THREE.WebGPURenderer, scene: THREE.Scene, name: string): Env {
  const def = SETS[name] ?? SETS.studio, S = (stage ??= build()); S.group.name = `env-${name}`;
  S.rt = bakeEnvironment(renderer, def.ambient, S.rt); scene.environment = S.rt.texture; scene.environmentIntensity = def.envIntensity;
  S.lamps.forEach((l, i) => l.place(def.boxes.find((b: Lamp) => b.slot === i)));
  S.floor.value.set(def.floor); S.glow.value = def.glow?.k ?? 0; if (def.glow) { S.tint.value.set(...(def.glow.color as [number, number, number])); S.at.value.set(...(def.glow.at as [number, number, number])); S.reach.value.set(...(def.glow.reach as [number, number, number])); }
  scene.background = new THREE.Color(def.background); if (S.group.parent !== scene) scene.add(S.group);
  return { name, group: S.group, envIntensity: def.envIntensity, exposure: def.exposure, background: new THREE.Color(def.background), dispose() { /* everything is used again by the next room */ } };
}
