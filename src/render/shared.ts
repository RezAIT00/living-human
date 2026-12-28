import { fetchAsset } from '@/core/assets';
/**
 * Shared render contract between opus-skin (owner) and opus-tissue, astra-atlas, astra-motion, opus-micro.
 * Every surface that belongs to the body derives from BodyMaterial, so that subsurface scattering, picking, motion
 * vectors, section planes, structure state and ambient occlusion all work without any module knowing about the others.
 */
import * as THREE from 'three/webgpu';
import {
  attribute, bool, dot, float, floor, fract, int, ivec2, mix, mrt, normalView, positionWorld, property, roughness, screenCoordinate,
  screenUV, select, smoothstep, texture, uniform, varying, vec2, vec3, vec4, diffuseColor, velocity,
} from './tsl';
import type { Ctx, StructureStateTexture } from '../core/contracts';

/* ------------------------------- global uniforms (written once per frame by src/render/index.ts) ------------------------------- */

const u = <T>(v: T) => uniform(v as any) as any;
export const G = {
  time: u(0), dt: u(0.016), frame: u(0),
  /** 0..1 pulse wave at the skin, 0..1 oxygen saturation, 0..1 skin blood flow, 0..1 paleness, all from PhysioState */
  pulse: u(0), spo2: u(0.98), skinFlow: u(0.5), pallor: u(0), sweat: u(0), goose: u(0), skinTemp: u(33.5),
  /** -1 pale .. 0 as he is .. 1 deeply tanned */ tan: u(0),
  heartPhase: u(0), lungPhase: u(0),
  /** Section plane in WORLD space: points with dot(xyz, p) + w > 0 are cut away. sectionOn 0/1. */
  sectionOn: u(0), section: u(new THREE.Vector4(0, 1, 0, -100)), sectionPhoto: u(0),
  xray: u(0), explode: u(0),
  /** Contact/ambient occlusion of the last frame, reprojected inside BodyMaterial. */
  aoOn: u(0),
  /** the mouth is a dark room as long as the skin closes it: 1 with whole skin. headInv takes a world point back to the head at rest; jaw = how far the mouth stands open, 0..1 */
  mouth: u(0), headInv: u(new THREE.Matrix4()), jaw: u(0),
};

/** One noise value per pixel that changes every frame: interleaved gradient noise on an R2 walk. TAA averages it. */
export const pixelNoise = (seed: number) => {
  const p = screenCoordinate.xy.add(float(G.frame.mod(64)).mul(5.588238)).add(seed * 17.13);
  return fract(float(52.9829189).mul(fract(dot(p, vec2(0.06711056, 0.00583715)))));
};

/* ------------------------------- per-structure state ------------------------------- */

const blank = new THREE.DataTexture(new Float32Array([1, 0, 0, 1, 0, 0, 0, 0]), 2, 1, THREE.RGBAFormat, THREE.FloatType); blank.needsUpdate = true;
const stateTex = texture(blank as THREE.Texture);
let stateWidth = u(2);
export function bindStateTexture(s: StructureStateTexture) { stateTex.value = s.texture; stateWidth.value = s.width; }

export interface StructureNodes { id: any; opacity: any; highlight: any; tintStrength: any; perfusion: any; tint: any; activation: any }
/** Reads the state texture for a structure id node (int). Texel 2*id and 2*id+1, row-major over `width`. */
export function structureNodes(id: any): StructureNodes {
  const load = (k: number) => { const i = int(id).mul(2).add(k), w = int(stateWidth); return stateTex.load(ivec2(i.mod(w), i.div(w))); };
  const a = load(0).toVar(), b = load(1).toVar();
  return { id, opacity: a.x, highlight: a.y, tintStrength: a.z, perfusion: a.w, tint: b.xyz, activation: b.w };
}
/** Flat structure id from the `_structureid` vertex attribute. */
export const structureId = () => int(varying(float(attribute('_structureid', 'float')), 'vStructureId').add(0.5));

/** Gives a material without a `_structureid` attribute one fixed structure id (0 until the atlas is loaded: always visible). Returns the id uniform. */
export function fixedStructure(m: BodyMaterial, id: any = uniform(0)) {
  const s = structureNodes(int(id.add(0.5))), on = select(id.lessThan(0.5), float(0), float(1));
  m.idNode = id; m.st = { ...s, opacity: mix(float(1), s.opacity, on), highlight: s.highlight.mul(on), tintStrength: s.tintStrength.mul(on) }; m.setMask(null); return id;
}

