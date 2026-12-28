/**
 * LIVING HUMAN: shared contracts. Owner: orchestrator. Additive changes only, requested in notes/<role>.md.
 *
 * SPACE   metres, Y up, body faces +Z, origin on the floor between the heels. Anatomical LEFT is +X.
 * TIME    seconds. Physiology uses clinical units, always named in the field (mmHg, mL, mg/dL).
 * IDS     StructureId: dense 1..N, stable across the whole project, 0 = nothing. Never reuse or renumber
 *         after the first published atlas.json: append.
 * STATE   Nothing reads another module's internals. Read services and state, change things with commands.
 */
import type * as THREE from 'three/webgpu';

export type StructureId = number;
export type Side = 'L' | 'R' | 'M';

export const SYSTEMS = [
  'integumentary', 'fascia', 'muscular', 'skeletal', 'articular', 'cardiovascular', 'lymphatic', 'nervous',
  'sensory', 'endocrine', 'respiratory', 'digestive', 'urinary', 'reproductive',
] as const;
export type SystemId = (typeof SYSTEMS)[number];

/** Physical tissue: drives the material, the cut-face texture, the mechanics and the bleeding. */
export const TISSUES = [
  'skin', 'fat', 'fascia', 'muscle', 'tendon', 'ligament', 'cartilage', 'bone_cortical', 'bone_cancellous', 'marrow',
  'tooth', 'artery', 'vein', 'capillary', 'lymph', 'nerve', 'brain_grey', 'brain_white', 'meninges', 'csf',
  'myocardium', 'valve', 'lung', 'airway', 'liver', 'gallbladder', 'pancreas', 'spleen', 'kidney_cortex', 'kidney_medulla',
  'stomach', 'small_bowel', 'large_bowel', 'oesophagus', 'mucosa', 'bladder', 'gland', 'thyroid', 'adrenal', 'gonad',
  'prostate', 'sclera', 'cornea', 'iris', 'lens', 'vitreous', 'retina', 'hair', 'nail', 'generic',
] as const;
export type TissueId = (typeof TISSUES)[number];

export type Provenance = 'scan' | 'atlas' | 'procedural';

export interface StructureRecord {
  id: StructureId;
  key: string;                       // 'left_femur': unique, snake_case, stable
  name: string;                      // 'Left femur'
  latin?: string;
  ta2?: string;                      // Terminologia Anatomica 2 id
  fma?: string;                      // 'FMA9611'
  system: SystemId;                  // primary system
  alsoIn?: SystemId[];               // pancreas: digestive + endocrine
  path: string[];                    // breadcrumb below the system
  region: string;                    // 'head' | 'neck' | 'thorax' | 'abdomen' | 'pelvis' | 'arm_L' | ...
  side: Side;
  tissue: TissueId;
  parent?: StructureId;
  centroid: [number, number, number];
  bbox: [number, number, number, number, number, number];
  volumeMl?: number;
  motion: 'rigid' | 'skinned' | 'soft' | 'tube';
  bone?: string;                     // rig bone for rigid parts
  depth: number;                     // 0 at the skin .. 1 deepest: peel and explode order
  source: 'z-anatomy' | 'bodyparts3d' | 'hra' | 'mpfb' | 'modelled';
  provenance: Provenance;
  licence: 'CC-BY-SA-4.0' | 'CC-BY-4.0' | 'CC0';
}

/** Written by physiology content into public/assets/anatomy/facts.json, keyed by StructureRecord.key. */
export interface StructureFacts {
  summary: string;
  function?: string;
  bloodSupply?: string[]; venousDrainage?: string[]; innervation?: string[]; // structure keys where they exist
  origin?: string; insertion?: string; action?: string;                       // muscles
  clinical?: string;
  sources: string[];
  micro?: MicroSiteId;                                                        // where "zoom in" leads
}

/**
 * One merged, GPU-skinned geometry (glTF, meshopt-compressed). Few chunks, many structures: 1 draw call each.
 * Attributes: position, normal, _STRUCTUREID (uint), JOINTS_0, WEIGHTS_0; optional uv, tangent (muscle: fibre
 * direction in xyz), _AO, _THICKNESS (metres, for transmission).
 */
export interface AnatomyChunk {
  file: string; system: SystemId; tissueClass: TissueId; lod: 0 | 1 | 2;
  triangles: number; structures: StructureId[];
}

/** public/assets/anatomy/atlas.json */
export interface Atlas {
  version: string; count: number; heightM: number; massKg: number;
  structures: StructureRecord[];
  chunks: AnatomyChunk[];
  rig: { file: string; bones: string[] };   // bone order == JOINTS_0 index
}

