import {BufferAttribute,type BufferGeometry} from 'three/webgpu'
import type {Services} from '../core/contracts'
import {clamp,smooth} from './rig'
import {Prepared} from './prepare'

// Include both posterior left ventricular veins even though their names
// in the atlas do not contain "cardiac". They run with the coronary tree.
export const coronary=/coronary|anterior_interventricular|circumflex_artery_of_heart|cardiac_vein|inferior_vein_of_left_ventricle/

interface Group {
  g:BufferGeometry
  ids:number[]
  offset:number
  count:number
  sample:Uint32Array
  lift:Float32Array
  index:Uint32Array
  weight:Float32Array
}

// Transfer epicardial movement to the surface vessels. The heart bone
// already moves all of these points together. Store only the displacement
// of the nearest patch of moving myocardium within that common frame.
export class Coronaries extends Prepared {
  readonly groups:Group[]=[]
  readonly visibleIds:number[]=[]
  readonly chunkCount:number
  constructor(readonly wall:BufferGeometry,a:Services['anatomy'],defer=false){
    super()
    this.chunkCount=a.chunks.length
    for(const {chunk} of a.chunks){
      if(chunk.tissueClass!=='vein'&&chunk.tissueClass!=='artery')continue
      for(const id of chunk.structures)if(coronary.test(a.byId(id)?.key??''))this.visibleIds.push(id)
    }
    this.initialize(this.build(a),defer)
  }
  private *build(a:Services['anatomy']){
    if(!this.visibleIds.length)return
    const M=this.wall.attributes
    const xyz=(M.restPosition??M.position).array
    const outer=new Set(a.atlas.structures.filter(s=>/^(left|right)_(atrium|ventricle)$/.test(s.key)).map(s=>s.id))
    // Each rest-space lattice site follows the nearest muscle sample.
    // Blending the sites avoids both a per-frame surface search and jumps
    // where adjacent venous rings lie over different chambers.
    const unit=1/.004
    const cell=(x:number,y:number,z:number)=>x+256*y+65536*z
    const cells=new Map<number,{distance:number,at:number}>()
    for(let j=0;j<xyz.length;j+=3){
      if(j%3072===0)yield
      if(!outer.has(M._structureid.getX(j/3)))continue
      const x=xyz[j]*unit,y=xyz[j+1]*unit,z=xyz[j+2]*unit
      const x0=Math.round(x),y0=Math.round(y),z0=Math.round(z)
      for(let a=x0-1;a<=x0+1;a++)for(let b=y0-1;b<=y0+1;b++)for(let c=z0-1;c<=z0+1;c++){
        const key=cell(a,b,c),d=(x-a)**2+(y-b)**2+(z-c)**2
        const sample=cells.get(key)
        if(!sample)cells.set(key,{distance:d,at:j})
        else if(d<sample.distance){sample.at=j;sample.distance=d}
      }
    }
    for(const {geometry:g,chunk} of a.chunks){
      if(chunk.tissueClass!=='vein'&&chunk.tissueClass!=='artery')continue
      const ids=chunk.structures.filter(i=>this.visibleIds.includes(i))
      if(!ids.length)continue
      const attr=g.attributes,selected=new Set(ids),verts:number[]=[]
      if(!attr.restPosition)g.setAttribute('restPosition',attr.position.clone())
      const rest=attr.restPosition
      for(let i=0;i<rest.count;i++){
        if(!(i%16384))yield
        if(selected.has(attr._structureid.getX(i)))verts.push(i*3)
      }
      if(!verts.length)continue
      const sample=Uint32Array.from(verts)
      const index=new Uint32Array(8*verts.length),weight=new Float32Array(index.length)
      const normal=attr.normal.array,P=rest.array
      const lift=new Float32Array(verts.length*3),N=this.wall.attributes.restNormal?.array??this.wall.attributes.normal.array
      const surface=new Set(ids.filter(id=>!/septal|coronary_sinus|left_coronary_artery/.test(a.byId(id)!.key)))
      for(let j=0;j<verts.length;j++){
        if(!(j%128))yield
        const i=verts[j],base=j*8
        // A cross-section should translate together. Refer both walls of
        // each tube to their shared centre using the signed lumen radius.
        const r=attr._radius?.getX(i/3)??0
        const x=(P[i]-r*normal[i])*unit,y=(P[i+1]-r*normal[i+1])*unit,z=(P[i+2]-r*normal[i+2])*unit
        const x0=Math.floor(x),y0=Math.floor(y),z0=Math.floor(z)
        const dx=x-x0,dy=y-y0,dz=z-z0
        // When freed of pericardial compression, drape the surface
        // vessels over the relaxing epicardium. Use the tangent planes
        // of the same anchors for signed depth and displacement. Spare
        // the sinus, the ostia and the penetrating septal branches.
        const free=surface.has(attr._structureid.getX(i/3))?smooth(1.325,1.311,y/unit):0
        const target=.00014+.65*Math.abs(r)
        let total=0,u=0,w=0,h=0
        for(let l=0;l<8;l++){
          const a=l&1,b=(l>>1)&1,c=l>>2
          const anchor=cells.get(cell(x0+a,y0+b,z0+c))
          if(!anchor)continue
          index[base+l]=anchor.at
          weight[base+l]=(a?dx:1-dx)*(b?dy:1-dy)*(c?dz:1-dz)
          const k=anchor.at,f=weight[base+l]
          total+=f
          if(!free)continue
          const nx=N[k],ny=N[k+1],nz=N[k+2]
          const d=nx*(x/unit-xyz[k])+ny*(y/unit-xyz[k+1])+nz*(z/unit-xyz[k+2])
          const step=clamp(target-d,-.00065,.0023)*smooth(.006,.003,Math.abs(d))*f
          u+=nx*step;w+=ny*step;h+=nz*step
        }
        if(total>.02){
          for(let k=base;k<base+8;k++)weight[k]/=total
          lift[j*3]=free*u/total;lift[j*3+1]=free*w/total;lift[j*3+2]=free*h/total
        }
      }
      const offset=sample[0],count=sample[sample.length-1]+3-offset
      this.groups.push({g,ids,offset,count,sample,index,weight,lift})
    }
  }
  drive(a:Services['anatomy'],pulse:number,liftM=0){
    this.finish()
    const relief=smooth(.003,.068,liftM)
    const {restPosition,position}=this.wall.attributes
    const rest=restPosition.array,moved=position.array
    for(const {g,ids,sample,index,weight,lift,offset,count} of this.groups){
      if(!ids.some(id=>a.state.get(id).opacity>.001))continue
      const attr=g.attributes,P=attr.position as BufferAttribute
      const base=attr.restPosition.array,N=attr.normal.array,out=P.array
      const pressure=a.byId(ids[0])?.tissue==='artery'?pulse:0
      for(let j=0;j<sample.length;j++){
        const i=sample[j],k=j*8
        let x=relief*lift[j*3],y=relief*lift[j*3+1],z=relief*lift[j*3+2]
        for(let l=k;l<k+8;l++){
          const t=index[l],w=weight[l]
          x+=(moved[t]-rest[t])*w
          y+=(moved[t+1]-rest[t+1])*w
          z+=(moved[t+2]-rest[t+2])*w
        }
        out[i]=base[i]+x+pressure*N[i]
        out[i+1]=base[i+1]+y+pressure*N[i+1]
        out[i+2]=base[i+2]+z+pressure*N[i+2]
      }
      // The atlas's tube display consumes ranges from the source. Bound
      // pending ranges even if a hidden chunk isn't drawn for many beats.
      if(!pulse&&attr._radius&&!P.updateRanges.some(r=>r.start===offset&&r.count===count))P.addUpdateRange(offset,count)
      P.needsUpdate=true
    }
  }
}