/* ------------------------------- MRT layout ------------------------------- */
/** rgb = diffuse light leaving the surface (albedo included), a = scatter distance in millimetres. Zero alpha: no scattering. */
export const sssOut = property('vec4', 'lhSss');
/** albedo packed to 24 bits so the blur can work on light and leave texture crisp */
export const albedoOut = property('float', 'lhAlbedo');
export const idOut = property('float', 'lhId');
export const packAlbedo = (c: any) => { const q = floor(vec3(c).clamp(0, 1).sqrt().mul(255).add(0.5)); return q.x.add(q.y.mul(256)).add(q.z.mul(65536)); };
export const unpackAlbedo = (f: any) => { const v = floor(float(f)); const z = floor(v.div(65536)); const y = floor(v.sub(z.mul(65536)).div(256)); const x = v.sub(z.mul(65536)).sub(y.mul(256)); return vec3(x, y, z).div(255).pow(2); };
export const octEncode = (n: any) => { const v = vec3(n).div(vec3(n).abs().dot(vec3(1))); const e = select(v.z.greaterThanEqual(0), v.xy, v.yx.abs().oneMinus().mul(select(v.xy.greaterThanEqual(vec2(0)), vec2(1), vec2(-1)))); return e; };
export const octDecode = (e: any) => { const v = vec3(e.xy, float(1).sub(e.x.abs()).sub(e.y.abs())); const t = v.z.negate().clamp(0, 1); return vec3(v.x.sub(t.mul(select(v.x.greaterThanEqual(0), float(1), float(-1)))), v.y.sub(t.mul(select(v.y.greaterThanEqual(0), float(1), float(-1)))), v.z).normalize(); };
export const MRT_NODES = () => ({
  sss: sssOut,
  gbuf: vec4(octEncode(normalView), floor(idOut.div(256)).add(roughness.clamp(0, 0.98)), idOut.mod(256)),
  velocity: vec4(velocity, 0, 0),
  albedo: vec4(albedoOut, 0, 0, 1),
});

/* ------------------------------- ambient occlusion from the previous frame ------------------------------- */
/* one channel like the finished occlusion picture: another channel count gives other shader code, and everything would be built a second time (found by opus-tissue). Filtering is built in at the first compile too. */
const white = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat); white.magFilter = white.minFilter = THREE.LinearFilter; white.needsUpdate = true;
export const aoTexture = texture(white as THREE.Texture);
export const screenAO = (motion: any = velocity) => mix(float(1), aoTexture.sample(screenUV.sub(vec2(motion).mul(vec2(0.5, -0.5)))).r, G.aoOn);

/** Daylight that reaches teeth, gums and tongue through the opening of the mouth: all of it at the lips, little at the back. */
const mouthLight = (q: any) => { const w = smoothstep(0.038, 0.027, q.x.abs()).mul(smoothstep(1.462, 1.478, q.y)).mul(smoothstep(1.564, 1.553, q.y)).mul(smoothstep(0.010, 0.030, q.z)); return mix(float(1), smoothstep(0.046, 0.096, q.z).pow(1.3).mul(0.86).add(0.08), w.mul(G.mouth)); };

/** Lips that are closed, or nearly, shade the front teeth: without this a tooth shines white through the slit while he chews. */
const lipShade = (q: any) => mix(float(1), mix(float(0.10), float(1), smoothstep(0.0, 0.3, G.jaw)), smoothstep(0.036, 0.030, q.x.abs()).mul(smoothstep(1.500, 1.508, q.y)).mul(smoothstep(1.560, 1.553, q.y)).mul(smoothstep(0.060, 0.070, q.z)).mul(G.mouth));

/* ------------------------------- the base material ------------------------------- */

export interface BodyOpts { structures?: boolean; clip?: boolean; ao?: boolean }

/**
 * MeshPhysicalNodeMaterial plus:
 *  - scatterMm: node or number. Mean free path in MILLIMETRES. >0 sends the diffuse light through the screen-space scattering pass.
 *  - st: StructureNodes of the fragment (when the geometry has `_structureid`). Opacity is dithered, never blended. Tint and highlight are applied for you.
 *  - motionNode: optional vec2, the way this pixel moved since the last frame in clip space (now minus before, x right, y up: the convention of three's `velocity`). Set it when the picture on the surface moves differently from the
 *    surface itself, as in a section while he breathes. Without it the movement of the vertices counts.
 *  - section plane clipping (set clip:false if you draw your own caps from back faces).
 * Set colorNode / roughnessNode / normalNode / emissiveNode and so on as usual. Do not set mrtNode, maskNode or outputNode: use setMask(extra).
 */
