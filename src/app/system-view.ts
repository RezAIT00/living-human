import type {Command,StructureRecord,SystemId} from '../core/contracts';

type Camera=Extract<Command,{type:'camera'}>;

// A faint body edge gives local groups a reference for scale and location.
const local:ReadonlySet<SystemId>=new Set([
  'sensory','respiratory','digestive','urinary','reproductive','endocrine','articular',
]);

export const outlineOpacity=.045;
export const boneContext=.14;
const checklist={
  sensory:[
    ['the middle ear','left_malleus','right_incus','left_stapes'],
    ['the inner ear','left_cochlea','right_vestibule_of_internal_ear'],
    ['the nasal lining','mucosa_of_nasal_cavity'],
    ['the tongue','tongue'],
  ],
  endocrine:[
    ['the pancreas','pancreas'],['the hypothalamus','hypothalamus'],
    ['the thymus','left_lobe_of_thymus','right_lobe_of_thymus'],
    ['the testes','left_testis','right_testis'],
    ['the parathyroid glands','left_superior_parathyroid_gland','right_inferior_parathyroid_gland'],
  ],
};
export function systemNote(id:SystemId,records:StructureRecord[]){
  if(id!=='sensory'&&id!=='endocrine')return '';
  const keys=new Set(records.filter(r=>r.system===id||r.alsoIn?.includes(id)).map(r=>r.key));
  const missing=checklist[id].filter(([, ...items])=>items.some(x=>!keys.has(x))).map(([name])=>name);
  if(missing.length)return 'This view does not yet include all of '+missing.join(', ')+'.';
  return id==='sensory'?'The nasal lining and tongue mark smell and taste. Their receptors appear in Microscopy.':
    'Turn to the back to see the four tiny parathyroid glands behind the thyroid.';
}

export function systemView(id:SystemId,records:StructureRecord[],width:number,height:number,left:number,right:number):Camera|undefined{
  if(!local.has(id)||width<=0||height<=0)return;
  const members=records.filter(r=>r.system===id||r.alsoIn?.includes(id));
  if(!members.length)return;
  const low=(a:number)=>Math.min(...members.map(r=>r.bbox[a]));
  const high=(a:number)=>Math.max(...members.map(r=>r.bbox[a+3]));
  const bottom=low(1),top=high(1),rightEdge=low(0),leftEdge=high(0);
  const mid=(rightEdge+leftEdge)/2;
  const angle=id==='sensory'?.31:id==='endocrine'?.24:id==='reproductive'?2.52:0;
  // Fit the near side of the envelope, with some space around head and pelvis.
  const span=Math.max(id==='reproductive'?.46:.265,1.19*(top-bottom),1.12*(leftEdge-rightEdge)*height/Math.max(.4*width,right-left));
  const fov=29,dist=span/(2*Math.tan(fov*Math.PI/360))+(high(2)-low(2))*.46;
  const y=id==='reproductive'?.859:(bottom+top)/2-.012*span,z=(low(2)+high(2))/2;
  const offset=Math.abs(left+right-width)<width*.38?(width-left-right)*.5*span/height:0;
  const tx=mid+offset*Math.cos(angle),tz=z-offset*Math.sin(angle);
  const rise=id==='reproductive'?.105:0;
  return {type:'camera',target:[tx,y,tz],position:[tx+dist*Math.sin(angle),y+rise,tz+dist*Math.cos(angle)],fov,ms:410};
}
