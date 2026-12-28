import type {StructureRecord,SystemId} from '../core/contracts';

export const hormoneNames:Record<string,[string,string]>={
  acth:['ACTH','Adrenocorticotropic hormone'],
  tsh:['TSH','Thyroid-stimulating hormone'],
  gh:['GH','Growth hormone'],
  adh:['ADH','Antidiuretic hormone (vasopressin)'],
  epo:['EPO','Erythropoietin'],
  pth:['PTH','Parathyroid hormone'],
  cck:['CCK','Cholecystokinin'],
  t3:['T3','Triiodothyronine'],
  t4:['T4','Thyroxine (tetraiodothyronine)'],
  angiotensin2:['Angiotensin II','Angiotensin II'],
};

export const systems:Record<SystemId,string>={
  integumentary:'Skin & hair',fascia:'Tissue layers',muscular:'Muscles',skeletal:'Bones',
  articular:'Joints',cardiovascular:'Heart & blood vessels',lymphatic:'Lymph vessels & nodes',
  nervous:'Brain & nerves',sensory:'Senses',endocrine:'Hormone glands',respiratory:'Airways & lungs',
  digestive:'Digestive tract',urinary:'Kidneys & bladder',reproductive:'Reproductive organs'
};
export const slices:Record<string,string>={
  sagittal:'Left / right',axial:'Top / bottom',coronal:'Front / back',free:'Any angle'
};
const names:Record<string,string>={
  patella:'kneecap',scapula:'shoulder blade',femur:'thigh bone',humerus:'upper arm bone',
  clavicle:'collarbone',tibia:'shinbone',fibula:'outer lower leg bone',mandible:'lower jaw',
  maxilla:'upper jaw',sternum:'breastbone',body_of_sternum:'breastbone shaft',
  radius:'forearm bone on the thumb side',ulna:'forearm bone on the little finger side',
  calcaneus:'heel bone',olecranon:'point of the elbow',coccyx:'tailbone',
  os_coxae:'hip bone',ilium:'upper hip bone',sacrum:'base of the spine',
  cranium:'skull',zygomatic_bone:'cheekbone',frontal_bone:'forehead bone',
  trachea:'windpipe',larynx:'voice box',pharynx:'throat',oesophagus:'food pipe',oral_cavity:'mouth',
  oropharynx:'throat behind the mouth',laryngopharynx:'lower throat',nasopharynx:'throat behind the nose',
  left_atrium:'upper left heart chamber',left_ventricle:'lower left heart chamber',
  right_atrium:'upper right heart chamber',right_ventricle:'lower right heart chamber',
  aorta:'main artery',myocardium:'heart muscle',pericardium:'sac around the heart',
  duodenum:'first part of the small intestine',jejunum:'middle part of the small intestine',
  ileum:'last part of the small intestine',colon:'large bowel',rectum:'end of the large bowel',
  oesophageal_hiatus:'opening for the food pipe',urinary_bladder:'bladder',
  cerebrum:'main part of the brain',tympanic_membrane:'eardrum',cochlea:'hearing organ in the inner ear',
  sciatic_nerve:'main nerve at the back of the thigh',femoral_nerve:'main nerve at the front of the thigh',
  median_nerve:'nerve through the carpal tunnel',gluteus_maximus:'large buttock muscle',
  gastrocnemius:'outer calf muscle',calcaneal_tendon:'Achilles tendon',
  pectoralis_major:'large chest muscle',deltoid:'shoulder muscle',biceps_brachii:'biceps',
  triceps_brachii:'triceps',rectus_abdominis:'front abdominal muscle',
};
export function plain(key:string){
  const side=key.match(/^(left|right)_/)?.[1];
  const word=names[key]??(side&&names[key.slice(side.length+1)]?side+' '+names[key.slice(side.length+1)]:undefined);
  return word&&word[0].toUpperCase()+word.slice(1);
}
const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
export function matchPlain(rows:StructureRecord[],query:string){
  const q=normalize(query);if(q.length<2)return [];
  return rows.filter(r=>{
    const word=plain(r.key);
    return word&&normalize(word).includes(q)||q==='esophagus'&&r.key==='oesophagus';
  }).sort((a,b)=>a.name.length-b.name.length);
}