export class BodyMaterial extends THREE.MeshPhysicalNodeMaterial {
  scatterMm: any = 0;
  motionNode: any = null;
  idNode: any = null;
  private inHead: any = null;
  st: StructureNodes | null = null;
  opts: Required<BodyOpts>;
  constructor(params: any = {}, opts: BodyOpts = {}) {
    super(params);
    this.opts = { structures: true, clip: true, ao: true, ...opts };
    if (this.opts.structures) { this.idNode = structureId(); this.st = structureNodes(this.idNode); }
    this.setMask(null);
  }
  /** Fragments where `extra` is false are discarded, on top of opacity dither and section clipping (also in shadow maps). */
  setMask(extra: any) {
    const tests: any[] = [];
    if (this.st) tests.push(this.st.opacity.greaterThan(pixelNoise(1).mul(0.998).add(0.001)));
    if (this.opts.clip) tests.push(G.sectionOn.lessThan(0.5).or(dot(G.section.xyz, positionWorld).add(G.section.w).lessThanEqual(0)));
    if (extra) tests.push(extra);
    (this as any).maskNode = tests.length ? tests.reduce((a, b) => bool(a).and(b)) : null;
    this.needsUpdate = true;
  }
  static get type() { return 'BodyMaterial'; }
  setup(builder: any) {
    if (this.motionNode && !(this as any).mrtNode && builder.renderer.getMRT?.()) (this as any).mrtNode = mrt({ velocity: vec4(vec2(this.motionNode), 0, 0) });
    if (this.opts.ao && !(this as any).aoNode && builder.renderer.getMRT?.()) { const ao = screenAO(this.motionNode ?? velocity); if (this.opts.structures) this.inHead = varying((G.headInv as any).mul(vec4(positionWorld, 1)).xyz, 'vInHead'); (this as any).aoNode = this.inHead ? ao.mul(mouthLight(this.inHead)).mul(lipShade(this.inHead)) : ao; }
    return super.setup(builder);
  }
  setupDiffuseColor(builder: any) {
    super.setupDiffuseColor(builder);
    if (this.st) (diffuseColor as any).rgb.assign(mix(diffuseColor.rgb, this.st.tint, this.st.tintStrength));
    if (this.inHead) { const s = lipShade(this.inHead); (diffuseColor as any).rgb.mulAssign(mix(vec3(0.7, 0.36, 0.30), vec3(1), s).mul(s)); }
    albedoOut.assign(packAlbedo(diffuseColor.rgb));
    idOut.assign(float(this.idNode ?? 0));
  }
  setupOutput(builder: any, outputNode: any) {
    let o: any = (super.setupOutput(builder, outputNode) as any).toVar();
    if (this.st) o = vec4(o.rgb.add(vec3(0.10, 0.16, 0.22).mul(this.st.highlight)), o.a).toVar();
    if (this.scatterMm !== 0 && builder.lightsNode?.totalDiffuseNode && builder.renderer.getMRT?.()) {
      const d = builder.lightsNode.totalDiffuseNode, r = float(this.scatterMm);
      sssOut.assign(vec4(d, r));
      o = vec4(o.rgb.sub(d).max(0), o.a);
    }
    return o;
  }
}

/* ------------------------------- one skeleton for skin, organs, vessels ------------------------------- */

/** A Skeleton whose matrices come straight from BodyState.boneMatrices (world * inverseBind). Bind and mesh matrices stay identity. */
class BodySkeleton extends THREE.Skeleton {
  src: Float32Array | null = null;
  /** last word on single bones after the body module has written them (the eyes) */
  after: ((m: Float32Array) => void) | null = null;
  update() { if (this.src && this.src.length <= this.boneMatrices!.length) this.boneMatrices!.set(this.src); else super.update(); this.after?.(this.boneMatrices as any); if (this.boneTexture) this.boneTexture.needsUpdate = true; }
}
let skeleton: BodySkeleton | null = null;
/** Layer for meshes that only cast shadows (light stand-ins): shadow cameras see it, the view does not. */
export const SHADOW_ONLY = 3;
export async function bodySkeleton(ctx: Ctx): Promise<THREE.Skeleton> {
  if (skeleton) return skeleton;
  let rig: { bones: { name: string; parent: number; position: [number, number, number] }[] } = { bones: [{ name: 'root', parent: -1, position: [0, 0, 0] }] };
  try { const r = await fetchAsset('./assets/motion/rig.json'); if (r.ok) rig = await r.json(); } catch { /* rest pose */ }
  if (skeleton) return skeleton;
  const bones = rig.bones.map((b) => { const o = new THREE.Bone(); o.name = b.name; return o; });
  rig.bones.forEach((b, i) => { const p = b.parent >= 0 ? rig.bones[b.parent].position : [0, 0, 0]; bones[i].position.set(b.position[0] - p[0], b.position[1] - p[1], b.position[2] - p[2]); if (b.parent >= 0) bones[b.parent].add(bones[i]); });
  bones.forEach((b, i) => { if (rig.bones[i].parent < 0) b.updateMatrixWorld(true); });
  skeleton = new BodySkeleton(bones);
  void ctx.need('body').then((b) => { skeleton!.src = b.state.boneMatrices; });
  return skeleton;
}
