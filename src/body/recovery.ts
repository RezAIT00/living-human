import type {Floor} from './floor'
import {armTarget} from './feeding'
import {kneeClearance} from './ragdoll'
import {legIK,type Locomotion} from './locomotion'
import {bones,clamp,mix,q,rad,Rig,rot,sides,sign,smooth,v,X,Y,Z} from './rig'
import {riseTime,transfer} from './ground'

// The passive simulation supplies a landing position and axis, including
// yaw from an off-centre blow. Roll around this axis into the supported
// side-lying pose. The subsequent knee and palm placements use that frame.
export class Recovery{
  private source=new Rig()
  private start=v()
  private goal=v()
  private from=0
  private to=0
  private join=0
  private phase=0
  private entry=0
  private time=0
  active=false
  begin(r:Rig,w:Locomotion){
    this.time=0
    this.active=true
    const footward=r.pos.pelvis.clone().sub(r.pos.C7)
    const azimuth=Math.atan2(footward.x,footward.z)/rad
    this.from=w.heading
    this.to=this.from+((azimuth-this.from+540)%360+360)%360-180
    const face=Z.clone().applyQuaternion(r.world.pelvis).y
    const back=smooth(-.45,.85,face)
    this.phase=mix(.263,.014,back)
    // A fall often ends with the heels already tucked under the knees.
    // Join the roll at that flexion instead of straightening both legs
    // for a moment just to reach the relaxed supine start pose.
    const bend=Math.min(r.angles.shin_L[0],r.angles.shin_R[0])
    // One heel sometimes stays much closer than the other. Preserve
    // the higher knee on the side he rolls onto until the body turns.
    const tucked=smooth(.255,.39,r.pos.shin_R.y)*smooth(.61,.98,back)
    this.entry=this.phase+Math.max(.109*smooth(12,73,bend)*smooth(.62,1,back),.128*tucked)
    this.join=mix(.94,.63,back)-.1*tucked
    this.start.copy(w.origin)
    this.goal.copy(r.pos.pelvis)
    this.goal.y=0
    this.goal.add(v(.018,.0,.055).multiplyScalar(1-back).applyQuaternion(rot(Y,this.to)))
    for(const {name:n} of bones){
      this.source.local[n].copy(r.local[n])
      this.source.offset[n].copy(r.offset[n])
      this.source.read(n,...r.angles[n])
    }
    this.source.forward()
  }
  update(r:Rig,w:Locomotion,dt:number,floor?:Floor){
    this.time+=dt
    const blend=smooth(0,this.join,this.time)
    const t=clamp(this.entry+Math.max(0,this.time-this.join)/riseTime)
    const heading=mix(this.from,this.to,blend)
    w.heading=this.to
    r.offset.pelvis.sub(w.origin)
    transfer(r,w,t,true)
    r.offset.pelvis.add(this.goal)
    w.heading=w.desiredHeading=heading
    w.frame.copy(rot(Y,heading))
    w.origin.lerpVectors(this.start,this.goal,blend)
    if(blend<1){
      // Keep the upper back in support until the palms take the load.
      const settle=smooth(.018,.06,this.entry-this.phase)*smooth(.989,.78,blend)
      if(settle){
        for(let i=1;i<=5;i++){
          const k='L'+i,[bend,side,twist]=r.angles[k]
          r.rotate(k,bend-1.8*settle,side,twist)
        }
      }
      r.forward()
      const targets=sides.map(s=>['foot','hand','shin','forearm'].map(part=>{
        const k=part+'_'+s
        return {p:this.source.pos[k].clone().lerp(r.pos[k],blend),q:this.source.world[k].clone().slerp(r.world[k],blend)}
      }))
      const prone=smooth(.03,.23,this.phase)
      for(const {name:n} of bones){
        const leg=/^(thigh|shin|patella|foot|arch|toes|hallux)_/.test(n)
        const weight=leg?mix(blend,smooth(.51,1,blend),prone):blend
        r.local[n].slerp(this.source.local[n],1-weight)
        r.offset[n].lerp(this.source.offset[n],1-weight)
        const values=r.angles[n],prev=this.source.angles[n]
        for(let j=0;j<3;j++)values[j]=mix(prev[j],values[j],weight)
      }
      r.forward()
      for(const [i,s] of sides.entries()){
        const [foot,hand,knee,elbow]=targets[i],hip=r.pos['thigh_'+s]
        const side=X.clone().applyQuaternion(rot(Y,this.to)).multiplyScalar(sign(s))
        const pole=knee.p.sub(hip)
        // Lift the upper knee while rolling. Interpolating both joints in
        // a straight line would make the pole collinear with the ankle.
        const arc=Math.sin(Math.PI*blend)
        if(prone<.65){
          kneeClearance(hip,foot.p,pole,s,pole)
          legIK(r,s,foot.p,pole,foot.q,w.pressure[s],0,rot(Y,this.to))
        }
        else {
          // Keep the underside condyle clear while both legs swing from
          // prone to side lying. Correct the thigh around the hip, before
          // the ground solver resolves the ankle and the skin envelope.
          const thigh='thigh_'+s,shin='shin_'+s
          const axis=r.pos[shin].clone().sub(hip)
          const length=axis.length(),minimum=.091
          const dy=clamp(minimum-hip.y,-length+.001,length-.001)
          if(axis.y<dy){
            const dst=axis.clone();dst.y=0
            dst.setLength(Math.sqrt(length**2-dy**2));dst.y=dy
            const fix=q().setFromUnitVectors(axis.normalize(),dst.normalize())
            r.orient(thigh,fix.multiply(r.world[thigh]))
            r.update(shin);r.update('foot_'+s)
          }
        }
        const a=r.pos['upperarm_'+s]
        if(s==='L'){
          const lift=smooth(.54,.815,blend)
          const brace=smooth(.03,.24,this.phase)*smooth(0,.024,blend)*(1-lift)
          hand.p.y=mix(hand.p.y,.026,brace)+.112*arc*lift*prone
          hand.p.addScaledVector(Z.clone().applyQuaternion(rot(Y,this.to)),.126*arc*prone)
          hand.p.addScaledVector(X.clone().applyQuaternion(this.source.world.pelvis).projectOnPlane(Y),.245*arc*prone)
        }
        else hand.p.addScaledVector(Z.clone().applyQuaternion(rot(Y,this.to)),-.265*arc*smooth(.03,.24,this.phase))
        hand.p.addScaledVector(side,.06*arc)
        const upperPole=elbow.p.sub(a).addScaledVector(side,.14*arc)
        upperPole.y+=.24*arc
        if(s==='R'){
          const outward=v(-1,-.16,-.14).applyQuaternion(r.world.T5)
          upperPole.lerp(outward,smooth(.03,.24,this.phase)*smooth(.07,.76,arc))
        }
        armTarget(r,s,hand.p,upperPole,hand.q,1,{
          elbowY:s==='R'&&this.phase>.1?.046:undefined,weight:smooth(.045,.39,arc)
        })
      }
    }
    r.forward()
    if(blend<1)floor?.project(r,w,smooth(1,.997,blend),smooth(.995,.86,blend))
    if(floor&&blend<.997){
      const pelvisSupport=smooth(.06,.24,this.phase)*smooth(.305,.445,blend)*smooth(.89,.77,blend)
      const backSupport=smooth(.12,.02,this.phase)*smooth(.59,.25,blend)
      const tuck=smooth(.018,.06,this.entry-this.phase)*smooth(0,.09,blend)*smooth(.99,.81,blend)
      floor.settle(r,smooth(1,.95,blend),pelvisSupport+tuck,backSupport*(1-tuck))
      if(tuck>.01)floor.project(r,w,tuck,0)
      if(this.phase>.1&&blend>.24)floor.project(r,w,smooth(1,.995,blend),smooth(.99,.90,blend))
    }
    this.active=t<1
  }
}
