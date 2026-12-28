import { BufferAttribute, BufferGeometry, Color, DoubleSide, Matrix4, Ray, SkinnedMesh, type Material, type Skeleton } from 'three/webgpu'
import type { Ctx, StructureRecord, Wound } from '../core/contracts'
import { BodyMaterial } from '../render/shared'
import type { Exclusions } from './exclude'
import { Path, SkinSurface, Split } from './incision'
import type { Triple } from './rig'
import { Wall } from './wall'
import { clamp, v } from './rig'
import type { ModelState } from '../physio/fields'
import { territory } from '../physio/vascular'

// Internal cuts belong to the selected anatomical surface. A body wall's
// layered colour map would incorrectly draw another epidermis on the liver.
export type DeepEntry={
  path:Path,split:Split,w:Wound,wall:Wall,closed:boolean,base:Float32Array
}
function solidTissue(tissue:string){
  return !/^(artery|vein|capillary|lymph|airway|stomach|small_bowel|large_bowel|oesophagus|bladder|gallbladder)$/.test(tissue)
}
function dye(entry:DeepEntry,tissue:string){
  const g=entry.wall.mesh.geometry
  delete entry.wall.mesh.userData.cavity
  const {depth,color,uv}=g.attributes
  const paint=new Color(),c=new Color(
    /bone/.test(tissue)?0xd0ab88:/ligament|fascia|tendon/.test(tissue)?0xe4c8aa:
    /muscle|myocardium/.test(tissue)?0xa44437:tissue==='liver'?0x733831:tissue==='lung'?0xbe7470:0xa8584b
  )
  for(let i=0;i<color.count;i++){
    const d=depth.getX(i),u=uv.getX(i)
    const grain=Math.sin(u*2233+d*651+Math.sin(d*1452))
    const tone=.8+.09*grain+.065*Math.sin(3744*d+u*2372)
    paint.copy(c).multiplyScalar(tone*(.52+.48*Math.exp(-d*73)))
    color.setXYZ(i,paint.r,paint.g,paint.b)
  }
  color.needsUpdate=true
}

