import type { BufferAttribute } from 'three/webgpu'
import type { Services, StructureRecord } from '../core/contracts'
import { bones, ids } from './rig'
import { organ } from './space'
import { coronary } from './coronary'

// A forceps pull can act on any part of an organ. Adjacent supporting
// membranes and entering vessels separate at removal. They must not remain
// stretched from their original trunk all the way to the lifted specimen.
export function member(rec:StructureRecord){
  if(rec.key==='pericardium')return ''
  // The same IDs must bypass aperture culling while the heart is out.
  // Otherwise branches appear and disappear as the camera turns.
  if((rec.tissue==='artery'||rec.tissue==='vein')&&coronary.test(rec.key))return 'heart'
  if(rec.key.endsWith('_taenia'))return 'colon'
  return organ(rec)
}
export function suspension(rec:StructureRecord){
  const k=rec.key
  if(/^(pericardium|ascending_aorta|pulmonary_trunk|superior_vena_cava|inferior_vena_cava_thoracic_part)$/.test(k))return 'heart'
  if(/pulmonary_(artery|vein|ligament)|main_bronchus/.test(k))return rec.side?'lung_'+rec.side:''
  if(/mesentery_of_small_intestine|superior_mesenteric_(artery|vein)/.test(k))return 'bowel'
  if(/mesocolon|inferior_mesenteric_(artery|vein)/.test(k))return 'colon'
  if(/hepatic_portal_vein|hepatic_(artery|vein)|falciform_ligament/.test(k))return 'liver'
  if(/splenic_(artery|vein)/.test(k))return 'spleen'
  if(/renal_(artery|vein)/.test(k)&&rec.side)return 'kidney_'+rec.side
  if(/gastric_(artery|vein)|oesophagus/.test(k))return 'stomach'
  return ''
}

type Patch={joint:BufferAttribute,indices:Uint32Array}
export class Attachments{
  private patches=new Map<string,Patch[]>()
  constructor(readonly anatomy:Services['anatomy']){}
  release(name:string){
    if(this.patches.has(name))return
    const patches:Patch[]=[],id=ids[name]
    for(const {chunk,geometry:g} of this.anatomy.chunks){
      const {skinIndex:J,skinWeight:W,_structureid:I}=g.attributes
      if(!J||!W||!I)continue
      if(!['vein','artery','nerve','fascia','airway','mucosa','oesophagus','ligament'].includes(chunk.tissueClass))continue
      const affected:number[]=[]
      // Preserve the small surface vessels wholly within the organ.
      const keep=new Set<number>()
      for(const s of chunk.structures){
        const rec=this.anatomy.byId(s)
        if(!rec)continue
        if(name==='heart'&&coronary.test(rec.key))keep.add(s)
        // The collecting system leaves with the kidney. Its ureter stays
        // attached to the bladder and rejoins the pelvis on replacement.
        if(name.startsWith('kidney_')&&member(rec)===name)keep.add(s)
        if(name==='lung_'+rec.side&&rec.tissue==='airway'&&!/main_bronchus/.test(rec.key))keep.add(s)
      }
      const j=J.array,w=W.array
      for(let k=0;k<j.length;k++)if(j[k]===id&&w[k]&&!keep.has(I.getX(k>>2)))affected.push(k)
      if(affected.length)patches.push({joint:J as BufferAttribute,indices:Uint32Array.from(affected)})
    }
    this.patches.set(name,patches)
    this.apply(patches,bones[id].parent)
  }
  private apply(list:Patch[],bone:number){
    for(const {joint,indices} of list){
      const arr=joint.array
      for(const i of indices)arr[i]=bone
      joint.needsUpdate=true
    }
  }
  restore(name:string){
    const patches=this.patches.get(name)
    if(patches)this.apply(patches,ids[name])
    this.patches.delete(name)
  }
  reset(){for(const name of this.patches.keys())this.restore(name)}
}
