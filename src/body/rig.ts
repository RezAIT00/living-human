import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import data from './palette.json'
import type { BodyState } from '../core/contracts'

export type Triple = [number,number,number]
export const sides = ['L','R'] as const
export type LR = typeof sides[number]
export const sign = (s:LR) => s==='L' ? 1 : -1
export const rad = Math.PI/180, tau=2*Math.PI
export const clamp = (x:number,a=0,b=1) => Math.min(b, Math.max(a,x))
export const mix = (a:number,b:number,r:number) => a+(b-a)*r
export function smooth(a:number,b:number,x:number){ const t=clamp((x-a)/(b-a));return t*t*(3-2*t) }
export const v = (x=0,y=0,z=0)=>new Vector3(x,y,z)
export const X=v(1), Y=v(0,1), Z=v(0,0,1)
export const q = ()=>new Quaternion()
export const rot=(axis:Vector3,a:number)=>q().setFromAxisAngle(axis,a*rad)
export const yawPitchRoll=(yaw:number,pitch:number,roll:number)=>rot(Y,yaw).multiply(rot(Z,roll)).multiply(rot(X,pitch))
export const bones=data.bones
export const ids:Record<string,number>=Object.create(null)
export const bind:Record<string,Vector3>=Object.create(null)
export const axes=bones.map((b,i)=>{
  ids[b.name]=i
  bind[b.name]=v().fromArray(b.position)
  return b.axes.map(a=>v().fromArray(a).normalize())
})
const local=bones.map(b=>v().fromArray(b.local))
const parent=bones.map(b=>bones[b.parent]?.name)
const aliases:Record<string,string>={hip:'thigh',knee:'shin',ankle:'foot',shoulder:'upperarm',elbow:'forearm',wrist:'hand',neck:'C4',spine:'L3',pelvis:'pelvis'}
export function key(name:string){
  const [n,suffix]=name.split('_')
  return n in aliases && Object.hasOwn(aliases,n) ? aliases[n]+(suffix?'_'+suffix:'') : name
}
export const limbLength=(a:string,b:string)=>bind[a].distanceTo(bind[b])

// Pose in parent space. World transforms are solved in palette order. We publish
// a stable array of world * inverseBind, so the renderer needs no CPU skinning.
export class Rig {
  readonly pos:Record<string,Vector3>=Object.create(null)
  readonly world:Record<string,Quaternion>=Object.create(null)
  readonly mat:Record<string,Matrix4>=Object.create(null)
  readonly scale:Record<string,Vector3>=Object.create(null)
  readonly offset:Record<string,Vector3>=Object.create(null)
  readonly local:Record<string,Quaternion>=Object.create(null)
  readonly angles:BodyState['jointAngles']=Object.create(null)
  readonly matrices=new Float32Array(16*bones.length)
  readonly axes=axes
  constructor(){
    for(const {name} of bones){
      this.pos[name]=bind[name].clone()
      this.world[name]=q()
      this.mat[name]=new Matrix4()
      this.scale[name]=v(1,1,1)
      this.offset[name]=v()
      this.local[name]=q()
      this.angles[name]=[0,0,0]
    }
    for(const [joint,bone] of Object.entries(aliases)){
      for(const s of ['', '_L', '_R'])if(this.angles[bone+s])this.angles[joint+s]=this.angles[bone+s]
    }
    this.bake()
  }
  reset(){
    for(const {name} of bones){
      this.scale[name].setScalar(1)
      this.offset[name].setScalar(0)
      this.local[name].identity()
      this.angles[name].fill(0)
    }
  }
  read(name:string,a=0,b=0,c=0){
    const dst=this.angles[name]
    dst[0]=a;dst[1]=b;dst[2]=c
  }
  rotate(name:string,a=0,b=0,c=0){
    const i=ids[name], r=this.local[name].identity(), A=axes[i], lim=bones[i].limits
    const angles=this.angles[name]
    angles[0]=clamp(a,lim[0][0],lim[0][1])
    angles[1]=clamp(b,lim[1][0],lim[1][1])
    angles[2]=clamp(c,lim[2][0],lim[2][1])
    for(let j=0;j<3;j++)if(angles[j])r.multiply(rot(A[j],angles[j]))
  }
  // Position of an unrotated joint is independent of its local rotation.
  update(name:string){
    const i=ids[name], par=parent[i], p=this.pos[name].copy(local[i]).add(this.offset[name])
    const r=this.world[name].copy(this.local[name])
    if(par){
      p.applyQuaternion(this.world[par]).add(this.pos[par])
      r.premultiply(this.world[par])
    }
  }
  forward(){ for(const b of bones)this.update(b.name) }
  orient(name:string,world:Quaternion){
    const par=parent[ids[name]]
    if(par)this.local[name].copy(this.world[par]).invert().multiply(world)
    else this.local[name].copy(world)
    this.update(name)
  }
  move(name:string,world:Vector3){
    const i=ids[name], par=parent[i], delta=this.offset[name].copy(world)
    if(par)delta.sub(this.pos[par]).applyQuaternion(this.world[par].clone().invert())
    delta.sub(local[i])
    this.update(name)
  }
  // Align the line joining two measured joint centres without scaling the bone.
  aim(name:string,next:string,at:Vector3,twist=0,frame?:Quaternion){
    const dst=at.clone().sub(this.pos[name]).normalize()
    const src=bind[next].clone().sub(bind[name]).normalize()
    if(frame)src.applyQuaternion(frame)
    const r=q().setFromUnitVectors(src,dst)
    if(frame)r.multiply(frame)
    if(twist)r.premultiply(rot(dst,twist))
    this.orient(name,r)
  }
  bake(){
    const tmp=v()
    for(let i=0;i<bones.length;i++){
      const n=bones[i].name, m=this.mat[n]
      m.compose(this.pos[n],this.world[n],this.scale[n])
      m.setPosition(tmp.copy(bind[n]).multiply(this.scale[n]).applyQuaternion(this.world[n]).negate().add(this.pos[n]))
      m.toArray(this.matrices,i*16)
    }
  }
}
// Pole-targeted inverse kinematics, continuous down to a slightly flexed knee.
export function elbow(start:Vector3,target:Vector3,pole:Vector3,a:number,b:number) {
  const along=target.clone().sub(start)
  const d=clamp(along.length(),Math.abs(a-b)+1e-6,a+b-1e-7)
  along.normalize()
  const u=(a*a-b*b+d*d)/(2*d)
  const bend=pole.clone().addScaledVector(along,-pole.dot(along)).normalize()
  return start.clone().addScaledVector(along,u).addScaledVector(bend,Math.sqrt(Math.max(0,a*a-u*u)))
}
