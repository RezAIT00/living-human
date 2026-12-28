import {Prepared} from './prepare'
import { BufferGeometry, Triangle, Vector3 } from 'three/webgpu'
import type { Services } from '../core/contracts'
import type { ModelState, Stage } from '../physio/fields'
import { clamp, smooth } from './rig'

interface Pulse {centre:number, radius:number, amount:number}
interface Segment {
  stage:Stage
  indices:number[]
  distance:Float32Array
  length:number
  active:boolean
}

// Longitudinal muscle bands on the colon are in a separate atlas chunk.
// Attach each material point to a triangle on the underlying wall. A wave
// propagated along the band's own normals would inflate both sides of it.
export class Taeniae extends Prepared {
  private links:{i:number,vertices:number[],weights:number[]}[]=[]
  constructor(readonly bands:BufferGeometry,readonly colon:BufferGeometry,a:Services['anatomy'],defer=false){
    super()
    this.initialize(this.build(bands,colon,a),defer)
  }
  private *build(bands:BufferGeometry,colon:BufferGeometry,a:Services['anatomy']){
    yield
    const ids=bands.attributes._structureid,P=bands.attributes.restPosition
    const Q=colon.attributes.restPosition,index=colon.index
    if(!Q||!P||!index)return
    // Limit this search to the 15 mm attachment radius. Building a full
    // mesh BVH took an uninterrupted ~14 ms here. A grid over triangle
    // bounds gives the same nearest-face query and can yield between bins.
    const grid=new Map<number,number[]>(),cell=.0075,radius=.015
    const key=(x:number,y:number,z:number)=>x+1024*(y+1024*z)
    const tri=new Triangle(),point=new Vector3(),hit=new Vector3(),coord=new Vector3()
    const setFace=(k:number)=>{
      tri.a.fromBufferAttribute(Q,index.getX(k))
      tri.b.fromBufferAttribute(Q,index.getX(k+1))
      tri.c.fromBufferAttribute(Q,index.getX(k+2))
    }
    const lo=new Vector3(),hi=new Vector3()
    for(let k=0;k<index.count;k+=3){
      if(!(k%3072))yield
      setFace(k)
      lo.copy(tri.a).min(tri.b).min(tri.c).divideScalar(cell).floor()
      hi.copy(tri.a).max(tri.b).max(tri.c).divideScalar(cell).floor()
      for(let z=lo.z;z<=hi.z;z++)for(let y=lo.y;y<=hi.y;y++)for(let x=lo.x;x<=hi.x;x++){
        const id=key(x,y,z)
        let bucket=grid.get(id)
        if(!bucket)grid.set(id,bucket=[])
        bucket.push(k)
      }
    }
    const offsets:number[][]=[]
    for(let x=-2;x<=2;x++)for(let y=-2;y<=2;y++)for(let z=-2;z<=2;z++)offsets.push([x,y,z,x*x+y*y+z*z])
    offsets.sort((a,b)=>a[3]-b[3])
    const seen=new Uint32Array(index.count/3)
    for(let i=0;i<P.count;i++){
      if(!(i%32))yield
      if(!a.byId(ids.getX(i))?.key.endsWith('_taenia'))continue
      point.fromBufferAttribute(P,i)
      lo.copy(point).divideScalar(cell).floor()
      let best=radius*radius,kBest=-1
      for(const o of offsets){
        const x=lo.x+o[0],y=lo.y+o[1],z=lo.z+o[2]
        const dx=Math.max(0,x*cell-point.x,point.x-(x+1)*cell)
        const dy=Math.max(0,y*cell-point.y,point.y-(y+1)*cell)
        const dz=Math.max(0,z*cell-point.z,point.z-(z+1)*cell)
        if(dx*dx+dy*dy+dz*dz>best)continue
        const bucket=grid.get(key(x,y,z))
        if(!bucket)continue
        for(const k of bucket){
          if(seen[k/3]===i+1)continue
          seen[k/3]=i+1
          setFace(k)
          tri.closestPointToPoint(point,hit)
          const d=point.distanceToSquared(hit)
          if(d<best){
            best=d;kBest=k
            tri.getBarycoord(hit,coord)
          }
        }
      }
      if(kBest<0)continue
      const vertices=[0,1,2].map(j=>index.getX(kBest+j))
      this.links.push({i,vertices,weights:coord.multiplyScalar(smooth(radius,.004,Math.sqrt(best))).toArray()})
    }
  }
  update(){
    this.finish()
    const src=this.colon.attributes,dst=this.bands.attributes
    const P=dst.position.array,R=dst.restPosition.array,C=src.position.array,Q=src.restPosition.array
    for(const {i,vertices,weights} of this.links){
      for(let j=0;j<3;j++){
        let x=R[3*i+j]
        for(let n=0;n<3;n++){
          const k=3*vertices[n]+j
          x+=weights[n]*(C[k]-Q[k])
        }
        P[3*i+j]=x
      }
    }
    dst.position.needsUpdate=true
  }
}

function stageFor(key:string):Stage|undefined{
  if(/^(oesophagus|stomach|duodenum|jejunum|ileum|rectum)$/.test(key))return key as Stage
  if(key==='oropharynx'||key==='laryngopharynx')return 'pharynx'
  return key.endsWith('_colon')||key==='caecum'?'colon':undefined
}

