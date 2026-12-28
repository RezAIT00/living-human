import { Vector3, Quaternion } from 'three/webgpu'
import gait from './gait.json'
import markers from './sole.json'
import { Rig, bind, bones, clamp, elbow, limbLength, mix, q, rad, rot, ids, sides, sign, smooth, tau, v, X, Y, Z, yawPitchRoll, type LR } from './rig'
import type { BodyState, Ctx } from '../core/contracts'

type Cycle=typeof gait.walk[number]
type Channel='t'|'k'|'pitch'|'tilt'|'y'|'z'
const cos=Math.cos, sin=Math.sin
// Sole contact is below the bony rocker and the toe hinge is oblique.
// These offsets fit the moving support patch of the atlas sole in metres.
export const plantarDepth=.0085
const medialRoll=.0048
// Periodic Catmull-Rom. Pelvis height, fore-aft motion and tilt repeat twice.
function sample(y:number[],phase:number){
  const n=y.length, t=100*phase, i=Math.floor(t), u=t-i
  const a=y[(i+n-1)%n], b=y[i%n], c=y[(i+1)%n], d=y[(i+2)%n]
  return b+.5*u*((c-a)+u*(2*a-5*b+4*c-d+u*(3*(b-c)+d-a)))
}

// Extreme points of each load-bearing skin patch, selected offline from
// full-resolution, eight-weight tests. Project them on the walking plane.
// The ankle rocker alone leaves a visible gap at early heel strike.
const patches=sides.map(s=>markers[s].map(([x,y,z,...weights])=>weights.map(w=>{
  const name=bones[Math.floor(w)].name
  return {name,p:v(x,y,z).sub(bind[name]),weight:(w%1)/.999}
})))
const markerWorld=v()
function soleHeight(r:Rig,s:LR,up:Vector3){
  let low=Infinity
  for(const patch of patches[s==='L'?0:1]){
    let y=0
    for(const a of patch)y+=a.weight*markerWorld.copy(a.p).applyQuaternion(r.world[a.name]).add(r.pos[a.name]).dot(up)
    low=Math.min(low,y)
  }
  return low
}
function fitSole(r:Rig,s:LR,up:Vector3,angle:number,amount:number){
  const ankle='foot_'+s
  for(const k of ['toes_','hallux_'])r.update(k+s)
  const low=soleHeight(r,s,up)
  // Limit the change of rocker height as the heel rises. Let the thin
  // distal pad compress a little further at the very end of stance.
  const rocker=plantarDepth*(1-Math.cos(angle*rad))
  const lift=clamp(-.00012-low,-.00435,Math.max(0,.0048-rocker))
  const delta=up.multiplyScalar(lift*amount)
  r.move(ankle,delta.add(r.pos[ankle]))
}

export class Stride {
  lo:Cycle=gait.walk[2]
  hi:Cycle=this.lo
  f=0; run=0; stride=0; end=.62; start=0
  set(speed:number){
    const curves=[...gait.walk,...gait.run]
    let i=0
    while(i+2<curves.length&&curves[i+1].speed<=speed)i++
    this.lo=curves[i]; this.hi=curves[i+1]
    const f=this.f=clamp((speed-this.lo.speed)/(this.hi.speed-this.lo.speed))
    this.run=clamp((speed-1.8)/.4)
    this.stride=mix(this.lo.stride,this.hi.stride,f)
    this.end=mix(this.lo.end,this.hi.end,f)
    this.start=mix(this.lo.start,this.hi.start,f)
  }
  get(c:Channel,p:number){return mix(sample(this.lo[c],p),sample(this.hi[c],p),this.f)}
}

