import { Pressure } from './pressure'
import { Vector3, type BufferGeometry } from 'three/webgpu'
import type { BodyState, Services, StructureRecord } from '../core/contracts'
import { bind, clamp, mix, Rig, sign, sides, smooth, v, X, Y, type LR } from './rig'
import { Locomotion } from './locomotion'
export const gravity=9.80665

// de Leva (1996), Table 4, adult male. Mass fraction, centre from proximal
// landmark and transverse radius of gyration (the last two relative to length).
const params={
  head:[.0694,.5976,.376],trunk:[.4346,.4486,.347],
  upperarm:[.0271,.5772,.269],forearm:[.0162,.4574,.265],hand:[.0061,.79,.513],
  thigh:[.1416,.4095,.329],shin:[.0433,.4459,.249],foot:[.0137,.4415,.245]
} as const
class Segment {
  center=v(); prev=v(); vel=v(); acc=v(); filtered=v()
  axis=v(); lastAxis=v(); omega=v(); angular=v()
  moment=0; weight=0
  frac:number; radius:number; ratio:number; name:string
  constructor(n:keyof typeof params,side?:LR){
    this.name=side?n+'_'+side:n
    ;[this.frac,this.ratio,this.radius]=params[n]
  }
  update(a:Vector3,b:Vector3,mass:number,dt:number,init:boolean,alpha:number){
    this.weight=mass*this.frac
    this.moment=this.weight*a.distanceToSquared(b)*this.radius**2
    this.center.lerpVectors(a,b,this.ratio)
    this.axis.subVectors(b,a).normalize()
    if(init){
      this.vel.setScalar(0);this.acc.setScalar(0);this.filtered.setScalar(0)
      this.omega.setScalar(0);this.angular.setScalar(0)
    }else{
      const vel=v().subVectors(this.center,this.prev).divideScalar(dt)
      const omega=v().crossVectors(this.lastAxis,this.axis).divideScalar(dt)
      this.acc.lerp(v().subVectors(vel,this.vel).divideScalar(dt),alpha)
      this.filtered.lerp(this.acc,alpha)
      this.angular.lerp(v().subVectors(omega,this.omega).divideScalar(dt),alpha)
      this.omega.copy(omega);this.vel.copy(vel)
    }
    this.prev.copy(this.center)
    this.lastAxis.copy(this.axis)
  }
  momentAt(pivot:Vector3,axis:Vector3){
    const ma=this.filtered.clone().clampLength(0,gravity*8)
    ma.y+=gravity
    return this.angular.dot(axis)*this.moment+v().subVectors(this.center,pivot).cross(ma).dot(axis)*this.weight
  }
}

// Reduced line-of-action model. Positive moment arm corresponds to flexion.
// Maximal torques and moment arms below are tunable approximations used to
// normalize recruitment, not measurements of the atlas subject.
type Lever = [RegExp, string, number, number, number]
const levers:Lever[]=[
  [/rectus_femoris|vastus/,'knee',-1,205,.041],
  [/biceps_femoris|semitendinosus|semimembranosus|popliteus/,'knee',1,105,.035],
  [/gluteus_maximus|adductor_magnus/,'hip',-1,205,.055],
  [/sartorius|iliacus|psoas|tensor_fasciae/,'hip',1,125,.044],
  [/gluteus_medius|gluteus_minimus|piriformis/,'balance',1,98,.043],
  [/soleus|gastrocnemius|plantaris|tibialis_posterior|fibularis/,'ankle',-1,150,.045],
  [/tibialis_anterior|extensor_.*(hallucis|digitorum_longus)/,'ankle',1,45,.033],
  [/biceps_brachii|brachialis|brachioradialis/,'elbow',1,64,.033],
  [/triceps_brachii|anconeus/,'elbow',-1,53,.026],
  [/deltoid|pectoralis_major|coracobrachialis/,'shoulder',1,80,.032],
  [/latissimus|teres_major|infraspinatus/,'shoulder',-1,85,.039],
  [/flexor_.*(carpi|digitorum|pollicis)/,'wrist',1,20,.016],
  [/extensor_.*(carpi|digitorum|pollicis)/,'wrist',-1,17,.015],
  [/temporalis|masseter|medial_pterygoid/,'jaw',-1,16,.024],
  [/digastric|lateral_pterygoid|mylohyoid/,'jaw',1,9,.021],
  [/diaphragm|external_intercostal|scalene/,'respiration',1,1,.018],
  [/rectus_abdominis|oblique|transversus_abdominis/,'trunk',1,150,.07],
  [/multifidus|longissimus|iliocostalis|spinalis/,'trunk',-1,180,.052]
]
type Motor={id:number;key:string;dir:number;max:number;lever:number;length:number}
function motor(a:StructureRecord):Motor[]{
  const l=levers.find(row=>row[0].test(a.key))
  if(!l)return []
  const [x,y,z,u,w,h]=a.bbox
  const [,j,dir,max,lever]=l
  const key=['respiration','trunk','jaw'].includes(j)?j:j+'_'+a.side
  return [{id:a.id,key,dir,max,lever,length:Math.max(.08,Math.hypot(x-u,y-w,z-h))}]
}

