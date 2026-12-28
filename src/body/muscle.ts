import {Prepared} from './prepare'
import type {BodyState,Services} from '../core/contracts'
import {bind,clamp,ids,q,sides,smooth,v} from './rig'
import {Matrix4} from 'three/webgpu'
import type {BufferGeometry} from 'three/webgpu'

type Backend={
  memory:WebAssembly.Memory
  __heap_base:WebAssembly.Global
  prepare:(...args:number[])=>void
  stitch?:(...args:number[])=>void
  valid?:(...args:number[])=>number
  deform:(...args:number[])=>number
}
type Run={
  id:number;ptr:number;v:number;nv:number;t:number;nt:number
  pressure:boolean;pectoral:boolean;arm?:number;applied?:number;primed?:boolean;length:number;dirty:boolean;anchor:number[];joints:number[];previous:Float32Array
}
type Span={first:number;end:number;run:Run}
type Part={g:BufferGeometry;offset:number;count:number;ids:number[];spans:Span[]}

// Only motion relative to a muscle's first insertion can change its strain.
// A shared pelvis rotation, a step across the floor or a head turn must not
// trigger uploads across the whole limb. Compare to the last *solved* pose,
// so even slow movement eventually exceeds the tolerance.
function moved(f:Run,L:number,m:Float32Array){
  let changed=Math.abs(f.length-L)>.0025
  const first=f.joints[0]*16,last=f.previous
  let k=0
  for(let i=1;i<f.joints.length;i++){
    const j=f.joints[i]*16
    for(let col=0;col<16;col+=4){
      const d=j+col,translate=col===12
      let x=m[d],y=m[d+1],z=m[d+2]
      if(translate){
        x-=m[first+12];y-=m[first+13];z-=m[first+14]
        for(let q=0;q<3;q++){
          const a=f.anchor[q],s=j+4*q,t=first+4*q
          x+=(m[s]-m[t])*a;y+=(m[s+1]-m[t+1])*a;z+=(m[s+2]-m[t+2])*a
        }
      }
      for(let r=first;r<first+12;r+=4){
        const u=m[r]*x+m[r+1]*y+m[r+2]*z
        last[k+last.length/2]=u
        if(Math.abs(u-last[k++])>(translate?.00085:.009))changed=true
      }
    }
  }
  if(changed){
    f.length=L
    last.copyWithin(0,last.length/2)
  }
  return changed
}
type Anatomy=Services['anatomy']

// The sleeve of the deltoid follows the gradual twist also used by
// the skin. Compute the twist quaternion relative to the scapula.
const arms=sides.map(side=>{
  const name='upperarm_'+side,pivot=bind[name]
  const axis=bind['forearm_'+side].clone().sub(pivot)
  const len=axis.length()
  return {pivot,axis:axis.normalize(),len,arm:ids[name],scapula:ids['scapula_'+side]}
})
const armMatrix=new Matrix4(),scapulaRotation=q(),armRotation=q(),swing=v()
function configureArm(arm:number,palette:Float32Array,frame:Float32Array,pectoral:boolean){
  const a=arms[arm],u=a.axis
  scapulaRotation.setFromRotationMatrix(armMatrix.fromArray(palette,a.scapula*16)).invert()
  armRotation.setFromRotationMatrix(armMatrix.fromArray(palette,a.arm*16)).premultiply(scapulaRotation)
  const x=armRotation.x*u.x+armRotation.y*u.y+armRotation.z*u.z,y=armRotation.w
  const n=Math.hypot(x,y)||1
  a.pivot.toArray(frame);frame[3]=a.arm
  u.toArray(frame,4);frame[7]=a.len
  frame[8]=-x/n*(y<0?-1:1);frame[9]=Math.abs(y)/n
  swing.copy(u).applyQuaternion(armRotation)
  frame[10]=smooth(.33,.80,swing.z)
  // A zero height slot selects the deltoid projection in fibres.c.
  frame[11]=pectoral?1+smooth(-.60,.30,swing.y):0
  frame[12]=ids.T5
}

