import { Prepared } from './prepare'
import {chestAngle,hinge} from './chest'
import { BufferGeometry } from 'three/webgpu'
import type { Services,StructureRecord } from '../core/contracts'
import { clamp,smooth,v } from './rig'
import type { Path } from './incision'

interface RigidRib {g:BufferGeometry,indices:number[],points:number[],normals:number[],level:number,side:number}
type Region='sternum'|'rib'|'fascia'|'linea'|'lining'|'thymus'|'pleura'|'apron'
interface Point {i:number;x:number;y:number;z:number;dx:number;dy:number;region:Region}
interface Patch {g:BufferGeometry;points:Point[]}
function region(chest:boolean,s:StructureRecord):Region|undefined{
  const k=s.key
  if(k==='superficial_fascia'||k==='deep_fascia')return 'fascia'
  if(chest){
    if(/manubrium_of_sternum|body_of_sternum|xiphoid_process/.test(k))return 'sternum'
    if(/^rib[1-7]_/.test(s.bone??'')||/costal_cartilage_of_(first|second|third|fourth|fifth|sixth|seventh)_rib/.test(k))return 'rib'
    if(k.includes('pectoral_fascia'))return 'fascia'
    if(k==='pericardium')return 'lining'
    if(k.endsWith('_lobe_of_thymus'))return 'thymus'
    if(s.tissue==='lung'||k==='pleura')return 'pleura'
  }else{
    if(k==='linea_alba')return 'linea'
    if(k.includes('investing_abdominal_fascia'))return 'fascia'
    if(k==='parietal_peritoneum')return 'lining'
    if(k==='greater_omentum')return 'apron'
  }
}
// Keep the native atlas IDs, index runs, rest weights and shared materials.
// These are temporary displacements of selected support surfaces, reversible
// from their bind positions. No new organ shells or fake organ colours.
export class Exposure extends Prepared{
  patches:Patch[]=[]
  ribs:RigidRib[]=[]
  constructor(readonly chest:boolean,path:Path,a:Services['anatomy'],defer=false){
    super()
    this.initialize(this.build(path,a,chest),defer)
  }
  private *build(path:Path,a:Services['anatomy'],chest:boolean){
    const p=v()
    const surface=path.box.clone().expandByScalar(chest?.055:.08)
    for(const {geometry:g,chunk} of a.chunks){
      const ids=new Map<number,Region>(),ribs=new Map<number,RigidRib>()
      for(const id of chunk.structures){
        const s=a.byId(id),r=s&&region(chest,s)
        if(r==='rib'){
          // Costal cartilage spans the mobile ribs and their sternal attachments.
          const rib={g,indices:[],points:[],normals:[],level:s!.bone?Number(s!.bone[3]):5,side:s!.side==='L'||s!.bone?.endsWith('L')?1:-1}
          this.ribs.push(rib);ribs.set(id,rib)
        }else if(r)ids.set(id,r)
      }
      if(!ids.size&&!ribs.size)continue
      const I=g.attributes._structureid,P=g.attributes.position,points:Point[]=[]
      for(let i=0;i<P.count;i++){
        if(!(i%1024))yield
        const id=I.getX(i),part=ids.get(id)
        const rib=ribs.get(id)
        if(rib){
          const N=g.attributes.normal
          rib.indices.push(i)
          rib.points.push(P.getX(i),P.getY(i),P.getZ(i))
          if(N)rib.normals.push(N.getX(i),N.getY(i),N.getZ(i))
          continue
        }
        if(!part)continue
        p.fromBufferAttribute(P,i)
        const {x,y,z}=p
        if(z<-.028||Math.abs(x)>.164)continue
        if(part==='fascia'&&!surface.containsPoint(p))continue
        if(part==='apron'||part==='thymus'){
          const dx=part==='thymus'?(a.byId(id)!.side==='L'?1:-1):0
          const dy=part==='apron'?smooth(.108,.036,Math.abs(x))*Math.max(0,1.15-y):0
          if(dx||dy)points.push({i,x,y,z,dx,dy,region:part})
          continue
        }
        const dir=Math.sign(x)
        if(part==='pleura'){
          // The anterior lung margins follow the parted chest wall. Apply
          // equal displacements to the overlying pleura and the lobes. Fade
          // before the hilum and lateral rib cage.
          const margin=.28+(dir<0?.51:.32)*smooth(1.399,1.344,y)
          // Move each transverse strip together until it approaches the
          // ribs. Retracting just its inner edge would compress the lobe.
          const strip=smooth(1.17,1.222,y)*smooth(1.415,1.362,y)
          const dx=dir*strip*smooth(.012,.073,z)*smooth(.184,.095,Math.abs(x))*margin
          if(dx)points.push({i,x,y,z,dx,dy:0,region:part})
          continue
        }
        const hit=path.nearest(p),u=hit.u
        if(part==='fascia'&&hit.distance>(chest?.055:.08))continue
        const taper=path.taper(u)**.66
        const inward=smooth(-.028,.058,z)
        const sx=part==='fascia'?taper*inward*smooth(.055,.024,hit.distance):
          dir*taper*inward*smooth(.164,.024,Math.abs(x))
        // The folded umbilicus dips well below the surrounding abdominal
        // wall when its cut edge is drawn aside. Let the fascia tuck under
        // this extra depth over a wider patch than the rest of the lip.
        const notch=!chest&&part==='fascia'?smooth(.08,.045,hit.distance)*smooth(.97,1.024,y)*smooth(1.105,1.067,y)*smooth(.046,.084,z):0
        if(sx||notch)points.push({i,x,y,z,dx:sx,dy:notch,region:part})
      }
      if(points.length)this.patches.push({g,points})
    }
  }
  shape(half:number,stage:number){
    const angle=chestAngle(half,stage)
    for(const {g,indices,points,normals,level,side} of this.ribs){
      const rotation=angle*(level===7?.64:level===6?.82:1)
      const p=hinge(side,level),c=Math.cos(rotation),s=side*Math.sin(rotation)
      const P=g.attributes.position,N=g.attributes.normal
      for(let i=0,k=0;i<indices.length;i++,k+=3){
        const x=points[k]-p.x,z=points[k+2]-p.z
        P.setXYZ(indices[i],p.x+x*c+z*s,points[k+1],p.z+z*c-x*s)
        if(N)N.setXYZ(indices[i],c*normals[k]+s*normals[k+2],normals[k+1],c*normals[k+2]-s*normals[k])
      }
      P.needsUpdate=true
      if(N)N.needsUpdate=true
    }
    const bone=smooth(.43,.75,stage)*half*.74
    const fascia=smooth(.14,.52,stage)*half*.79
    const opening=this.chest?smooth(.85,.995,stage):smooth(.60,.76,stage)
    const lining=opening*half*(this.chest?.8:.7)
    const rise=.89*smooth(.73,1,stage)*clamp(half/.027)
    for(const {g,points} of this.patches){
      const pos=g.attributes.position
      for(const {i,x,y,z,dx,dy,region} of points){
        // The paired superficial fascia glides on the underlying muscle.
        // Translating it with the ribs would pull it out through the skin.
        const travel=region==='apron'||region==='fascia'?0:region==='lining'||region==='thymus'?lining:region==='linea'?fascia:bone
        const tuck=region==='fascia'?Math.min(.008,.3*half)*smooth(0,.35,stage)*Math.abs(dx)+.015*dy*smooth(.012,.044,half):0
        const fold=region==='apron'?Math.sin((y-.9)*126)*.008*rise:0
        pos.setXYZ(i,x+dx*travel,y+(region==='apron'?dy*rise:0),z+fold-tuck)
      }
      pos.needsUpdate=true
    }
  }
  restore(){this.shape(0,0)}
}