// World-space location of the unloaded ankle at heel strike, with the
// accumulating treadmill displacement added back. Keeping this reference
// through changes in cadence and heading avoids re-sampling a new foothold
// on every frame. Transfer the residual offset to the next swing.
class Plant {
  position=v()
  frame=q()
  shift=v()
  previous=v()
  sampledAt=0
  active=false
  set(ankle:Vector3,w:Locomotion,p:number,pitch:number,pivot:Vector3,goal:Vector3,orientation:Quaternion){
    const gain=w.gain,st=w.stride
    const turnout=w.travel?Math.sign(ankle.x)*5.3*(1-gain):0
    if(!gain){this.active=false;this.shift.setScalar(0);return}
    if(p<st.end){
      const rock=ankle.clone().sub(pivot).applyAxisAngle(X,pitch*rad).add(pivot).sub(ankle)
      if(!this.active){
        this.position.copy(goal).sub(rock).applyQuaternion(w.frame).add(w.belt)
        this.frame.copy(w.frame)
        if(turnout)this.frame.multiply(rot(Y,turnout))
        this.active=true
      }
      const locked=this.position.clone().sub(w.belt).add(rock.applyQuaternion(this.frame))
      this.shift.copy(locked).applyQuaternion(w.frame.clone().invert()).sub(goal)
      // A hindfoot can pivot during a fast turn. Release a contact that
      // would otherwise pull the ankle across the contralateral leg.
      this.shift.x=clamp(this.shift.x,-.085,.085)
      this.shift.y=0
      const limit=w.travel?.28:.108
      this.shift.z=clamp(this.shift.z,-limit,limit)
    }else if(this.active)this.active=false
    const transfer=smooth(st.end+.21,st.end,p)*(w.target||w.travel?1:smooth(.16,.85,w.activity))
    goal.addScaledVector(this.shift,transfer)
    if(transfer&&(turnout||this.frame.angleTo(w.frame)>1e-6)){
      const relative=w.frame.clone().invert().multiply(this.frame)
      if(turnout)relative.multiply(rot(Y,-turnout))
      orientation.premultiply(q().slerp(relative,transfer))
    }
  }
}

export function legIK(r:Rig,side:LR,goal:Vector3,forward:Vector3,flat:Quaternion,weight:number,twist=0,frame?:Quaternion){
  const a='thigh_'+side,b='shin_'+side,c='foot_'+side
  r.update(a)
  const start=r.pos[a], l1=limbLength(a,b), l2=limbLength(b,c)
  const k=elbow(start,goal,forward,l1,l2)
  const flex=Math.acos(clamp((start.distanceToSquared(goal)-l1*l1-l2*l2)/(2*l1*l2),-1,1))/rad
  const basis=r.world.pelvis.clone().invert(),axis=goal.clone().sub(k)
  const th=k.clone().sub(start).applyQuaternion(basis)
  const sh=axis.clone().applyQuaternion(flat.clone().invert())
  r.read(a,Math.atan2(th.z,-th.y)/rad,sign(side)*Math.asin(clamp(th.x/l1,-1,1))/rad,twist)
  r.read(b,flex)
  r.read(c,-Math.atan2(sh.z,-sh.y)/rad)
  r.aim(a,b,k,twist,frame)
  // The condylar line must be transverse to the flexion plane. A pair of
  // independent shortest-arc swings counter-rotates the tibia in a rolled
  // pelvis. Carry the femoral basis through the knee instead.
  const u=k.clone().sub(start).normalize(),d=goal.clone().sub(k).normalize()
  const current=r.axes[ids[b]][0].clone().applyQuaternion(r.world[a]).projectOnPlane(u).normalize()
  const hinge=u.clone().cross(d).normalize()
  const spin=Math.atan2(current.clone().cross(hinge).dot(u),current.dot(hinge))
  const amount=smooth(25,85,flex)
  r.orient(a,r.world[a].clone().premultiply(q().setFromAxisAngle(u,spin*amount)))
  r.update(b)
  const base=bind[c].clone().sub(bind[b]).normalize().applyQuaternion(r.world[a])
  r.orient(b,q().setFromUnitVectors(base,d).multiply(r.world[a]))
  r.orient(c,flat)
  kneeMotion(r,side,flex,weight)
}

export function kneeMotion(r:Rig,side:LR,flex:number,load:number){
  // The patella rolls over the trochlea through part of the tibial rotation.
  const name='patella_'+side, pat=bind[name].clone().sub(bind['shin_'+side])
  const a=clamp(flex*.72,0,95), s=sign(side)
  const track=pat.clone().applyAxisAngle(X,a*rad)
  // The condylar radius decreases posteriorly. Follow the measured change in
  // distance to the femoral surface rather than leaving a gap in deep flexion.
  track.addScaledVector(v(0,-sin(a*rad),cos(a*rad)),-.0125*sin(a*rad))
  track.sub(pat)
  track.x+=s*.002*sin(a*rad*2)
  r.offset[name].copy(track)
  r.rotate(name,a,0,-3*sin(a*rad))
  r.offset['arch_'+side].y-=load*.0017
  r.rotate('arch_'+side,load*.9)
  r.rotate('hallux_'+side,load*1.2)
}