/** Per-structure render state: 2 RGBA32F texels per id in one DataTexture. The only way to show, fade or tint. */
export interface StructureStateTexture {
  texture: THREE.DataTexture; width: number;
  /** texel 0: opacity 0..1, highlight 0..1, tintStrength 0..1, perfusion 0..1 (1 = healthy blood supply)
   *  texel 1: tint rgb, activation 0..1 (muscle contraction, nerve firing, gland secretion) */
  set(id: StructureId, patch: Partial<StructureVisual>): void;
  setMany(ids: Iterable<StructureId>, patch: Partial<StructureVisual>): void;
  get(id: StructureId): StructureVisual;
}
export interface StructureVisual {
  opacity: number; highlight: number; tintStrength: number; perfusion: number; tint: [number, number, number]; activation: number;
}

/* ---------------------------------- physiology ---------------------------------- */

export interface PhysioState {
  t: number;                 // simulated seconds since start
  timeScale: number;         // simulated seconds per real second
  alive: boolean; consciousness: number;             // 0..1
  exerciseW: number;         // external mechanical power
  heart: {
    phase: number;           // 0..1 through the cycle, 0 = onset of atrial systole
    bpm: number; strokeVolumeMl: number; outputLpm: number; ejectionFraction: number;
    pLV: number; pLA: number; pRV: number; pRA: number; pAorta: number; pPulm: number;   // mmHg, live
    vLV: number; vLA: number; vRV: number; vRA: number;                                    // mL, live
    valves: { mitral: number; aortic: number; tricuspid: number; pulmonary: number };      // 0 shut .. 1 open
    ecgMv: number; systolic: number; diastolic: number; map: number;
  };
  blood: { volumeMl: number; spo2: number; pao2: number; paco2: number; ph: number; hb: number; glucoseMgDl: number; lactate: number; na: number; k: number; ca: number; tempC: number; bleedingMlMin: number };
  lungs: { phase: number; ratePerMin: number; tidalMl: number; volumeMl: number; airflowLps: number; vo2: number; vco2: number };
  /** plasma concentrations; units in the key */
  hormones: Record<'insulin_uUmL' | 'glucagon_pgmL' | 'cortisol_ugdL' | 'acth_pgmL' | 'adrenaline_pgmL' | 'noradrenaline_pgmL' | 'tsh_mUL' | 't4_ugdL' | 't3_ngdL' | 'gh_ngmL' | 'adh_pgmL' | 'renin_ngmLh' | 'aldosterone_ngdL' | 'angiotensin2_pgmL' | 'epo_mUmL' | 'pth_pgmL' | 'calcitonin_pgmL' | 'melatonin_pgmL' | 'testosterone_ngdL' | 'leptin_ngmL' | 'ghrelin_pgmL' | 'gastrin_pgmL' | 'cck_pmolL' | 'secretin_pgmL', number>;
  kidneys: { gfrMlMin: number; urineMlMin: number; bladderMl: number };
  gut: { boluses: GutBolus[]; stomachMl: number; stomachPh: number; hunger: number; thirst: number; satiety: number };
  neuro: { sympathetic: number; parasympathetic: number; pain: number; arousal: number; circadianH: number; reflexes: { name: string; t: number }[] };
  metabolic: { kcalPerMin: number; coreTempC: number; skinTempC: number; sweatMlMin: number; glycogenG: number; rq: number };
  organs: Record<string, { perfusion: number; o2: number; function: number }>;    // key: structure key
}
export interface GutBolus {
  id: number; food: string; stage: 'mouth' | 'pharynx' | 'oesophagus' | 'stomach' | 'duodenum' | 'jejunum' | 'ileum' | 'colon' | 'rectum';
  s: number;                 // 0..1 along the current stage
  volumeMl: number; digested: number;     // 0..1
}

/* ---------------------------------- body: rig, motion, soft tissue ---------------------------------- */