// Associate each vertex once with a longitudinal coordinate in metres.
// In folded intestine, two loops can be separated by just a few millimetres
// in space and several metres along the lumen.
function *project(g:BufferGeometry,indices:number[],points:Float32Array){
  const pos=g.attributes.restPosition
  const distances=new Float32Array(indices.length)
  const along=new Float32Array(points.length/3)
  let length=0
  for(let k=3;k<points.length;k+=3){
    length+=Math.hypot(points[k]-points[k-3],points[k+1]-points[k-2],points[k+2]-points[k-1])
    along[k/3]=length
  }
  // Bounding boxes along the centreline let us reject whole arcs of a
  // remote loop. Visit in original order, preserving the nearest-point tie
  // break at bends and duplicate centreline samples.
  const blocks=[]
  for(let first=3;first<points.length;first+=36){
    const last=Math.min(first+36,points.length)
    let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity
    for(let k=first-3;k<last;k+=3){
      x0=Math.min(x0,points[k]);x1=Math.max(x1,points[k])
      y0=Math.min(y0,points[k+1]);y1=Math.max(y1,points[k+1])
      z0=Math.min(z0,points[k+2]);z1=Math.max(z1,points[k+2])
    }
    blocks.push({first,last,x0,y0,z0,x1,y1,z1})
  }
  if(length>1e-6)for(let j=0;j<indices.length;j++){
    if(!(j%128))yield
    const i=indices[j],x=pos.getX(i),y=pos.getY(i),z=pos.getZ(i)
    let best=Infinity
    for(let b=0;b<blocks.length;b++){
      const r=blocks[b]
      const u=Math.max(0,r.x0-x,x-r.x1),v=Math.max(0,r.y0-y,y-r.y1),w=Math.max(0,r.z0-z,z-r.z1)
      if(u*u+v*v+w*w>best)continue
      for(let k=r.first;k<r.last;k+=3){
        const px=points[k-3],py=points[k-2],pz=points[k-1]
        const dx=points[k]-px,dy=points[k+1]-py,dz=points[k+2]-pz
        const len2=dx*dx+dy*dy+dz*dz
        if(len2<=1e-14)continue
        const t=clamp(((x-px)*dx+(y-py)*dy+(z-pz)*dz)/len2)
        const d=(x-px-dx*t)**2+(y-py-dy*t)**2+(z-pz-dz*t)**2
        if(d<best){
          best=d
          distances[j]=along[k/3-1]+Math.sqrt(len2)*t
        }
      }
    }
  }
  return {distance:distances,length}
}

export class Peristalsis extends Prepared{
  segments:Segment[]=[]
  constructor(readonly g:BufferGeometry,a:Services['anatomy'],defer=false){
    super()
    this.initialize(this.build(g,a),defer)
  }
  private *build(g:BufferGeometry,a:Services['anatomy']){
    const I=g.attributes._structureid
    const groups=new Map<number,number[]>()
    for(let i=0;i<I.count;i++){
      if(!(i%8192))yield
      const id=I.getX(i)
      let group=groups.get(id)
      if(!group){group=[];groups.set(id,group)}
      group.push(i)
    }
    for(const [id,indices] of groups){
      const stage=stageFor(a.byId(id)?.key??'')
      const line=stage&&a.centerline(stage)
      if(!stage||!line?.points.length)continue
      const coords=yield* project(g,indices,line.points)
      if(coords.length>1e-5)this.segments.push({stage,indices,...coords,active:false})
    }
  }
  update({boluses,waves,fillMl}:ModelState['gut']){
    this.finish()
    const p=this.g.attributes.restPosition,n=this.g.attributes.normal,P=this.g.attributes.position
    let changed=false
    for(const segment of this.segments){
      const {stage,indices,distance,length}=segment
      const throat=stage==='pharynx'||stage==='oesophagus'
      const broad=stage==='stomach'||stage==='colon'||stage==='rectum'
      const pulses:Pulse[]=[]
      if(throat)for(const b of boluses){
        if(b.stage!==stage)continue
        const fade=smooth(0,.07,b.s)*smooth(1,.91,b.s)
        const dilation=(stage==='pharynx'?.002:.0045)*fade*clamp(Math.cbrt(b.volumeMl/14),.2,1.14)
        pulses.push({centre:b.s*length,radius:stage==='pharynx'?.011:.018,amount:dilation})
      }
      for(const w of waves??[]){
        if(w.stage!==stage||w.strength<=0)continue
        const constriction=throat?.0019:broad?.0042:.0024
        pulses.push({centre:length*w.s,radius:Math.max(.004,w.widthM*.66),amount:-constriction*clamp(w.strength)})
      }
      const fill=throat||stage==='stomach'?0:clamp((fillMl?.[stage]??0)/(broad?160:100))*.0018
      const active=!!(pulses.length||fill)
      if(!segment.active&&!active)continue
      changed=true
      segment.active=active
      for(let j=0;j<indices.length;j++){
        const i=indices[j],s=distance[j]
        let d=fill
        for(let k=0;k<pulses.length;k++){
          const pulse=pulses[k],u=(s-pulse.centre)/pulse.radius
          if(Math.abs(u)<3.5)d+=pulse.amount*Math.exp(-.5*u*u)
        }
        d=clamp(d,-.005,.006)*smooth(0,.009,Math.min(s,length-s))
        P.setXYZ(i,p.getX(i)+d*n.getX(i),p.getY(i)+d*n.getY(i),p.getZ(i)+d*n.getZ(i))
      }
    }
    if(changed)P.needsUpdate=true
  }
}
