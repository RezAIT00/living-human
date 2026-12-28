import gait from './gait.json'
import lap from './lap.json'
import { bind, clamp, limbLength, mix, rad, rot, Rig, sides, smooth, v, X, Y, Z } from './rig'
import { grip, legIK, Locomotion } from './locomotion'
import type { BodyState } from '../core/contracts'

const curve=(arr:number[],t:number)=>{
  const i=Math.floor(t*100)
  return i===100?arr[i]:mix(arr[i],arr[i+1],100*t-i)
}

import { lowerTime, riseTime, transfer } from './ground'
// Angles fitted against the eight-weight skin surfaces of both thighs and
// hands. Hold the wrist frame relative to the thigh while the clavicle
// moves with respiration, interpolating two measured inspiration poses.
function restHand(side:'L'|'R'){
  const {pose,inhale,curve}=lap[side]
  const terms:Record<string,(number|undefined)[]>={upperarm:[0,1,2],forearm:[3],radius:[,,4],hand:[5,6]}
  return Object.entries(pose).map(([name,target])=>({name,target,terms:terms[name.split('_')[0]],inhale,curve}))
}
const restHands={L:restHand('L'),R:restHand('R')}
function onLap(r:Rig,side:'L'|'R',weight:number,breath:number){
  for(const {name,target,terms,inhale,curve} of restHands[side]){
    const f=(i:number)=>{
      const j=terms?.[i]
      const lift=j==null?0:breath*(inhale[j]+(breath-1)*curve[j])
      return mix(r.angles[name][i],target[i]+lift,weight)
    }
    r.rotate(name,f(0),f(1),f(2))
  }
}
// The stool is a separate support. Rise first when moving from the seat
// to the floor so it cannot disappear while still carrying the pelvis.
export class Posture{
  sit=0;lie=0;rising=false
  tick(dt:number,r:Rig,w:Locomotion,state:BodyState,breath=0){
    const lying=state.mode==='lie'
    const seated=state.mode==='sit'
    if(!w.activity||!seated)this.sit=clamp(this.sit+(seated&&!this.lie?1:-1)*dt/1.54)
    if(!this.sit&&(this.lie||lying&&!w.activity)){
      if(this.lie===0)this.rising=false
      if(this.lie===1)this.rising=!lying
      this.lie=clamp(this.lie+(lying?dt:-dt)/(this.rising?riseTime:lowerTime))
      transfer(r,w,this.rising?1-this.lie:this.lie,this.rising)
      return
    }
    if(!this.sit)return
    const t=this.sit, a=smooth(0,.28,t)
    const [hip,knee,ankle]=gait.sit.map(s=>curve(s,t))
    const k=knee-1, shin=ankle-gait.sit[2][0]+2
    const th=k-shin
    // Put the upper body over the ankles before the feet take the load.
    // Release the pelvic tilt again once the hips are supported.
    const rock=smooth(.20,.63,t)*smooth(1,.765,t)
    const trunk=(hip-th-6)*a+27*rock
    const l1=limbLength('thigh_R','shin_R'),l2=limbLength('shin_R','foot_R')
    const y=bind.foot_R.y+l2*Math.cos(shin*rad)+l1*Math.cos(th*rad)
    const z=bind.foot_R.z+l2*Math.sin(shin*rad)-l1*Math.sin(th*rad)
    const yaw=rot(Y,w.heading),pitch=.34*trunk
    r.offset.pelvis.lerp(v(0,y,z).applyQuaternion(yaw).sub(bind.pelvis),a)
    r.local.pelvis.slerp(yaw.clone().multiply(rot(X,pitch)),a)
    r.read('pelvis',pitch,0,w.heading)
    for(const [region,n,f] of [['L',5,.68],['T',12,.32],['C',7,-.65]] as const){
      for(let i=1;i<=n;i++){
        const name=region+i
        r.rotate(name,mix(r.angles[name][0],trunk*.66*f/n,a),0,0)
      }
    }
    r.update('pelvis')
    for(const s of sides){
      const target=bind['foot_'+s].clone().applyQuaternion(yaw)
      legIK(r,s,target,Z.clone().applyQuaternion(yaw),yaw,.5,0,yaw)
      const reach=Math.sin(Math.PI*t),seat=smooth(.61,1,t)
      r.rotate('upperarm_'+s,mix(r.angles['upperarm_'+s][0],20.7+4*reach+21.5*rock,a),
        mix(r.angles['upperarm_'+s][1],3.4+6*reach,a),mix(r.angles['upperarm_'+s][2],62.4,a))
      r.rotate('forearm_'+s,mix(r.angles['forearm_'+s][0],28.5+19*reach,a))
      r.rotate('radius_'+s,0,0,mix(r.angles['radius_'+s][2],103.9,a))
      const wrist=r.angles['hand_'+s]
      r.rotate('hand_'+s,mix(wrist[0],-6,a),mix(wrist[1],-7,a))
      grip(r,s,.22+.05*reach,a)
      if(seat)onLap(r,s,seat,breath)
      // Keep the fingertips above the rising thighs through the last
      // part of the descent, then let the forearm settle onto the palm.
      const lift=(58+14*smooth(.84,1,t))*(1-t)*smooth(.63,.825,t)
      // Rotate the forearms forward before folding them over the lap.
      // Otherwise the two bent hands meet across the sagittal plane.
      const forward=smooth(.062,.274,t)*smooth(.92,.641,t)
      if(lift||forward){
        const arm='upperarm_'+s,[flex,abduct,roll]=r.angles[arm]
        const clear=rock*(20.6*smooth(.62,.90,t)+2.7*smooth(.5,.59,t)*smooth(.75,.67,t))
        r.rotate(arm,flex+lift+clear,abduct+2.9*forward,roll-19.2*forward)
      }
      w.pressure[s]*=1-.78*smooth(.64,.98,t)
    }
  }
}