// Reference centres of pressure on the palm, expressed in each thigh's
// bind frame. A reaching hand leaves this contact independently.
const lapCenter={L:v(.098147,.628867,.090693),R:v(-.097475,.628777,.091392)}
export class Dynamics{
  readonly lapLoad={L:0,R:0}
  pressure=new Pressure()
  mass=70; init=true
  segs:Record<string,Segment>={}
  motors:Motor[]=[]
  anatomy?:Services['anatomy']
  com=v(); total=v()
  constructor(){
    for(const name of ['head','trunk'] as const)this.segs[name]=new Segment(name)
    for(const side of sides)for(const name of ['thigh','shin','foot','upperarm','forearm','hand'] as const){
      const seg=new Segment(name,side);this.segs[seg.name]=seg
    }
  }
  attach(a:Services['anatomy'],state:BodyState){
    this.anatomy=a
    this.mass=a.atlas.massKg||70
    const n=Math.max(...a.atlas.structures.map(s=>s.id),0)+1
    if(n>state.muscleActivation.length){
      state.muscleActivation=new Float32Array(n);state.muscleLength=new Float32Array(n).fill(1)
    }
    this.motors=a.atlas.structures.filter(s=>s.tissue==='muscle').flatMap(motor)
  }
  step(dt:number,r:Rig,walk:Locomotion,state:BodyState,breath:number,onFloor=false,skin?:BufferGeometry,seated=0){
    const mass=this.mass,S=this.segs,P=r.pos
    const alpha=1-Math.exp(-dt*mix(41,64,walk.stride.run))
    const set=(n:string,a:Vector3,b:Vector3)=>S[n].update(a,b,mass,dt,this.init,alpha)
    set('head',v(0,1.703,0).applyMatrix4(r.mat.head),P.C7)
    set('trunk',P.C7,P.pelvis)
    for(const s of sides){
      const j='_'+s
      set('thigh'+j,P['thigh'+j],P['shin'+j])
      set('shin'+j,P['shin'+j],P['foot'+j])
      set('foot'+j,v(.079*sign(s),.026,-.086).applyMatrix4(r.mat['foot'+j]),v(.094*sign(s),.018,.133).applyMatrix4(r.mat['toes'+j]))
      set('upperarm'+j,P['upperarm'+j],P['forearm'+j])
      set('forearm'+j,P['forearm'+j],P['hand'+j])
      set('hand'+j,P['hand'+j],P['middle1'+j])
    }
    this.init=false
    this.com.setScalar(0);this.total.set(0,mass*gravity,0)
    for(const seg of Object.values(S)){
      this.com.addScaledVector(seg.center,seg.frac)
      this.total.addScaledVector(seg.filtered,seg.weight)
    }
    this.com.toArray(state.com)
    // A seated support supplies the remaining reaction. No foot traction in flight.
    const support=state.mode==='lie'||state.mode==='ragdoll'?0:1
    const contactMap=onFloor?this.pressure:undefined
    contactMap?.solve(r,this.com,skin)
    const force=this.total
    force.y=clamp(force.y,0,mass*gravity*4)
    const axis=X.clone().applyQuaternion(walk.frame)
    const torque=state.jointTorques
    for(const s of sides){
      const j='_'+s, phase=walk.phaseFor(s)
      const share=contactMap?contactMap.load['foot'+j]:walk.pressure[s]*support
      const reaction=force.clone().multiplyScalar(share)
      reaction.toArray(s==='L'?state.grfL:state.grfR)
      const foot=P['foot'+j], knee=P['shin'+j], hip=P['thigh'+j]
      // Progression of pressure from heel through metatarsal heads to toes.
      const z=mix(-.004,mix(-.076,.115,clamp(phase/walk.stride.end)**.88),walk.gain)
      const contact=contactMap?.center['foot'+j]??v(bind['foot'+j].x,0,z).applyMatrix4(r.mat[(z>.078?'toes':'foot')+j])
      function supportMoment(pivot:Vector3,name:string){
        return contactMap&&contactMap.load[name]?v().subVectors(contactMap.center[name],pivot).cross(force).dot(axis)*contactMap.load[name]:0
      }
      function ext(pivot:Vector3){return v().subVectors(contact,pivot).cross(reaction).dot(axis)}
      const distal=[S['foot'+j],S['shin'+j],S['thigh'+j]]
      const moment=(at:Vector3,n:number)=>distal.slice(0,n).reduce((m,seg)=>m+seg.momentAt(at,axis),-ext(at))
      torque['ankle'+j]=-moment(foot,1)
      torque['knee'+j]=moment(knee,2)
      torque['hip'+j]=-moment(hip,3)+supportMoment(hip,'knee'+j)
      torque['balance'+j]=Math.abs(hip.x-this.com.x)*reaction.y
      const arm=[S['hand'+j],S['forearm'+j],S['upperarm'+j]]
      let palm:Vector3|undefined
      this.lapLoad[s]=0
      if(seated>.98&&!contactMap){
        palm=P['hand'+j].clone().lerp(P['middle1'+j],.42)
        const gap=lapCenter[s].clone().applyMatrix4(r.mat['thigh'+j]).distanceTo(palm)
        const contact=smooth(.003,.0005,gap)
        const elbow=P['forearm'+j]
        const lever=v().subVectors(palm,elbow).cross(Y).dot(axis)
        if(contact&&Math.abs(lever)>.035){
          // Solve for the vertical force balancing the distal arm moment
          // about the elbow. It also acts downward on the thigh. It is an
          // internal force and adds nothing to the ground reaction.
          const free=arm[0].momentAt(elbow,axis)+arm[1].momentAt(elbow,axis)
          this.lapLoad[s]=contact*clamp(free/lever,0,gravity*(arm[0].weight+arm[1].weight))
          torque['hip'+j]-=v().subVectors(palm,hip).cross(Y).dot(axis)*this.lapLoad[s]
        }
      }
      for(const [i,joint] of ['wrist','elbow','shoulder'].entries()){
        const pivot=P[arm[i].name]
        torque[joint+j]=supportMoment(pivot,'hand'+j)+(i===2?supportMoment(pivot,'elbow'+j):0)-arm.slice(0,i+1).reduce((m,seg)=>m+seg.momentAt(pivot,axis),0)
        if(palm)torque[joint+j]+=v().subVectors(palm,pivot).cross(Y).dot(axis)*this.lapLoad[s]
      }
    }
    torque.trunk=S.trunk.momentAt(P.pelvis,axis)+S.head.momentAt(P.pelvis,axis)
    torque.jaw=state.jawOpen*3-(state.mode==='eat'?6*(1-state.jawOpen):0)
    this.recruit(dt,state,breath)
  }
  recruit(dt:number,state:BodyState,breath:number){
    const A=state.muscleActivation,L=state.muscleLength
    for(const m of this.motors){
      const f=m.key==='respiration'?breath:state.jointTorques[m.key]??0
      const u=clamp(.022+m.dir*f/m.max)
      const angle=state.jointAngles[m.key]?.[0]??0
      const current=A[m.id]
      A[m.id]=mix(current,u,1-Math.exp(-dt/(u>current?.029:.065)))
      L[m.id]=clamp(1-m.dir*m.lever*angle*(Math.PI/180)/m.length-.035*A[m.id],.69,1.32)
    }
  }
}