export interface BodyState {
  mode: 'stand' | 'walk' | 'run' | 'sit' | 'lie' | 'eat' | 'reach' | 'ragdoll' | 'pose';
  speed: number; gaitPhase: number;                     // 0..1, 0 = right heel strike
  boneMatrices: Float32Array;                            // world * inverseBind, 16 floats per bone, atlas.rig order
  muscleActivation: Float32Array;                        // indexed by StructureId
  muscleLength: Float32Array;                            // current / rest, indexed by StructureId
  jointAngles: Record<string, [number, number, number]>; // clinical degrees: flexion, abduction, rotation
  jointTorques: Record<string, number>;                  // N·m
  grfL: [number, number, number]; grfR: [number, number, number];   // N
  com: [number, number, number];
  jawOpen: number; swallow: number;
  /** World metres. restToWorld and worldToRest already include origin and heading. */
  origin?: [number, number, number]; heading?: number;
  /** Where he is walking to; null once he has arrived and mode is 'stand' again. */
  destination?: [number, number, number] | null;
  /** Structures that can be lifted out now, and those already out. */
  movable?: StructureId[]; detached?: StructureId[];
}

/** A cut made by the user. Render draws the edges, body simulates them, physiology bleeds them. */
export interface Wound {
  id: number; path: [number, number, number][];         // rest-pose skin surface points
  depthM: number; layers: TissueId[]; vessels: StructureId[]; open: number;   // 0..1 how far it is retracted
  bleedMlMin: number;
}

/* ---------------------------------- micro ---------------------------------- */

export type MicroSiteId =
  | 'skin' | 'hair_follicle' | 'skeletal_muscle' | 'cardiac_muscle' | 'smooth_muscle' | 'compact_bone' | 'marrow' | 'cartilage' | 'nerve' | 'synapse' | 'cortex'
  | 'blood_vessel' | 'capillary' | 'alveolus' | 'villus' | 'gastric_pit' | 'colon_crypt' | 'liver_lobule' | 'islet' | 'nephron' | 'thyroid_follicle' | 'adrenal'
  | 'pituitary' | 'lymph_node' | 'spleen' | 'thymus' | 'retina' | 'cochlea' | 'olfactory' | 'taste_bud' | 'seminiferous_tubule' | 'tooth'
  | 'tendon' | 'cell' | 'nucleus' | 'mitochondrion' | 'membrane' | 'trachea' | 'oesophagus' | 'gallbladder';

/* ---------------------------------- commands: the ONLY way to change state across modules ---------------------------------- */

export type Command =
  // view
  | { type: 'system'; system: SystemId; opacity: number }
  | { type: 'isolate'; ids: StructureId[] | null }
  | { type: 'hide'; ids: StructureId[]; hidden: boolean }
  | { type: 'select'; id: StructureId | null }
  | { type: 'focus'; id?: StructureId; region?: string; ms?: number }
  | { type: 'camera'; position: [number, number, number]; target: [number, number, number]; fov?: number; ms?: number }
  | { type: 'preset'; name: string }
  | { type: 'peel'; depth: number }                                    // 0 = whole, 1 = down to the skeleton
  | { type: 'explode'; amount: number }
  | { type: 'section'; plane: 'axial' | 'coronal' | 'sagittal' | 'free' | null; offset?: number; normal?: [number, number, number]; photo?: boolean }
  | { type: 'xray'; amount: number }
  | { type: 'overlay'; name: 'none' | 'activation' | 'perfusion' | 'temperature' | 'stress' | 'oxygen'; on: boolean }
  | { type: 'environment'; name: string }
  | { type: 'quality'; tier: 'low' | 'medium' | 'high' | 'ultra' }
  // micro
  | { type: 'dive'; site: MicroSiteId; from?: StructureId } | { type: 'surface' }
  | { type: 'micro_depth'; depth: number; ms?: number } | { type: 'micro_view'; view: 'live' | 'histology' | 'electron' }
  // body
  | { type: 'motion'; mode: BodyState['mode']; speed?: number; /** degrees, + uphill */ incline?: number; /** absolute yaw in degrees, + towards +X */ heading?: number; /** walk there, world metres, then stop */ destination?: [number, number, number]; /** false: travel through the room */ treadmill?: boolean }
  | { type: 'joint'; joint: string; angles: [number, number, number] }
  | { type: 'push'; at: [number, number, number]; impulse: [number, number, number] }
  | { type: 'expression'; name: string; amount: number }
  | { type: 'look'; at: [number, number, number] | null }
  // hands-on
  | { type: 'tool'; tool: 'orbit' | 'select' | 'scalpel' | 'retractor' | 'forceps' | 'saw' | 'clamp' | 'suture' | 'probe' | 'stethoscope' | 'endoscope' | 'hammer' }
  | { type: 'incise'; path: [number, number, number][]; depthM: number; /** deepen this wound */ wound?: number; /** exposed structure to cut */ target?: StructureId }
  | { type: 'procedure'; name: 'laparotomy' | 'thoracotomy' | 'sternotomy' | 'craniotomy' | 'fasciotomy' | 'y_incision'; progress: number }
  | { type: 'retract'; wound: number; open: number }
  | { type: 'clamp'; vessel: StructureId; on: boolean }
  | { type: 'suture'; wound: number }
  | { type: 'grab'; id: StructureId; to: [number, number, number] | null; action?: 'detach' | 'replace'; /** first hit, world metres */ at?: [number, number, number] }
  | { type: 'heal' }
  // physiology
  | { type: 'eat'; food: string; amount?: number } | { type: 'drink'; fluid: string; ml: number }
  | { type: 'physio'; set: Partial<{ timeScale: number; hold_breath: boolean; ambientC: number; fio2: number; altitudeM: number; stress: number; sleep: boolean }> }
  | { type: 'drug'; name: string; doseMg: number }
  | { type: 'condition'; name: string; severity: number }
  | { type: 'stimulus'; kind: 'touch' | 'pain' | 'light' | 'sound' | 'knee_jerk' | 'smell'; at?: [number, number, number]; intensity: number }
  // app
  | { type: 'pause'; on: boolean } | { type: 'reset' };

