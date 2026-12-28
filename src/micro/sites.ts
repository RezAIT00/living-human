import type { MicroSiteId, StructureRecord, TissueId } from '../core/contracts';
import type { LevelDef } from './engine/stage';
import type { Stop } from './engine/rig';
import { skin } from './levels/skin';
import { skeletalMuscle } from './levels/muscle';
import { liver } from './levels/liver';
import { lung } from './levels/lung';
import { villus } from './levels/villus';
import { trachea } from './levels/trachea';
import { oesophagus } from './levels/oesophagus';
import { gallbladder } from './levels/gallbladder';
import { nephron } from './levels/nephron';
import { capillary } from './levels/capillary';
import { islet } from './levels/islet';
import { nerve } from './levels/nerve';
import { membrane } from './levels/membrane';
import { synapse } from './levels/synapse';
import { cell, mitochondrion } from './levels/organelle';
import { cardiac } from './levels/cardiac';
import { bone } from './levels/bone';
import { cortex } from './levels/cortex';
import { vessel } from './levels/vessel';
import { cartilage } from './levels/cartilage';
import { marrow } from './levels/marrow';
import { retina } from './levels/retina';
import { colon } from './levels/colon';
import { stomach } from './levels/stomach';
import { thyroid } from './levels/thyroid';
import { lymph } from './levels/lymph';
import { tendon } from './levels/tendon';
import { tooth } from './levels/tooth';
import { cochlea } from './levels/cochlea';
import { spleen } from './levels/spleen';
import { adrenal } from './levels/adrenal';
import { hair } from './levels/hair';
import { taste } from './levels/taste';
import { testis } from './levels/testis';
import { smell } from './levels/smell';
import { smooth } from './levels/smooth';
import { pituitary } from './levels/pituitary';
import { thymus } from './levels/thymus';
export interface Site { id: MicroSiteId; title: string; blurb: string; from: string[]; match?: RegExp; levels: LevelDef[]; stops: Stop[]; hero?: number; handover?: [number, number]; /** key of a neighbour: go in on the side of the structure that faces it */ beside?: string }
const nucleus: Site = { ...skin, id: 'nucleus', title: 'Cell nucleus', blurb: 'Where the DNA of a skin cell is kept.', hero: 4 };
export const SITES: Partial<Record<MicroSiteId, Site>> = Object.fromEntries([skin, trachea, oesophagus, gallbladder, skeletalMuscle, cardiac, bone, liver, lung, villus, nephron, capillary, islet, nerve, membrane, synapse, mitochondrion, cell, nucleus, cortex, vessel, cartilage, marrow, retina, colon, stomach, thyroid, lymph, tendon, tooth, cochlea, spleen, adrenal, hair, taste, testis, smell, smooth, pituitary, thymus].map((s) => [s.id, s]));
for (const site of Object.values(SITES)) for (const st of site!.stops) { const d = site!.levels.find((l) => l.id === st.level); if (d && st.fov > (d.wide ?? 0)) { d.wide = st.fov; d.wideAt = st.at[0]; d.wideDown = -st.at[1]; } }
/** Tissue of a structure -> the scene that shows it. Tissues without a scene of their own (fascia, meninges ...) return nothing rather than a near miss. */
const BY_TISSUE: Partial<Record<TissueId, MicroSiteId>> = { skin: 'skin', muscle: 'skeletal_muscle', myocardium: 'cardiac_muscle', bone_cortical: 'compact_bone', nerve: 'nerve', artery: 'blood_vessel', vein: 'blood_vessel', capillary: 'capillary', bone_cancellous: 'marrow', retina: 'retina', large_bowel: 'colon_crypt', stomach: 'gastric_pit', tooth: 'tooth', tendon: 'tendon', ligament: 'tendon', thyroid: 'thyroid_follicle', spleen: 'spleen', adrenal: 'adrenal', hair: 'hair_follicle', gonad: 'seminiferous_tubule', marrow: 'marrow', lung: 'alveolus', small_bowel: 'villus', liver: 'liver_lobule', pancreas: 'islet', kidney_cortex: 'nephron', bladder: 'smooth_muscle' };
/** Structures whose tissue class is too broad to tell. */
const BY_KEY: Record<string, MicroSiteId> = { tongue: 'taste_bud', mucosa_of_nasal_cavity: 'olfactory', mucosa_of_stomach: 'gastric_pit', adenohypophysis: 'pituitary', neurohypophysis: 'pituitary', left_lobe_of_thymus: 'thymus', right_lobe_of_thymus: 'thymus', left_ureter: 'smooth_muscle', right_ureter: 'smooth_muscle' };
/** Folds of the cortex, not the deep grey nuclei: those are built differently. */
const FOLD = /gyr|sulc|_pole$|cuneus|parietal_lobule|temporal_plane|^(left|right)_lat_fis|insula/;
export function siteFor(s: StructureRecord): MicroSiteId | undefined { const id = s.tissue === 'brain_grey' && FOLD.test(s.key) ? 'cortex' : s.tissue === 'lymph' && /node/.test(s.key) ? 'lymph_node' : /cochlea$/.test(s.key) ? 'cochlea' : BY_KEY[s.key] ? BY_KEY[s.key] : s.tissue === 'skin' && /_(parietal|occipital)_region$/.test(s.key) ? 'hair_follicle' : BY_TISSUE[s.tissue]; return id && SITES[id] ? id : undefined; }