// Replace only the selected structure in its shared chunk. The canonical
// geometry and its index stay in place for organ motion and measurements.
export class DeepSurface{
  private readonly mask:Uint8Array
  private readonly original=new BufferGeometry()
  private readonly source:BufferGeometry
  private readonly map:Uint32Array
  private mesh:SkinnedMesh
  private owned?:Material
  private base=new Float32Array()
  private version=-1
  private applied=false
  readonly entries:DeepEntry[]=[]
  constructor(readonly ctx:Ctx,readonly masks:Exclusions,readonly rec:StructureRecord,private skeleton:Skeleton){
    const a=ctx.services.anatomy!
    const data=a.chunks.find(c=>c.chunk.tissueClass===rec.tissue&&c.chunk.structures.includes(rec.id))??
      a.chunks.find(c=>c.chunk.structures.includes(rec.id))
    if(!data?.geometry.index)throw new Error('The selected structure has no triangulated surface.')
    const g=this.source=data.geometry,ids=g.attributes._structureid
    const index=g.index!.array
    const lookup=new Map<number,number>(),tri:number[]=[]
    this.mask=new Uint8Array(index.length/3)
    for(let i=0;i<index.length;i+=3)if(ids.getX(index[i])===rec.id){
      this.mask[i/3]=1
      for(let j=i;j<i+3;j++){
        const old=index[j]
        let local=lookup.get(old)
        if(local===undefined){local=lookup.size;lookup.set(old,local)}
        tri.push(local)
      }
    }
    if(!lookup.size)throw new Error('The selected surface is empty.')
    this.map=Uint32Array.from(lookup.keys())
    const geo=this.original
    for(const [key,attr] of Object.entries(g.attributes)){
      const A=(key==='position'?g.attributes.restPosition:key==='normal'?g.attributes.restNormal:undefined)??attr
      if(key==='restPosition'||key==='restNormal')continue
      const Ctor=A.array.constructor as new(n:number)=>typeof A.array
      const ar=new Ctor(lookup.size*A.itemSize)
      for(let j=0;j<this.map.length;j++){
        const i=this.map[j]
        for(let k=0;k<A.itemSize;k++)ar[j*A.itemSize+k]=A.array[i*A.itemSize+k]
      }
      geo.setAttribute(key,new BufferAttribute(ar,A.itemSize,A.normalized))
    }
    geo.setIndex(tri)
    const tissue=data.chunk.tissueClass
    const mat=ctx.scene.userData.fragmentMaterial?.(tissue)??ctx.services.render?.material(tissue,{skinned:true,doubleSided:true})??
      (this.owned=new BodyMaterial({color:0xa8584b,side:DoubleSide}))
    this.mesh=new SkinnedMesh(geo,mat)
    this.mesh.name='incised-'+rec.key
    this.mesh.frustumCulled=false
    this.mesh.castShadow=this.mesh.receiveShadow=true
    this.mesh.userData.structure=rec.id;this.mesh.userData.tissue=tissue
    this.mesh.bind(skeleton,new Matrix4())
  }
  project(raw:Triple[]){
    const surface=new SkinSurface(this.original),path=new Path(raw,surface)
    if(!solidTissue(this.rec.tissue))return path
    // Follow each local normal to the opposite surface of this shell.
    // Leave a thin bridge in a solid organ, including near a tapering
    // lobe. Do not confuse the entry face with the far side.
    const steps=Math.ceil(path.length/.0015),r=new Ray(),p=v()
    const thickness=path.thickness=new Float32Array(steps+1).fill(.14)
    const points=path.points
    for(let i=0,j=1;i<=steps;i++){
      const u=i*path.length/steps
      while(j+1<points.length&&points[j].u<u)j++
      const a=points[j-1],b=points[j],t=clamp((u-a.u)/(b.u-a.u))
      r.direction.lerpVectors(a.n,b.n,t).normalize().negate()
      p.lerpVectors(a.p,b.p,t)
      r.origin.copy(p).addScaledVector(r.direction,-.001)
      const hits=surface.tree.raycast(r,DoubleSide,.0012,.20)
      for(const h of hits){
        if(!h.face||h.face.normal.dot(r.direction)<=0)continue
        thickness[i]=Math.max(.00035,Math.min(thickness[i],.8*(h.distance-.001)))
      }
    }
    // Bound changes between adjacent samples near a silhouette. A
    // discontinuous normal can otherwise produce an isolated deep spike.
    for(let i=1;i<=steps;i++)thickness[i]=Math.min(thickness[i],thickness[i-1]+.003)
    for(let i=steps-1;i>=0;i--)thickness[i]=Math.min(thickness[i],thickness[i+1]+.003)
    return path
  }
  cut(w:Wound,path:Path){
    const g=this.mesh.geometry
    if(this.base.length)g.attributes.position.array.set(this.base)
    for(const e of this.entries)e.split.restore(g)
    const split=new Split(g,path)
    if(split.line.length<2){
      split.geometry.dispose();this.reshape()
      return
    }
    for(const older of this.entries)if(older.split.connect(split)){
      older.wall.rebuild(older.split)
      dye(older,this.rec.tissue)
    }
    const wall=new Wall(w,this.skeleton)
    wall.mesh.name='inner-wound-'+w.id
    const material=this.ctx.scene.userData.innerCutMaterial?.(this.rec.id)
    if(material)wall.mesh.material=material
    const solid=solidTissue(this.rec.tissue)
    Object.assign(wall.mesh.userData,{woundId:w.id,structure:this.rec.id,tissue:this.rec.tissue,
      solid,aperture:solid?.21:.72})
    wall.rebuild(split)
    const e:DeepEntry={path,split,w,wall,closed:false,base:new Float32Array()}
    dye(e,this.rec.tissue)
    this.entries.push(e)
    if(!this.applied){
      this.masks.apply(this,this.source,this.mask)
      this.applied=true;this.ctx.scene.add(this.mesh)
    }
    split.replace(g,this.entries)
    this.mesh.geometry=split.geometry
    this.ctx.scene.add(wall.mesh)
    this.reshape()
    return e
  }
  reshape(){
    if(!this.entries.length)return
    const g=this.mesh.geometry
    if(this.base.length===g.attributes.position.array.length)g.attributes.position.array.set(this.base)
    const group=this.entries.map(e=>({e,path:e.path,half:e.closed?.00005:e.path.halfWidth(e.w.depthM,e.w.open),depth:e.w.depthM}))
    for(const {e} of group)e.split.restore(g)
    for(const {e,half} of group)e.split.deform(half,g,true)
    for(const {e,half} of group){
      const wall=e.wall
      if(e.w.depthM!==wall.depths.at(-1)){wall.rebuild(e.split);dye(e,this.rec.tissue)}
      wall.shape(e.path,half,g)
      e.base=Float32Array.from(wall.mesh.geometry.attributes.position.array)
    }
    this.base=Float32Array.from(g.attributes.position.array)
    this.version=-1;this.update()
  }
  update(){
    if(!this.entries.length)return
    const state=this.ctx.services.physio?.state as ModelState|undefined
    const key=territory(this.rec)??this.rec.tissue
    const bed=state?.organs?.[key]
    const perf=clamp(bed?.perfusion??1)
    for(const e of this.entries){
      const data=e.wall.mesh.userData
      data.perfusion=perf
      data.saturation=bed?.saturation
      data.flowMlMin=bed?.flowMlMin
      data.blood=e.closed?0:clamp(.41*perf+.095*Math.sqrt(Math.max(0,e.w.bleedMlMin)),0,1.5)
    }
    const P=this.source.attributes.position as BufferAttribute
    if(P.version===this.version)return
    this.version=P.version
    const g=this.mesh.geometry,Q=g.attributes.position
    const rest=this.original.attributes.position.array,p=Q.array
    for(let j=0;j<this.map.length;j++){
      const i=this.map[j]
      for(let k=0;k<3;k++)p[j*3+k]=this.base[j*3+k]+(P.array[i*3+k]-rest[j*3+k])
    }
    for(const e of this.entries)e.split.propagate(g,this.base)
    Q.needsUpdate=true
    for(const e of this.entries){
      const wall=e.wall,D=wall.mesh.geometry.attributes.position
      for(let s=0;s<2;s++){
        for(let i=0;i<wall.line.length;i++){
          const lip=wall.line[i].lip
          if(lip===undefined)continue
          const off=3*(s?(wall.line[i].positive??lip+1):lip),q=3*(s*wall.line.length+i)*wall.depths.length
          for(let k=0;k<3;k++){
            const shift=p[off+k]-this.base[off+k]
            for(let j=q+k;j<q+3*wall.depths.length;j+=3)D.array[j]=e.base[j]+shift
          }
        }
      }
      D.needsUpdate=true
    }
  }
  dispose(){
    this.mesh.removeFromParent();this.original.dispose();this.masks.release(this)
    if(this.mesh.geometry!==this.original)this.mesh.geometry.dispose()
    for(const e of this.entries)e.wall.dispose()
    this.owned?.dispose()
  }
}