// A stop has two separate landings. Retain the loaded sole in the room
// while the swing foot comes down at the destination. Transfer weight to
// that foot before bringing the trailing foot alongside it.
class Arrival{
  time=0
  readonly lead:LR
  readonly land:number
  readonly release:number
  readonly end:number
  readonly first:number
  readonly touch:number
  readonly feet:{start:Vector3,end:Vector3,orientation:Quaternion,toe:number,lift:number,low:number,speed:Vector3}[]
  constructor(r:Rig,w:Locomotion,goal:Vector3){
    const forward=Z.clone().applyQuaternion(w.frame)
    this.feet=sides.map(s=>{
      const key='foot_'+s,start=r.pos[key].clone()
      const end=bind[key].clone().applyQuaternion(w.frame).add(goal)
      const orientation=r.world[key].clone()
      const toe=r.world['toes_'+s].angleTo(r.world['arch_'+s])/rad
      const span=start.distanceTo(end)
      const plant=w.plants[s],dt=w.time-plant.sampledAt
      const speed=start.clone().sub(plant.previous).multiplyScalar(dt>0&&dt<.025?1/dt:0).clampLength(0,5.3)
      return {start,end,orientation,toe,low:soleHeight(r,s,Y),speed,lift:clamp(.016+.075*span,.018,.061)}
    })
    const [left,right]=this.feet
    // During double support the leading heel can already carry the next
    // step, even though the load fraction was still low on the last tick.
    const standing=Math.max(left.low,right.low)<.0025
    // If the previous heel is already well behind the hip, let the
    // incoming heel finish its descent before lifting the trailing foot.
    const zL=left.start.clone().sub(w.origin).dot(forward),zR=right.start.clone().sub(w.origin).dot(forward)
    const L=standing?left.start.distanceTo(left.end)<right.start.distanceTo(right.end):
      zR<-.255&&zL>-.045&&left.low<.133?true:zL<-.255&&zR>-.045&&right.low<.133?false:left.low<right.low
    this.lead=L?'R':'L'
    this.first=w.pressure.L
    const brace=L?left:right
    const ahead=brace.start.clone().sub(w.origin).dot(forward)
    const reach=.293+clamp((brace.start.y-.075)*1.5,0,.095)
    this.touch=clamp((brace.low-.001)/1.05,0,.072)
    const mobile=L?right:left
    const duration=mobile.start.distanceTo(mobile.end)/3.2*(1-w.stride.run)
    this.land=this.touch+clamp((reach+ahead)/Math.max(.3,w.velocity*w.gain),clamp(duration,.125,.23),.34)
    this.release=this.land+.033
    this.time=clamp(w.time-w.plants[this.lead].sampledAt,0,.01)
    this.end=this.release+clamp(.2+.29*brace.start.distanceTo(brace.end),.22,.37)
  }
  get done(){return this.time>=this.end+.075}
  solve(r:Rig,w:Locomotion){
    const t=this.time,loads=w.pressure
    const first=this.lead==='L'?1:0
    const onBrace=mix(this.first,1-first,smooth(Math.max(0,this.touch-.017),this.touch+.021,t))
    const onLead=mix(onBrace,first,smooth(this.land-.02,this.release+.02,t))
    loads.L=mix(onLead,.5,smooth(this.end-.02,this.end+.075,t))
    loads.R=1-loads.L
    const lateral=.028*(loads.L-loads.R)*smooth(0,.1,t)*smooth(this.end+.07,this.end,t)
    r.offset.pelvis.addScaledVector(X.clone().applyQuaternion(w.frame),lateral)
    r.update('pelvis')
    let drop=0
    const steps=sides.map((s,j)=>{
      const {start,end,orientation,toe,lift,low:contact,speed}=this.feet[j]
      const u=s===this.lead?clamp((t-this.touch)/(this.land-this.touch)):clamp((t-this.release)/(this.end-this.release))
      // Continue the airborne foot with a Hermite tangent from the two
      // preceding frames. An already loaded pad must rise before sliding.
      const flight=s===this.lead&&!this.touch?(1-w.stride.run)*smooth(.004,.032,contact):0
      const sweep=mix(smooth(.13,.87,u),smooth(0,1,u),flight)
      const target=start.clone().lerp(end,sweep).sub(w.origin)
      target.addScaledVector(speed,flight*this.land*u*(1-u)**2)
      if(s!==this.lead&&this.touch)target.y-=Math.max(0,contact-.0001)*smooth(0,this.touch,t)*(1-sweep)
      target.y+=lift*(1-flight)*sin(Math.PI*u)**2
      const sole=orientation.clone().slerp(w.frame.clone().multiply(rot(Y,sign(s)*5.3)),sweep)
      const hip='thigh_'+s,knee='shin_'+s
      r.update(hip)
      const delta=r.pos[hip].clone().sub(target)
      const length=limbLength(hip,knee)+limbLength(knee,'foot_'+s)-.0004
      const height=Math.sqrt(Math.max(.1,length*length-delta.x**2-delta.z**2))
      drop=Math.max(drop,delta.y-height)
      return {target,sole,toe:toe*(1-sweep)}
    })
    r.offset.pelvis.y-=Math.min(.108,drop)
    r.update('pelvis')
    for(const [i,s] of sides.entries()){
      const {target,sole,toe}=steps[i]
      legIK(r,s,target,Z.clone().applyQuaternion(w.frame),sole,loads[s],0,w.frame)
      r.rotate('toes_'+s,toe)
      for(const k of ['arch_','toes_','hallux_'])r.update(k+s)
      const low=soleHeight(r,s,Y)
      loads[s]*=smooth(.004,.001,low)
      if(low<-.0003)r.move('foot_'+s,r.pos['foot_'+s].clone().addScaledVector(Y,-low-.0001))
    }
    // A flight phase can end during the braking step of a run. Only
    // distribute the reaction over feet whose pads have reached ground.
    const sum=loads.L+loads.R
    if(sum>0){loads.L/=sum;loads.R/=sum}
  }
}