/** One-way announcements. Anyone may listen. */
export interface Events {
  selected: { id: StructureId | null };
  hover: { id: StructureId | null; point?: [number, number, number] };
  heartbeat: { t: number }; breath: { t: number; inhale: boolean };
  heelstrike: { side: 'L' | 'R'; force: number };
  bite: { food: string }; swallow: { bolus: number };
  bleed: { wound: number; mlMin: number };
  wound: Wound; woundChanged: Wound; healed: Record<string, never>;
  dive: { site: MicroSiteId | null; scaleM: number };
  toast: { text: string }; error: { module: string; message: string };
  ready: { module: string };
}

/* ---------------------------------- modules and services ---------------------------------- */

export interface Services {
  anatomy: {
    atlas: Atlas; byId(id: StructureId): StructureRecord | undefined; byKey(key: string): StructureRecord | undefined;
    search(q: string, limit?: number): StructureRecord[];
    facts(key: string): StructureFacts | undefined;
    chunks: { chunk: AnatomyChunk; geometry: THREE.BufferGeometry }[];
    /** Centreline in rest pose, for blood flow, nerve impulses, food and the endoscope. */
    centerline(key: string): { points: Float32Array; radii: Float32Array } | undefined;
    state: StructureStateTexture;
    /** Hide single triangles, for split bones and cut organs; null restores them. */
    excludeTriangles?(geometry: THREE.BufferGeometry, mask: Uint8Array | null): void;
  };
  render: {
    /** Material for a tissue: skinned, reads StructureStateTexture, clips and caps itself. */
    material(tissue: TissueId, opts?: { skinned?: boolean; doubleSided?: boolean }): THREE.Material;
    pick(x: number, y: number): Promise<{ id: StructureId; point: [number, number, number]; normal: [number, number, number] } | null>;
    addPass(name: string, pass: unknown): void;
    quality: 'low' | 'medium' | 'high' | 'ultra';
  };
  body: { state: BodyState; wounds: Wound[]; restToWorld(p: [number, number, number], id?: StructureId): [number, number, number]; worldToRest?(p: [number, number, number], id?: StructureId): [number, number, number] };
  physio: { state: PhysioState; history(field: string, seconds: number): Float32Array };
  /** Documented in notes/inbox/opus-skin/opus-micro-frame.md. While active, the app gives up drag, wheel and camera. */
  micro: { site: MicroSiteId | null; scaleM: number; active?: boolean; blend?: number; bypass?: number; depth?: number; render?(): void; siteFor?(s: StructureRecord): MicroSiteId | null | undefined } & Record<string, any>;
}

export interface Ctx {
  renderer: THREE.WebGPURenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; canvas: HTMLCanvasElement;
  services: Partial<Services>;
  /** Resolves when another module has published its service. */
  need<K extends keyof Services>(k: K): Promise<Services[K]>;
  provide<K extends keyof Services>(k: K, v: Services[K]): void;
  cmd(c: Command): void; onCmd<T extends Command['type']>(t: T, f: (c: Extract<Command, { type: T }>) => void): () => void;
  emit<K extends keyof Events>(k: K, v: Events[K]): void; on<K extends keyof Events>(k: K, f: (v: Events[K]) => void): () => void;
}

/** Each src/<module>/index.ts default-exports one. Frame order: physio, body, anatomy, micro, app, render. */
export interface Module { id: keyof Services | 'app'; init(ctx: Ctx): Promise<void>; update?(dt: number, t: number): void; dispose?(): void }
