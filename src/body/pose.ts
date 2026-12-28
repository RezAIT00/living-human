import {bones,clamp,ids,q,rad,Rig,rot,sign,smooth,v,Z,type LR,type Triple} from './rig'
import {kneeMotion,type Locomotion} from './locomotion'
import type {BodyState} from '../core/contracts'

// Section photographs are registered in rest coordinates. Settle the
// standing skeleton into the same frame, leaving the rib cage, diaphragm,
// heart and other visceral handles under physiological control.
const axial=bones.map(b=>b.name).filter(n=>/^(pelvis|head|[LTC]\d+|(thigh|shin|patella|foot|arch|toes|hallux)_[LR])$/.test(n))
const arms=bones.map(b=>b.name).filter(n=>/^(clavicle|scapula|upperarm|forearm|radius|hand|thumb\d|index\d|middle\d|ring\d|little\d)_[LR]$/.test(n))
const rest=q()
export class SectionPose{
  active=false;photo=false
  private trunk=0
  get visible(){return 1-smooth(0,1,this.trunk)}
  private extremities=0
  apply(r:Rig,w:Locomotion,dt:number,standing:boolean){
    const hold=this.active&&standing
    const settle=(current:number,on:boolean)=>clamp(current+(on?1:-1)*dt/.30)
    this.trunk=settle(this.trunk,hold)
    this.extremities=settle(this.extremities,hold&&this.photo)
    if(!this.trunk&&!this.extremities)return
    for(const group of [axial,arms]){
      const t=smooth(0,1,group===axial?this.trunk:this.extremities)
      if(!t)continue
      for(const n of group){
        r.local[n].slerp(rest,t)
        r.offset[n].multiplyScalar(1-t)
        const a=r.angles[n]
        r.read(n,a[0]*(1-t),a[1]*(1-t),a[2]*(1-t))
      }
    }
  }
}

// Pose control uses the clinical amplitude of the requested joint. Separate
// humerothoracic elevation into humeral, scapular and clavicular components.
export function articulate(r:Rig,state:BodyState,pose:Map<string,Triple>){
  for(const [name,angles] of pose){
    const side=name.endsWith('_L')?'L':'R'
    if(name.startsWith('upperarm_')){
      // The atlas' axillary fold and deep muscles separate beyond 165°.
      // Limit the command before distributing movement across the girdle.
      const flex=clamp(angles[0],-55,165),abduct=clamp(angles[1],-35,165),twist=angles[2]
      // Anatomical arm elevation is measured from vertical. The neutral
      // humerus in this atlas already sits about 9.7 degrees off vertical.
      const effective=abduct-9.7*smooth(28,148,abduct)
      const elevation=Math.max(flex,effective)
      const share=clamp((elevation-25)*.34,0,54)
      const front=Math.max(0,flex)/Math.max(1,Math.max(0,flex)+Math.max(0,effective))
      const lateral=share*(1-front)
      // The clavicle uses a mirrored long axis. Roll it the same way on
      // both sides. During adduction let the scapula take the forward
      // excursion so the posterior axillary fold stays against the ribs.
      const protraction=share*.18*front*(1-.9*smooth(0,-30,abduct))
      // The lateral end levels off in the final arc of forward elevation,
      // reducing stretch at the pectoral attachment below the clavicle.
      const lift=share*.27-2*front*smooth(122,165,flex)
      if(!pose.has('clavicle_'+side))r.rotate('clavicle_'+side,protraction,lift,share*.04*sign(side))
      if(!pose.has('scapula_'+side))r.rotate('scapula_'+side,share*.22*front,lateral*.66,-Math.min(14,share*.29*front))
      r.rotate(name,flex-share*front,effective-lateral,twist)
      r.read(name,flex,abduct,r.angles[name][2])
    }else if(name.startsWith('shin_')){
      const [flex,abduct,twist]=angles
      r.rotate(name,flex,abduct,twist-3*sign(side)*Math.sin(rad*flex))
      const bend=r.angles[name][0]
      r.offset[name].copy(Z).multiplyScalar(.004*Math.sin(rad*bend))
      kneeMotion(r,side,bend,0)
    }else if(name==='jaw'){
      r.rotate(name,...angles)
      const open=state.jawOpen=r.angles[name][0]/33
      r.offset.jaw.set(0,-.0038*open,.009*open*open)
    }else r.rotate(name,...angles)
  }
}

export class Reflex{
  time=1
  intensity=0
  side:LR='R'
  tap(r:Rig,where:Triple|undefined,intensity:number){
    if(!Number.isFinite(intensity))return
    this.time=0
    this.intensity=clamp(intensity)
    if(where){
      const p=v().fromArray(where)
      this.side=p.distanceToSquared(r.pos.shin_L)<p.distanceToSquared(r.pos.shin_R)?'L':'R'
    }else this.side='R'
  }
  step(r:Rig,dt:number){
    if(this.time>=.8)return
    this.time+=dt
    const t=this.time-.032
    if(t<0)return
    const side=this.side,name='shin_'+side
    const knee=r.angles[name][0]
    const strength=clamp(knee*.44,3.5,32)*this.intensity
    const d=strength*(smooth(0,.095,t)*smooth(.39,.12,t)-.21*smooth(.22,.36,t)*smooth(.66,.41,t))
    r.local[name].multiply(rot(r.axes[ids[name]][0],-d))
    r.angles[name][0]=knee-d
    kneeMotion(r,side,knee-d,0)
  }
}