export class Locomotion {
  phase=.72; activity=0; velocity=0; target=0; time=0
  heading=0; desiredHeading=0; slope=0; desiredSlope=0
  tilt=0; lean=0; yaw=0; roll=0; turnRate=0
  stride=new Stride()
  frame=q()
  distance=0
  belt=v()
  plants={L:new Plant(),R:new Plant()}
  pressure:Record<LR,number>={L:.5,R:.5}
  phaseFor(side:LR){return (this.phase+(side==='L'?.5:0))%1}
  // The treadmill reference keeps accumulating regardless of presentation.
  // Travel applies the same displacement once, to the root of the skeleton.
  readonly origin=v()
  destination:Vector3|null=null
  travel=false
  private requested=0
  brakingLean=0
  private braking=false
  private slowingToStand=false
  private arrival?:Arrival
  private pivot?:{start:number,end:number,progress:number,pairs:number}
  private waiting=false
  private halt:Vector3|null=null
  command(mode:BodyState['mode'],speed?:number,angle?:number,heading?:number,destination?:number[],treadmill=true){
    if(!Number.isFinite(speed))speed=undefined
    if(!Number.isFinite(angle))angle=undefined
    if(!Number.isFinite(heading))heading=undefined
    const lastGoal=this.halt??this.destination
    const settled=this.travel&&this.arrival&&lastGoal
    this.requested=this.target=mode==='walk'?clamp(speed??1.35,.18,1.8):mode==='run'?clamp(speed??3.5,2.2,4.5):0
    this.destination=this.target&&destination?.length===3&&destination.every(Number.isFinite)?v(destination[0],0,destination[2]):null
    this.slowingToStand=false
    this.braking=this.waiting=false;this.pivot=undefined
    this.halt=null
    if(settled&&(mode==='stand'||this.destination||this.target&&!treadmill)){
      // Finish planting both feet before changing heading. Keep the new
      // destination public while the old foot targets remain in the room.
      this.halt=settled
      this.waiting=true;this.target=0
      return
    }
    this.arrival=undefined
    // Stand can interrupt a run at any phase, even without a destination.
    // Keep taking shorter strides until a walking-speed double support
    // can absorb the last step. An interrupted start needs no run-out.
    if(mode==='stand'&&this.activity>.86&&this.velocity>1.86){
      this.slowingToStand=true
      this.target=1.5
      this.desiredHeading=this.heading
      return
    }
    if(this.travel&&this.activity&&mode==='stand')this.stopBeforeTurn()
    if(this.target)this.travel=!!this.destination||!treadmill
    this.desiredSlope=this.travel?0:clamp(angle??0,-15,15)
    this.desiredHeading=heading??this.heading
    if(this.travel&&this.target)this.plan()
    if(this.target>0&&!this.activity){this.phase=.778;this.velocity=this.target}
  }
  private stopBeforeTurn(){
    const a=this.activity
    const distance=.56*(a**3-.5*a**4)*this.velocity
    this.halt=Z.clone().applyQuaternion(this.frame).multiplyScalar(distance).add(this.origin)
    this.halt.y=0
    this.target=0
    this.desiredHeading=this.heading
    this.waiting=true
  }
  private plan(){
    const dest=this.destination
    if(dest)this.desiredHeading=Math.atan2(dest.x-this.origin.x,dest.z-this.origin.z)/rad
    const delta=((this.desiredHeading-this.heading+540)%360+360)%360-180
    if(Math.abs(delta)>12&&this.activity){
      this.stopBeforeTurn()
      return
    }
    this.waiting=false;this.target=this.requested
    if(!this.activity&&Math.abs(delta)>3){
      this.pivot={start:this.heading,end:this.heading+delta,progress:0,pairs:Math.ceil(Math.abs(delta)/41)}
      this.target=0
    }
  }
  private steer(dt:number,state:BodyState){
    if(!this.activity&&this.waiting&&(!this.arrival||this.arrival.done)){
      this.halt=null;this.arrival=undefined
      this.phase=.778
      for(const plant of Object.values(this.plants)){plant.active=false;plant.shift.setScalar(0)}
      this.plan()
      if(this.target)this.velocity=this.target
    }
    if(this.pivot){
      const p=this.pivot,last=this.heading
      p.progress=clamp(p.progress+dt/(.445*p.pairs))
      this.heading=mix(p.start,p.end,p.progress)
      this.turnRate=(this.heading-last)/dt
      this.desiredHeading=this.heading
      if(p.progress===1){
        this.pivot=undefined
        this.phase=.778
        for(const s of sides){
          const plant=this.plants[s]
          plant.active=false;plant.shift.setScalar(0)
          plant.frame.copy(rot(Y,this.heading+sign(s)*5.3))
        }
        this.target=this.velocity=this.requested
      }
      return
    }
    if(this.destination&&!this.waiting){
      const d=this.destination.clone().sub(this.origin),remain=d.length()
      // Shed running speed before the two final foot placements. Solve
      // v² = u² + 2 a d back from a 1.5 m/s walking approach, leaving
      // the integral of the last .56 s of double support for Arrival.
      if(!this.braking&&this.requested>2){
        const walk=1.5
        this.target=Math.min(this.requested,Math.sqrt(walk**2+2*3.25*Math.max(0,remain-.28*walk)))
      }
      const stop=.56*(this.activity**3-.5*this.activity**4)*this.velocity
      if(!this.braking&&remain<=Math.max(.0015,stop+.5*this.velocity*this.gain*dt)){
        this.target=0
        this.braking=true
      }
      if(remain>.0015&&!this.braking)this.desiredHeading=Math.atan2(d.x,d.z)/rad
      if(!this.activity&&this.braking&&(!this.arrival||this.arrival.done))this.arrived(state)
    }
  }
  private arrived(state:BodyState){
    this.arrival=undefined
    if(this.destination)this.origin.copy(this.destination)
    this.destination=null;this.requested=0;this.braking=false
    state.mode='stand';state.speed=0
    this.travel=false
  }
  private turnStep(r:Rig){
    const p=this.pivot!
    const u=p.progress*p.pairs,i=Math.min(Math.floor(u),p.pairs-1),f=u-i
    const dir=Math.sign(p.end-p.start),swing=dir*Math.sin(2*Math.PI*f)
    r.offset.pelvis.addScaledVector(X.clone().applyQuaternion(this.frame),-.029*swing)
    r.offset.pelvis.y-=.014*Math.abs(swing)
    r.update('pelvis')
    for(const s of sides){
      const phase=clamp(2*f-(sign(s)===dir?0:1)),rise=Math.sin(phase*Math.PI)**2
      const frame=rot(Y,mix(p.start,p.end,(i+smooth(0,1,phase))/p.pairs))
      const goal=bind['foot_'+s].clone().applyQuaternion(frame)
      goal.y+=.047*rise
      goal.addScaledVector(X.clone().applyQuaternion(frame),sign(s)*.021*rise)
      const bracing=sign(s)===dir?1:-1
      this.pressure[s]=.5-.5*bracing*Math.sin(Math.PI*2*f)
      legIK(r,s,goal,Z.clone().applyQuaternion(frame),frame.clone().multiply(rot(Y,sign(s)*5.3)),this.pressure[s],0,frame)
    }
  }
  tick(dt:number,ctx:Ctx,state:BodyState,blocked=false){
    const previous=this.activity
    if(this.arrival)this.arrival.time+=dt
    if(this.slowingToStand&&(blocked||this.velocity<=1.5)){
      this.slowingToStand=false
      this.target=0
      if(this.travel&&!blocked)this.stopBeforeTurn()
    }
    if(this.travel&&!blocked)this.steer(dt,state)
    this.time+=dt
    const dir=this.target&&!blocked?1:-1
    this.activity=clamp(this.activity+dir*dt/(this.target?.74:.56))
    const gain=this.gain
    if(this.target)this.velocity+=clamp(this.target-this.velocity,-3.6*dt,3.6*dt)
    const slowing=this.slowingToStand||this.requested>2&&this.destination&&!this.waiting&&this.target<this.requested
    this.brakingLean+=clamp((slowing?1:0)-this.brakingLean,-dt/.26,dt/.18)
    this.stride.set(this.velocity)
    const rate=this.velocity/this.stride.stride
    const before=this.phase
    // Advance the stride in proportion to distance. The first swing then
    // reaches heel strike with enough forward reach to sustain stance.
    if(gain)this.phase=(before+dt*rate*gain)%1
    const goal=((this.desiredHeading-this.heading+540)%360+360)%360-180
    if(!this.pivot){
      this.turnRate=clamp(goal*(this.travel?12:4),-105,105)
      this.heading+=this.turnRate*dt
    }
    this.slope+=clamp(this.desiredSlope-this.slope,-18*dt,18*dt)
    this.frame.copy(rot(Y,this.heading)).multiply(rot(X,-this.slope))
    state.gaitPhase=this.phase
    state.speed=this.velocity*gain
    const advance=Z.clone().applyQuaternion(this.frame).multiplyScalar(state.speed*dt)
    if(this.travel){
      advance.y=0
      const goal=this.halt??this.destination
      if(goal){
        const path=goal.clone().sub(this.origin)
        if(this.braking||this.halt){
          // Integrate the cubic stop envelope exactly, including the last
          // fractional stride on short approaches. No terminal snap.
          const area=(a:number)=>a**3*(1-.5*a)
          advance.copy(path).multiplyScalar(1-area(this.activity)/Math.max(1e-14,area(previous)))
        }else if(!this.waiting)advance.copy(path).clampLength(0,state.speed*dt)
      }
      state.speed=advance.length()/dt
      this.origin.add(advance)
      if(!this.activity&&!this.pivot&&!this.waiting&&!this.target){
        if(this.braking){if(!this.arrival||this.arrival.done)this.arrived(state)}
        else this.travel=false
      }
    }
    this.distance+=state.speed*dt
    this.belt.add(advance)
    if(gain>.3){
      if(this.phase<before)ctx.emit('heelstrike',{side:'R',force:state.grfR[1]})
      if(this.phase>=.5 && before<.5)ctx.emit('heelstrike',{side:'L',force:state.grfL[1]})
    }
    const {end}=this.stride
    // Distribute load by continuity through double support. Flight has no support.
    for(const side of sides){
      const p=this.phaseFor(side)
      const support=end>.5?smooth(0,end-.5,p)*smooth(end,.5,p):+(p<end)
      this.pressure[side]=mix(.5+sign(side)*(.039+.12*sin(this.time*.81)),support,end>.5?smooth(0,.11,gain):gain)
    }
  }
  get gain(){return smooth(0,1,this.activity)}
  heel(p:number){return p<mix(.23,.10,this.stride.run)}
  private drop=0
  private requestedDrop=0
  body(r:Rig){
    const st=this.stride, p=this.phase, t=this.time, g=this.gain, run=st.run, arg=tau*p
    const sway=sin(.81*t+.24*sin(.4*t))
    const idleX=.0041+.012*sway+.0022*sin(1.83*t)
    const idleY=bind.pelvis.y-.0013-.00035*sin(.91*t+.5)
    const idleZ=bind.pelvis.z+.003*sin(.75*t)
    const loc=v(mix(idleX,-mix(.025,.016,run)*sin(arg-.24),g), mix(idleY,st.get('y',p),g), mix(idleZ,st.get('z',p),g))
    const tilt=this.tilt=st.get('tilt',p)
    this.yaw=mix(sway*.95,mix(4.5,6,run)*cos(arg+.15),g)
    this.roll=mix(-.72*sway,-mix(2.6,4,run)*sin(arg-.13),g)
    this.lean=g*(tilt-7)+.6*this.slope
    r.offset.pelvis.copy(loc).applyQuaternion(this.frame).sub(bind.pelvis)
    r.local.pelvis.copy(this.frame).multiply(yawPitchRoll(this.yaw,this.lean,this.roll))
    r.read('pelvis',this.lean,this.roll,this.yaw)
    r.update('pelvis')
    if(this.pivot){this.drop=0;this.turnStep(r);return}
    const stop=this.halt??(this.braking?this.destination:null)
    if(stop&&stop.distanceTo(this.origin)<.42&&(g||this.arrival)){
      this.drop=0
      this.arrival??=new Arrival(r,this,stop)
      this.arrival.solve(r,this)
      return
    }
    if(this.travel)for(const s of sides){
      this.plants[s].previous.copy(r.pos['foot_'+s])
      this.plants[s].sampledAt=this.time
    }
    if(g){
      // On the first and last stance the belt can leave the planted
      // foot farther behind than in a steady stride. Solve the maximum
      // reachable hip height before flexing either leg.
      this.requestedDrop=0
      if(g<1||this.plants.L.shift.lengthSq()>1e-6||this.plants.R.shift.lengthSq()>1e-6){
        for(const side of sides)this.leg(r,side,true)
      }
      this.drop=clamp(Math.max(this.requestedDrop,this.drop-.003),0,.074)
      if(this.drop){
        r.offset.pelvis.addScaledVector(Y.clone().applyQuaternion(this.frame),-this.drop)
        r.update('pelvis')
      }
    }else this.drop=0
    for(const side of sides)this.leg(r,side)
  }
  private leg(r:Rig,side:LR,measure=false){
    const p=this.phaseFor(side), g=this.gain, st=this.stride
    const T='thigh_'+side,K='shin_'+side,A='foot_'+side,s=sign(side)
    const ankle=bind[A]
    const pitch=st.get('pitch',p)
    const load=this.pressure[side]
    if(!g){
      this.plants[side].active=false
      this.plants[side].shift.setScalar(0)
      this.plants[side].frame.copy(this.frame)
      const turnout=this.frame.clone().multiply(rot(Y,s*5.3))
      legIK(r,side,ankle.clone().applyQuaternion(this.frame),Z.clone().applyQuaternion(this.frame),turnout,load,0,this.frame)
      return
    }
    const a=limbLength(T,K),b=limbLength(K,A)
    const t=st.get('t',p), k=st.get('k',p), h=t-k
    r.update(T)
    const hip=r.pos[T].clone().applyQuaternion(this.frame.clone().invert())
    const track=s*mix(.057,.046,st.run)
    const dx=(track-hip.x)/(a+b)
    const proj=Math.sqrt(1-dx*dx)
    const delta=(n:number,deg:number)=>v(n*dx,-n*proj*cos(deg*rad),n*proj*sin(deg*rad))
    const kn=hip.clone().add(delta(a,t))
    if(!measure)kn.y+=this.drop
    const target=kn.clone().add(delta(b,h))
    // Heel to MTP roll. During contact the chosen point moves exactly one
    // treadmill stride per cycle, independent of the clip interpolation.
    const pivot=this.heel(p)?v(ankle.x,.015,-.082):bind['toes_'+side]
    const lock=ankle.clone().sub(pivot).applyAxisAngle(X,pitch*rad).add(pivot)
    lock.x=track;lock.z+=st.start-st.stride*p
    const foot=rot(Y,s*5.3*(1-g)).multiply(rot(X,pitch*g))
    const stance=smooth(st.end+.028,st.end,p)
    if(p<st.end+.028)target.lerp(lock,stance)
    if(p>st.end)target.x+=s*.018*sin(Math.PI*(p-st.end)/(1-st.end))**2
    // Release the plantar pad in swing and prepare heel contact before landing.
    const roll=sin(pitch*g*rad)*(smooth(st.end+.13,st.end,p)+smooth(.86,.985,p))
    const pad=v(-s*medialRoll*Math.max(0,roll),0,plantarDepth*roll)

    if(g<1||this.drop||this.plants[side].shift.lengthSq()>1e-6&&p<st.end+.21){
      // Interpolate the contact itself to prevent skating when the limb straightens.
      const flat=ankle.clone().lerp(target,g)
      const under=ankle.clone().sub(pivot).applyQuaternion(foot).add(pivot)
      if(p<st.end){
        flat.copy(under)
        flat.x=mix(ankle.x,track,g)
        flat.z+=g*(st.start-st.stride*p)
      }
      flat.y=Math.max(flat.y,under.y)
      this.plants[side].set(ankle,this,p,pitch*g,pivot,flat,foot)
      flat.add(pad)
      if(measure){
        const delta=hip.sub(flat)
        const maxHeight=Math.sqrt(Math.max(.1,(a+b-.0006)**2-delta.x**2-delta.z**2))
        this.requestedDrop=Math.max(this.requestedDrop,(delta.y-maxHeight)*stance)
        return
      }
      legIK(r,side,flat.applyQuaternion(this.frame),Z.clone().applyQuaternion(this.frame),this.frame.clone().multiply(foot),load,0,this.frame)
    }else{
      if(measure)return
      this.plants[side].set(ankle,this,p,pitch,pivot,target,foot)
      target.add(pad)
      const knee=kn.applyQuaternion(this.frame)
      const goal=target.applyQuaternion(this.frame)
      const twist=-s*4*sin(k*rad)
      r.aim(T,K,knee,-s*1.8*sin(t*rad),this.frame)
      r.update(K)
      // Tibial glide relative to the femoral condyles, with screw-home rotation.
      const glide=r.pos[K].clone().addScaledVector(Z.clone().applyQuaternion(r.world[T]),.004*sin(k*rad))
      r.move(K,glide)
      r.aim(K,A,goal,twist,this.frame)
      r.orient(A,this.frame.clone().multiply(foot))
      r.move(A,goal)
      r.read(T,t+this.tilt,-Math.asin(dx*s)/rad,0)
      r.read(K,k,0,twist)
      r.read(A,-pitch-h)
      kneeMotion(r,side,k,load)
    }
    // Unwind the metatarsal rocker after toe-off.
    const dorsiflex=Math.max(0,pitch)*g*smooth(st.end+.135,st.end,p)
    const toe='toes_'+side
    r.update('arch_'+side)
    r.rotate(toe,dorsiflex)
    const support=smooth(st.end+.024,st.end,p)+smooth(.976,1,p)
    if(support)fitSole(r,side,Y.clone().applyQuaternion(this.frame),g*pitch,support*smooth(.12,.8,g))
  }
}

