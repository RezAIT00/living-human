import {SkinHeights} from './space'
import type { BufferGeometry } from 'three/webgpu'
import { armTarget } from './feeding'
import { bones, smooth, clamp, ids, limbLength, rad, Rig, sides, v } from './rig'
import { legIK, type Locomotion } from './locomotion'

// During recovery the simulated floor contacts belong to particles. Project
// the actual envelope after retargeting. Each chain uses its own clearance
// so a toe catching the ground does not lift the entire torso.
export class Floor{
  private part=new Uint8Array(bones.map(({name})=>{
    const s=name.endsWith('_L')?1:2
    if(/^(shin|foot|arch|toes|hallux)_/.test(name))return s
    if(/^(upperarm|forearm|radius|hand|thumb|middle|index|ring|little)/.test(name))return 2+s
    return 0
  }))
  private low=new Float64Array(5)
  private upper:SkinHeights
  constructor(readonly skin:BufferGeometry){
    const a=skin.attributes.position,upper:number[]=[]
    for(let i=0;i<a.count;i+=15)if(a.getY(i)>1.06&&a.getY(i)<1.44&&Math.abs(a.getX(i))>.103)upper.push(i)
    this.upper=new SkinHeights(skin,upper)
  }
  // Clamp the joint rotation vector in the shank's frame. A particle
  // foot can stay flat while the calf turns over it. Roll onto the toe
  // or heel instead and resolve the changed plantar height below.
  limits(r:Rig,wrist:number){
    if(wrist)for(const s of sides){
      const key='hand_'+s,q=r.local[key],axes=r.axes[ids[key]]
      const spin=v(q.x,q.y,q.z),n=spin.length()
      if(n<.001)continue
      const bend=2*Math.atan2(n,Math.abs(q.w))/rad
      if(bend<28)continue
      spin.multiplyScalar((q.w<0?-1:1)*bend/n)
      const flex=spin.dot(axes[0]),deviation=spin.dot(axes[1]),twist=spin.dot(axes[2])
      if(Math.abs(flex)<68&&deviation>=-35&&deviation<=20&&Math.abs(twist)<18)continue
      const original=q.clone()
      r.rotate(key,clamp(flex,-66,70),deviation,twist)
      if(wrist<1)q.slerp(original,1-wrist)
      r.update(key)
    }
    if(wrist)r.forward()
    for(const s of sides){
      const joint='foot_'+s,q=r.local[joint]
      const axis=v(q.x,q.y,q.z),n=axis.length()
      if(n<.001)continue
      const angle=2*Math.atan2(n,Math.abs(q.w))/rad
      axis.multiplyScalar((q.w<0?-1:1)*angle/n)
      // A simultaneous large inversion and dorsiflexion is tighter than
      // either rotation on its own. Keep the ankle beneath the mortise.
      const x=clamp(axis.x,-20,43)
      const factor=1-.32*Math.min(1,Math.abs(x)/32)
      const y=clamp(axis.y,-15*factor,15*factor)
      const z=clamp(axis.z,-18*factor,15*factor)
      if(x===axis.x&&y===axis.y&&z===axis.z)continue
      const a=axis.set(x,y,z).length()
      q.setFromAxisAngle(axis.normalize(),a*rad)
      r.read(joint,-x,z,y)
      r.update(joint);r.update('arch_'+s);r.update('hallux_'+s);r.update('toes_'+s)
    }
  }
  private sample(r:Rig){
    const {position:p,skinIndex:i,skinWeight:w}=this.skin.attributes
    const m=r.matrices,low=this.low.fill(Infinity)
    const P=p.array,J=i.array,W=w.array
    r.bake()
    for(let j=0;j<p.count;j+=12){
      const x=P[3*j],y=P[3*j+1],z=P[3*j+2]
      const branch=this.part[J[j*4]]
      let h=0
      for(let l=4*j;l<4*j+4;l++){
        const weight=w.normalized?w.getComponent(j,l%4):W[l]
        if(weight<=0)continue
        const k=16*J[l]+1
        h+=weight*(x*m[k]+y*m[k+4]+z*m[k+8]+m[k+12])
      }
      if(h<low[branch])low[branch]=h
    }
    if(low[0]<.10){
      const heights=this.upper.sample(r)
      for(let j=0;j<heights.length;j++){
        const branch=this.part[J[this.upper.index[j]*4]]
        if(heights[j]<low[branch])low[branch]=heights[j]
      }
    }
    return low
  }
  settle(r:Rig,blend:number,pelvisSupport=0,backSupport=0){
    // During a roll, recheck after the limb projection. Changing a knee
    // changes the load-bearing patch of thigh under the pelvis.
    const contacts=this.sample(r)
    const low=Math.min(...contacts),gap=Math.max(0,contacts[0]-low)
    // A supine landing can leave the torso perched on the elbows and
    // heels. Allow a little pad compression until the back takes load.
    const cushion=clamp(.5*(gap-.003),0,.0018)*backSupport
    const y=low+Math.min(gap,.025)*pelvisSupport+cushion
    const shift=clamp(.001-y,-.045,.085)*blend
    if(Math.abs(shift)>.0001){r.offset.pelvis.y+=shift;r.forward()}
  }
  project(r:Rig,w:Locomotion,blend:number,floor:number,bracing=false,reference=w.frame){
    const low=this.sample(r),base=clamp(.002-low[0],0,.165)*blend
    r.offset.pelvis.y+=base
    if(base)r.forward()
    for(const [j,s] of sides.entries()){
      const foot='foot_'+s,hip='thigh_'+s,knee='shin_'+s
      const rise=clamp(.002-low[1+j]-base,-.07*floor,.135)*Math.min(1,10*blend)
      if(Math.abs(rise)>.0002){
        const target=r.pos[foot].clone()
        target.y+=rise
        const pole=r.pos[knee].clone().sub(r.pos[hip])
        // Changing the foot height may place it beyond full extension.
        // Preserve floor height and bring that ankle nearer to its hip.
        const d=target.clone().sub(r.pos[hip])
        const reach=limbLength(hip,knee)+limbLength(knee,foot)-.0003
        if(d.length()>reach){
          const t=Math.sqrt(Math.max(0,reach*reach-d.y*d.y)/Math.max(1e-12,d.x*d.x+d.z*d.z))
          target.x=r.pos[hip].x+d.x*t;target.z=r.pos[hip].z+d.z*t
        }
        r.offset['arch_'+s].y=0
        legIK(r,s,target,pole,r.world[foot].clone(),w.pressure[s],0,reference)
      }
      const reach=smooth(.147,.034,r.pos['hand_'+s].y)
      const arm=clamp(.002-low[3+j]-base,-.075*floor*reach,.20)*Math.min(1,10*blend)
      if(Math.abs(arm)>.0002){
        const a='upperarm_'+s,b='forearm_'+s,c='hand_'+s
        const target=r.pos[c].clone(),palm=r.world[c].clone()
        target.y+=arm
        if(bracing&&arm<0){
          // A fast approach should load a slightly flexed elbow. Pull
          // towards the floor only as far as the remaining reach allows.
          const d=target.clone().sub(r.pos[a]),u=limbLength(a,b),l=limbLength(b,c)
          const span=u*u+l*l+2*u*l*Math.cos(25*rad)
          const height=r.pos[a].y-Math.sqrt(Math.max(0,span-d.x*d.x-d.z*d.z))
          target.y=clamp(height,target.y,r.pos[c].y)
        }
        const pole=r.pos[b].clone().sub(r.pos[a])
        // Near extension the old elbow is almost on the wrist ray.
        // Preserve its plane before raising the hand. Otherwise a few
        // millimetres of ground correction can flip the humerus by 180°.
        if(bracing)pole.projectOnPlane(r.pos[c].clone().sub(r.pos[a]).normalize()).normalize()
        else pole.y+=.6*arm
        const y=r.pos[b].y
        armTarget(r,s,target,pole,palm,1,{elbowY:y<.052?.052:undefined,bracing})
      }
    }
    r.forward()
  }
}