// Pack once in idle slices after all muscle and tendon chunks arrive.
// Groups include both the fleshy and tendinous regions of one structure, even
// across chunk boundaries. The canonical renderer indices remain untouched.
export class Muscles extends Prepared{
  lastBytes=0
  lastDirty=0
  lastWrites=0
  private runtime!:Backend
  private parts:Part[]=[]
  private runs:Run[]=[]
  private palette!:Float32Array
  private input!:Float32Array
  private output!:Float32Array
  private normals!:Float32Array
  private args!:number[]
  private sleeve!:Float32Array
  private probe!:number[]
  constructor(module:WebAssembly.Module,a:Anatomy,bones:number,defer=false){
    super()
    this.initialize(this.build(module,a,bones),defer)
  }
  private *build(module:WebAssembly.Module,a:Anatomy,bones:number){
    const api=this.runtime=new WebAssembly.Instance(module).exports as unknown as Backend
    const groups=new Map<number,Run>()
    let n=0,m=0
    for(const {chunk,geometry:g} of a.chunks){
      if(chunk.tissueClass!=='muscle'&&chunk.tissueClass!=='tendon')continue
      const ids=chunk.structures.filter(id=>a.byId(id)?.tissue==='muscle')
      if(!ids.length||!g.index||!g.attributes.skinIndex)continue
      for(const id of ids)if(!groups.has(id)){
        const {key,side}=a.byId(id)!
        const pectoral=key.endsWith('pectoralis_major_muscle')
        const pressure=pectoral||key.endsWith('part_of_deltoid_muscle')
        groups.set(id,{
          id,pressure,pectoral,arm:pressure?(side==='L'?0:1):undefined,
          ptr:0,v:0,nv:0,t:0,nt:0,length:-1,dirty:false,anchor:[0,0,0],joints:[],previous:new Float32Array()})
      }
      const count=g.attributes.position.count
      this.parts.push({g,offset:n,count,ids,spans:[]})
      n+=count;m+=g.index.count
    }
    let offset=Number(api.__heap_base.value)
    function alloc(bytes:number){
      const ptr=offset
      offset+=Math.ceil(bytes/16)*16
      return ptr
    }
    const rest=alloc(n*12),normal=alloc(n*12),joints=alloc(n*8),weights=alloc(n*16)
    const mats=alloc(4*bones),scratch=alloc(n*64),out=alloc(n*12),N=alloc(n*12)
    const verts=alloc(n*4),tris=alloc(m*4),unwarped=alloc(n*16),mobility=alloc(n*4),delta=alloc(n*16)
    const pairs=alloc(n*8),frame=alloc(64)
    for(const run of groups.values())run.ptr=alloc(48)
    api.memory.grow(Math.max(0,Math.ceil((offset-api.memory.buffer.byteLength)/65536)))
    const buf=api.memory.buffer
    const p=new Float32Array(buf,rest,n*3),normal0=new Float32Array(buf,normal,n*3)
    this.input=p
    this.sleeve=new Float32Array(buf,frame,16)
    const J=new Uint16Array(buf,joints,n*4),W=new Float32Array(buf,weights,n*4)
    const vi=new Uint32Array(buf,verts,n),ti=new Uint32Array(buf,tris,m)
    const clearance=new Float32Array(buf,mobility,n).fill(.018)
    this.palette=new Float32Array(buf,mats,bones)
    this.output=new Float32Array(buf,out,n*3)
    this.normals=new Float32Array(buf,N,n*3)
    this.args=[rest,normal,joints,weights,mats,scratch,out,N,unwarped,mobility,delta]
    this.probe=[joints,weights,mats,out,unwarped]
    for(const {g,offset,count} of this.parts){
      yield
      const attrs=g.attributes
      if(!attrs.restPosition)g.setAttribute('restPosition',attrs.position.clone())
      if(!attrs.restNormal)g.setAttribute('restNormal',attrs.normal.clone())
      yield
      p.set(attrs.restPosition.array,3*offset);normal0.set(attrs.restNormal.array,3*offset)
      J.set(attrs.skinIndex.array,4*offset);W.set(attrs.skinWeight.array,4*offset)
      if(attrs._clearance)clearance.set(attrs._clearance.array,offset)
      yield
      const id=attrs._structureid.array,t=g.index!.array
      for(let i=0;i<count;i++){
        if(!(i%16384))yield
        const f=groups.get(id[i]);if(f)f.nv++
      }
      for(let i=0;i<t.length;i+=3){
        if(!(i%49152))yield
        const f=groups.get(id[t[i]]);if(f)f.nt+=3
      }
    }
    yield
    this.output.set(p)
    yield
    this.normals.set(normal0)
    yield
    let nv=0,nt=0
    for(const f of groups.values()){
      f.v=nv;f.t=nt;nv+=f.nv;nt+=f.nt;f.nv=f.nt=0
    }
    for(const {g,offset,count,spans} of this.parts){
      const id=g.attributes._structureid.array,t=g.index!.array
      for(let i=0;i<count;i++){
        if(!(i%4096))yield
        const f=groups.get(id[i])
        if(!f)continue
        vi[f.v+f.nv++]=i+offset
        const prev=spans[spans.length-1]
        if(prev&&prev.run===f&&prev.end===i)prev.end++
        else spans.push({first:i,end:i+1,run:f})
        for(let k=4*(i+offset);k<4*(i+offset+1);k++){
          if(W[k]>.0001&&!f.joints.includes(J[k]))f.joints.push(J[k])
        }
      }
      for(let i=0;i<t.length;i+=3){
        if(!(i%12288))yield
        const f=groups.get(id[t[i]])
        if(!f)continue
        for(let k=0;k<3;k++)ti[f.t+f.nt++]=t[i+k]+offset
      }
    }
    for(const f of groups.values())if(f.nv&&f.nt){
      if(!(this.runs.length%8))yield
      f.v=verts+f.v*4;f.t=tris+f.t*4
      api.prepare(f.ptr,f.v,f.nv,f.t,f.nt,rest,scratch,mobility,+f.pressure)
      api.stitch?.(f.ptr,f.v,f.nv,rest,unwarped,pairs+2*(f.v-verts),mobility)
      f.anchor=Array.from(new Float32Array(buf,f.ptr,3))
      f.previous=new Float32Array(24*Math.max(0,f.joints.length-1))
      this.runs.push(f)
    }
  }
  private solve(f:Run,s:BodyState){
    const l=clamp(1+.43*((s.muscleLength[f.id]||1)-1)-.024*s.muscleActivation[f.id],.85,1.12)
    if(!moved(f,l,this.palette))return false
    // Test the old correction against the new palette before projecting
    // it again. Accumulate strain since the last actual solve.
    if(f.applied!==undefined&&Math.abs(l-f.applied)<.007&&
      this.runtime.valid?.(f.ptr,f.v,f.nv,f.t,f.nt,...this.probe))return false
    f.applied=l
    if(f.arm!==undefined)configureArm(f.arm,this.palette,this.sleeve,f.pectoral)
    this.runtime.deform(f.ptr,f.v,f.nv,f.t,f.nt,...this.args,l,f.pressure?2:0,f.arm!==undefined?this.sleeve.byteOffset:0)
    return true
  }
  // Warm only the private WASM outputs. Don't alter live surface attributes,
  // normal buffers or their GPU update ranges before the user exposes them.
  *prime(s:BodyState){
    for(const f of this.runs){
      if(f.applied!==undefined)continue
      this.palette.set(s.boneMatrices)
      f.primed=this.solve(f,s)
      yield
    }
  }
  update(a:Anatomy,s:BodyState){
    this.finish()
    this.lastBytes=this.lastDirty=this.lastWrites=0
    this.palette.set(s.boneMatrices)
    for(const f of this.runs){
      f.dirty=false
      if(a.state.get(f.id).opacity<=.001)continue
      f.dirty=this.solve(f,s)||!!f.primed
      f.primed=false
      if(f.dirty)this.lastDirty++
    }
    for(const part of this.parts)this.upload(part)
  }
  private upload({g,offset,spans}:Part,bands=false){
    const p=g.attributes.position,n=g.attributes.normal
    let start=-1,end=0
    const send=()=>{
      const first=3*start,length=3*(end-start),src=3*offset+first
      p.array.set(this.output.subarray(src,src+length),first)
      if('addUpdateRange' in p)p.addUpdateRange(first,length)
      p.needsUpdate=true
      if(!bands){
        n.array.set(this.normals.subarray(src,src+length),first)
        if('addUpdateRange' in n)n.addUpdateRange(first,length)
        n.needsUpdate=true
      }
      this.lastBytes+=length*(bands?4:8)
      this.lastWrites+=bands?1:2
    }
    for(const span of spans){
      if(!span.run.dirty)continue
      // Prefer sending a small gap to submitting two extra queue writes.
      if(start!==-1&&span.first-end>128){send();start=-1}
      if(start===-1)start=span.first
      end=span.end
    }
    if(start!==-1)send()
  }
  // The taeniae share the colon's moving surface. Project the attached
  // strips with the existing solver, retaining their measured rest volumes.
  conform(a:Anatomy,g:BufferGeometry){
    const part=this.parts.find(p=>p.g===g)
    if(!part)return
    const start=3*part.offset
    const p=g.attributes.position
    this.input.set(p.array,start)
    try{
      for(const f of this.runs){
        f.dirty=false
        if(!part.ids.includes(f.id)||!a.byId(f.id)?.key.endsWith('_taenia'))continue
        f.dirty=true
        this.runtime.deform(f.ptr,f.v,f.nv,f.t,f.nt,...this.args,1,1)
      }
      this.upload(part,true)
    }finally{
      this.input.set(g.attributes.restPosition.array,start)
    }
  }
}