export function spine(r:Rig,walk:Locomotion,breath:number){
  const g=walk.gain, t=walk.time
  const yaw=-(1.72+.38*g)*walk.yaw+walk.turnRate*.054
  const pitch=-walk.lean+g*(3+7*walk.stride.run-7*walk.brakingLean)+1.28*walk.slope-.36*breath+.5*sin(1.07*t)
  const roll=-walk.roll*.72-walk.turnRate*.024*g
  for(const [region,count,share] of [['L',5,.60],['T',12,.40]] as const){
    for(let k=1;k<=count;k++)r.rotate(region+k,pitch*share/count,-roll*share/count,yaw*share/count)
  }
  for(let k=1;k<=7;k++)r.rotate('C'+k,(-pitch-walk.lean+walk.slope)*.12,roll*.05,(-yaw-walk.yaw+walk.turnRate*.048)*.116)
  r.rotate('head',sin(t*.92)*.46,sin(t*.54)*.52,sin(t*.62)*1.3)
  for(const side of sides){
    for(let i=1;i<=12;i++){
      const bucket=smooth(1,10,i)
      r.rotate('rib'+i+'_'+side,breath*(1.65-.9*bucket),breath*(.26+1.24*bucket))
    }
  }
  r.offset.sternum.set(0,.0031*breath,.0036*breath)
  r.offset.diaphragm.set(0,-.013*breath,.002*breath)
}

export function arms(r:Rig,walk:Locomotion,breath:number){
  for(const side of sides){
    const g=walk.gain, run=walk.stride.run, t=walk.time, p=walk.phaseFor(side)
    const swing=-cos(tau*p-.12)
    const arm=-5+g*(swing*mix(19,32,run)-4-9*run)+.63*sin(t*1.2+sign(side))
    // The bind pose already contributes 18 degrees at the elbow.
    const flex=mix(1+1.2*sin(.97*t+sign(side)),mix(10+7*swing,72+9*swing,run),g)
    const protract=g*swing*mix(3.8,5,run)
    r.rotate('clavicle_'+side,protract,.65*breath+.65*g)
    r.rotate('scapula_'+side,protract*.44,.45*breath)
    r.rotate('upperarm_'+side,arm,mix(1.36,mix(2.16,6.54,run),g),9+run*g*2)
    r.rotate('forearm_'+side,flex)
    const fast=g*run
    r.rotate('radius_'+side,0,0,mix(88-8*g*swing,66,fast))
    r.rotate('hand_'+side,-3+2*g*swing,-1-fast*6)
    // The skin and skeleton already curl at rest. These rotations are
    // increments on that pose. Keep the distal pads pointed down while
    // the little finger and ring finger fold slightly towards the palm.
    for(const [j,d] of ['index','middle','ring','little'].entries()){
      r.rotate(d+'1_'+side,mix([1,3,3,7][j],43+3*j,fast),[-17,-6,1,13][j])
      r.rotate(d+'2_'+side,mix([1,4,3,6][j],43+3*j,fast))
      r.rotate(d+'3_'+side,mix([1,1,-2,2][j],16+1.5*j,fast))
    }
    r.rotate('thumb0_'+side,6+fast*7,5,4)
    r.rotate('thumb1_'+side,7+fast*6)
    r.rotate('thumb2_'+side,5+fast*5)
  }
}

export function grip(r:Rig,side:LR,t:number,blend=1){
  // Keep the resting cascade through the start and end of a reach.
  const curl=(digit:string,x:number,y=0,z=0)=>{
    const name=digit+'_'+side,a=r.angles[name]
    r.rotate(name,mix(a[0],x,blend),mix(a[1],y,blend),mix(a[2],z,blend))
  }
  for(const [i,d] of ['index','middle','ring','little'].entries()){
    curl(d+'1',(53+i*4)*t)
    curl(d+'2',(63+i*2)*t)
    curl(d+'3',(27+i*2)*t)
  }
  curl('thumb0',18*t,18*t,11*t)
  curl('thumb1',t*19)
  curl('thumb2',t*14)
}
