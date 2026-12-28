import type { Floor } from './floor'
import { Recovery } from './recovery'
import { armTarget } from './feeding'
import { grip } from './locomotion'
import { Vector3 } from 'three/webgpu'
import type { BodyState } from '../core/contracts'
import { bind, clamp, elbow, ids, limbLength, mix, q, rad, Rig, rot, sign, sides, smooth, v, X, Y, Z, type Triple } from './rig'
import { gravity } from './dynamics'
import { legIK, Locomotion } from './locomotion'

interface Node {
  p:Vector3; prev:Vector3; vel:Vector3; goal:Vector3; mass:number; radius:number
}
interface Link {a:Node;b:Node;length:number; stiffness:number}
const down=v(0,-1,0)
const nodes:Record<string,[number,number]>={
  pelvis:[.15,.133],T7:[.173,.133],C7:[.09,.083],head:[.0694,.117]
}
for(const s of sides){
  const j='_'+s
  // Lump segment masses at the endpoints in proportion to their mass centres.
  nodes['thigh'+j]=[.093,.087]
  nodes['shin'+j]=[.082,.056]
  nodes['foot'+j]=[.028,.073]
  nodes['toes'+j]=[.006,.021]
  nodes['upperarm'+j]=[.013,.058]
  nodes['forearm'+j]=[.024,.045]
  nodes['hand'+j]=[.013,.033]
  nodes['middle1'+j]=[.003,.024]
}
const normalizer=Object.values(nodes).reduce((n,[m])=>n+m,0)

// Rotate the two-link bend plane around the unaltered hip-to-ankle
// direction if the unconstrained knee would pass through the floor.
export function kneeClearance(start:Vector3,target:Vector3,pole:Vector3,side:'L'|'R',outward:Vector3){
  const a=limbLength('thigh_'+side,'shin_'+side),b=limbLength('shin_'+side,'foot_'+side)
  const span=target.clone().sub(start),length=clamp(span.length(),Math.abs(a-b)+1e-6,a+b-1e-7)
  span.normalize()
  const along=(length*length+a*a-b*b)/(2*length)
  const height=Math.sqrt(Math.max(1e-12,a*a-along*along))
  const bend=pole.clone().projectOnPlane(span).normalize()
  const plane=Y.clone().projectOnPlane(span)
  const up=plane.length()
  const needed=(.079-start.y-span.y*along)/height
  if(up<.0001||bend.y>=needed)return
  const vertical=clamp(needed/up,-1,1)
  const horizontal=span.clone().cross(Y).normalize()
  if(horizontal.dot(outward)<0)horizontal.negate()
  pole.copy(plane).multiplyScalar(vertical/up).addScaledVector(horizontal,Math.sqrt(1-vertical*vertical))
}

// Active point-mass ragdoll. Bilateral lengths, triangulated shoulder and
// pelvic girdles, gravity, frictional contact and damped pose servos. The
// visible bones retain their bind lengths even if a particle is off target.
export class Balance{
  points:Record<string,Node>={}
  floor?:Floor
  links:Link[]=[]
  active=false; fall=false; manual=false; elapsed=0; duration=0
  readonly recovery=new Recovery()
  private direction=v()
  private position=v()
  private bend={L:v(),R:v()}
  private swivel={L:0,R:0}
  // Choose the elbow plane about the shoulder–wrist line, relative to
  // the moving scapula. A fixed world-space pole can otherwise drive the
  // humerus through a half-turn when the chest rolls onto one side.
  private bracePole(r:Rig,s:'L'|'R',target:Vector3,preference:Vector3,dt:number){
    const arm='upperarm_'+s,fore='forearm_'+s
    const axis=target.clone().sub(r.pos[arm]).normalize()
    const source=bind[fore].clone().sub(bind[arm]).normalize()
    const frame=r.world['scapula_'+s]
    const direction=source.applyQuaternion(frame)
    const along=q().setFromUnitVectors(direction,axis).multiply(frame)
    const hinge=r.axes[ids[fore]][0].clone().applyQuaternion(along).projectOnPlane(axis).normalize()
    const neutral=axis.clone().cross(hinge)
    const desired=preference.projectOnPlane(axis).normalize()
    const angle=Math.atan2(axis.dot(neutral.clone().cross(desired)),neutral.dot(desired))/rad
    const old=this.swivel[s]
    const next=clamp(angle+360*Math.round((old-angle)/360),-68,68)
    const brace=smooth(.143,.264,sign(s)*this.localDir.x)*smooth(.21,.485,this.elapsed)
    const forward=(this.localDir.z>.12?1:0)*smooth(.25,.45,this.elapsed)
    const spin=this.swivel[s]=clamp(mix(mix(next,sign(s)*62,brace),sign(s)*48,forward),old-650*dt,old+650*dt)
    return neutral.applyAxisAngle(axis,spin*rad)
  }
  reach=v();localDir=v(); kicking='R';gain=0
  contact={L:0,R:0}
  constructor(){
    for(const [n,[m,radius]] of Object.entries(nodes)){
      this.points[n]={p:v(),prev:v(),vel:v(),goal:v(),mass:70*m/normalizer,radius}
    }
    const link=(a:string,b:string,stiffness=1)=>{
      this.links.push({a:this.points[a],b:this.points[b],length:limbLength(a,b),stiffness})
    }
    link('pelvis','T7');link('T7','C7');link('C7','head');link('T7','head',.42)
    link('pelvis','C7',.84);link('upperarm_L','upperarm_R');link('thigh_L','thigh_R')
    for(const s of sides){
      const j='_'+s
      link('pelvis','thigh'+j);link('thigh'+j,'T7')
      link('thigh'+j,'upperarm'+j,.5);link('C7','upperarm'+j)
      link('T7','upperarm'+j);link('upperarm'+j,'forearm'+j)
      link('forearm'+j,'hand'+j);link('hand'+j,'middle1'+j)
      link('thigh'+j,'shin'+j);link('shin'+j,'foot'+j);link('foot'+j,'toes'+j)
    }
  }
  push(r:Rig,w:Locomotion,at:Triple,impulse:Triple,manual=false){
    if(!impulse.every(Number.isFinite)||!at.every(Number.isFinite))return
    const j=v().fromArray(impulse).clampLength(0,180), hit=v().fromArray(at)
    if(!this.active||this.recovery.active)for(const [name,node] of Object.entries(this.points)){
      node.p.copy(r.pos[name]);node.prev.copy(node.p);node.vel.setScalar(0)
    }
    // Spatially distributed impulse, with a broad component for momentum
    // transfer through the torso before the first constraint solve.
    const weights=Object.values(this.points).map(n=>n.mass*(Math.exp(-24*n.p.distanceToSquared(hit))+.095))
    const total=weights.reduce((x,y)=>x+y,0)
    Object.values(this.points).forEach((n,i)=>n.vel.addScaledVector(j,weights[i]/(n.mass*total)).clampLength(0,6))
    this.swivel.L=this.swivel.R=0
    this.active=true;this.manual=manual;this.elapsed=0;this.recovery.active=false
    const momentum=j.length()*clamp(hit.y/1.15,.65,1.35)
    this.fall=this.fall||manual||momentum>49||this.points.pelvis.p.y<.61
    this.duration=this.fall?5.6:1.46
    this.position.copy(w.origin)
    for(const s of sides)this.bend[s].copy(Z).applyQuaternion(w.frame)
    this.direction.copy(j);this.direction.y=0
    if(this.direction.lengthSq()<1e-8)this.direction.copy(Z).applyQuaternion(w.frame).negate()
    this.direction.normalize()
    this.reach.copy(j);this.reach.y=0;this.reach.normalize().multiplyScalar(clamp((momentum-7)/125,0,.29))
    this.localDir.copy(this.reach).applyQuaternion(w.frame.clone().invert())
    this.kicking=this.localDir.x>0?'L':'R'
  }
  stop(){this.recovery.active=false;this.active=false;this.manual=false;this.fall=false;this.gain=0}
  solve(dt:number,r:Rig,w:Locomotion,state:BodyState){
    if(!this.active)return
    this.elapsed+=dt
    const t=this.elapsed, nodes=this.points
    if(this.recovery.active){
      this.recovery.update(r,w,dt,this.floor)
      if(!this.recovery.active){this.stop();if(state.mode==='ragdoll')state.mode='stand'}
      return
    }
    const recover=this.fall?0:smooth(this.duration-.61,this.duration,t)
    if(recover>=1){
      this.stop()
      if(state.mode==='ragdoll')state.mode='stand'
      return
    }
    this.gain=1-recover
    this.contact.L=this.contact.R=0
    const step=smooth(.09,.4,t)*smooth(1.19,.78,t)
    const swing=Math.sin(step*Math.PI)*.072
    const drive=this.fall?recover*recover:1
    for(const [name,n] of Object.entries(nodes)){
      n.prev.copy(n.p)
      n.goal.copy(r.pos[name])
      const isFoot=/^(foot|toes)_/.test(name)
      if(!this.fall){
        if(isFoot&&name.endsWith(this.kicking)){
          n.goal.addScaledVector(this.reach,step)
          n.goal.y+=swing
        }else if(name==='pelvis'||name==='T7'||name==='C7')n.goal.addScaledVector(this.reach,step*.33)
        else if(name.startsWith('hand_')){
          n.goal.addScaledVector(this.reach,-step*.46)
          n.goal.x+=sign(name.endsWith('L')?'L':'R')*.22*step;n.goal.y+=.24*step
        }
      }
      let spring=drive*(isFoot?670:name==='head'?115:99)
      if(this.fall){
        // First an attempted catch step. Keep the other foot planted until
        // the advancing foot is close to taking the weight.
        const stepping=name.endsWith(this.kicking)
        if(isFoot){
          const stride=smooth(.055,.33,t)
          n.goal.copy(bind[name]).applyQuaternion(w.frame).add(this.position)
          if(stepping){
            n.goal.addScaledVector(this.reach,stride*1.14)
            n.goal.y+=.077*Math.sin(stride*Math.PI)
          }
          spring=680*smooth(.51,.31,t)
        }
        if(name.startsWith('hand_')||name.startsWith('middle1_')){
          const s=name.endsWith('L')?'L':'R'
          const reach=smooth(-.06,.19,this.localDir.z)
          const shoulder=nodes['upperarm_'+s].p
          n.goal.copy(shoulder).addScaledVector(this.direction,mix(.24,.46,reach))
            .addScaledVector(X.clone().applyQuaternion(w.frame),.13*sign(s))
          n.goal.y=Math.max(.028,shoulder.y-mix(.44,.28,reach))
          spring=370*smooth(.08,.29,t)*smooth(.84,.54,t)
        }
      }
      n.vel.y-=gravity*dt*(1-drive)
      n.vel.addScaledVector(v().subVectors(n.goal,n.p),spring*dt)
      n.vel.multiplyScalar(Math.exp(-dt*(.46+1.09*Math.sqrt(spring)))).clampLength(0,6)
      n.p.addScaledVector(n.vel,dt)
    }
    const delta=v()
    for(let it=0;it<10;it++){
      for(const {a,b,length,stiffness} of this.links){
        delta.subVectors(b.p,a.p)
        const len=delta.length()
        if(len<1e-7)continue
        delta.multiplyScalar(stiffness*(len-length)/(len*(a.mass+b.mass)))
        a.p.addScaledVector(delta,b.mass)
        b.p.addScaledVector(delta,-a.mass)
      }
      // Avoid collapse into a line at a folded knee or elbow.
      for(const side of sides){
        const j='_'+side
        for(const [a,b,min] of [['thigh','foot',.309],['upperarm','hand',.149],['T7','hand',.175]] as const){
          const from=nodes[a+j]??nodes[a],to=nodes[b+j]
          delta.subVectors(to.p,from.p)
          const d=delta.length()
          if(d<min&&d>1e-7)to.p.addScaledVector(delta,(min-d)/d*.68)
        }
      }
      for(const [name,n] of Object.entries(nodes)){
        if(n.p.y>=n.radius)continue
        const depth=n.radius-n.p.y
        if(/^(foot|toes)_/.test(name))this.contact[name.endsWith('L')?'L':'R']+=n.mass*depth/(dt*dt)
        n.p.y=n.radius
        const drag=Math.min(1,depth*.82/(Math.hypot(n.prev.x-n.p.x,n.prev.z-n.p.z)+1e-7))
        n.p.x=mix(n.p.x,n.prev.x,drag);n.p.z=mix(n.p.z,n.prev.z,drag)
      }
    }
    for(const node of Object.values(nodes)){
      node.vel.subVectors(node.p,node.prev).divideScalar(dt).clampLength(0,6)
    }
    this.retarget(r,w,1-recover,dt)
    if(this.fall&&!this.manual&&t>=1.03)this.recovery.begin(r,w)
  }
  private retarget(r:Rig,w:Locomotion,blend:number,dt:number){
    const pts=this.points
    const p=(name:string)=>pts[name].p
    const up=v().subVectors(p('C7'),p('pelvis')).normalize()
    const lateral=v().subVectors(p('upperarm_L'),p('upperarm_R')).normalize()
    const floorBlend=smooth(.58,.18,p('pelvis').y)*blend
    if(this.fall){
      // A pair of freely colliding shoulders can exchange places at impact.
      // Limit axial spin in the plane perpendicular to the current spine.
      const rest=X.clone().applyQuaternion(w.frame).applyQuaternion(q().setFromUnitVectors(Y,up))
      const twist=clamp(Math.atan2(rest.clone().cross(lateral).dot(up),rest.dot(lateral)),-.43,.43)
      lateral.copy(rest).applyAxisAngle(up,twist*(1-floorBlend))
      const prone=this.localDir.z>.12
      const flat=v(-up.z,0,up.x).normalize().multiplyScalar(prone?-1:1)
      const roll=Math.atan2(lateral.clone().cross(flat).dot(up),lateral.dot(flat))
      lateral.applyAxisAngle(up,roll*floorBlend*smooth(.42,1.02,this.elapsed))
    }
    const forward=lateral.clone().cross(up).normalize()
    // Once the torso has landed on its back, disperse the impact over
    // the scapulae, sacrum and occiput instead of balancing on one rib.
    const pronePose=smooth(.35,.87,this.elapsed)*smooth(-.18,-.85,forward.y)
    if(pronePose){
      r.rotate('head',-14*pronePose,0,20*pronePose)
      r.rotate('C1',0,0,35*pronePose)
      r.rotate('C2',0,0,10*pronePose)
    }
    const settle=floorBlend*smooth(.57,1.07,this.elapsed)*smooth(.50,.94,forward.y)
    if(settle>0){
      up.y*=1-settle;up.normalize()
      lateral.y*=1-settle;lateral.normalize()
      forward.crossVectors(lateral,up).normalize()
      for(let i=1;i<=7;i++)r.rotate('C'+i,mix(r.angles['C'+i][0],i>=5?-4.7:-2,settle))
      r.rotate('head',mix(r.angles.head[0],15,settle))
    }
    // Stabilize axial roll by matching both shoulder landmarks.
    const body=q().setFromUnitVectors(Y,up)
    const x=X.clone().applyQuaternion(body)
    const yaw=Math.atan2(x.clone().cross(lateral).dot(up),x.dot(lateral))
    body.premultiply(q().setFromAxisAngle(up,yaw))
    const pelvis=r.pos.pelvis.clone().lerp(p('pelvis'),blend)
    pelvis.y=mix(pelvis.y,.143,settle)
    r.local.pelvis.slerp(body,blend)
    r.move('pelvis',pelvis)
    r.forward()
    // The hinge plane is ambiguous with a straight knee. Use the
    // landing frame to avoid twisting the femur in diagonal impacts.
    const follow=this.fall&&this.localDir.z>.12?smooth(.114,.222,Math.abs(this.localDir.x))*smooth(.574,.988,this.elapsed):0
    const reference=follow?w.frame.clone().slerp(body,follow):w.frame
    for(const side of sides){
      const j='_'+side
      const target=r.pos['foot'+j].clone().lerp(p('foot'+j),blend)
      // The loaded ankle is floor-constrained, but the catching foot
      // must clear the floor before it can accept weight behind the hip.
      // Fold the moving knee through swing, then hand it back to the
      // passive constraints as the heel reaches the floor.
      if(this.fall&&!this.manual&&this.localDir.z<-.11&&side===this.kicking){
        const step=smooth(.065,.19,this.elapsed)*smooth(.329,.19,this.elapsed)
        target.addScaledVector(this.reach,.26*step)
        target.y+=.059*step
      }
      const pole=p('shin'+j).clone().sub(p('thigh'+j)).addScaledVector(forward,.36)
      if(floorBlend>0){
        const hip=r.pos['thigh'+j]
        const outward=lateral.clone().multiplyScalar(sign(side))
        const span=target.clone().sub(hip)
        const relax=settle*(side===this.kicking?.18:.055)
        const folded=clamp(-up.dot(span),mix(.46+relax,.758,smooth(-.08,-.72,forward.y)),.771)
        const onFloor=hip.clone().addScaledVector(up,-folded).addScaledVector(outward,clamp(outward.dot(span),.028,.28))
        onFloor.y=Math.max(.09,Math.min(.18,target.y))
        // Before rolling to the side, spread the trailing foot clear
        // of the knee. An oblique impact can leave them crossed over.
        if(this.localDir.z>.12){
          const splay=smooth(.119,.243,-sign(side)*this.localDir.x)*smooth(.63,.994,this.elapsed)
          const foot=hip.clone().addScaledVector(up,-.747).addScaledVector(outward,.243)
          foot.y=.148
          onFloor.lerp(foot,splay)
        }
        if(follow){
          // As the feet settle, preserve room for the patella between
          // the thigh and floor. An over-short target on a prone leg
          // forces the knee sideways rather than onto its anterior pad.
          const arm=onFloor.clone().sub(hip)
          const sag=clamp(.5*(hip.y+onFloor.y)-.096,.021,.068)
          const length=Math.sqrt(limbLength('thigh'+j,'shin'+j)**2-sag*sag)+
            Math.sqrt(limbLength('shin'+j,'foot'+j)**2-sag*sag)
          if(arm.length()<length){
            const desired=Math.sqrt(length*length-arm.y*arm.y)
            arm.y=0
            onFloor.addScaledVector(arm,follow*(desired/Math.max(.05,arm.length())-1))
          }
        }
        target.lerp(onFloor,floorBlend)
        pole.lerp(forward.clone().addScaledVector(outward,.21),floorBlend)
      }
      const footDir=v().subVectors(p('toes'+j),p('foot'+j)).normalize()
      const base=v().subVectors(bind['toes'+j],bind['foot'+j]).normalize()
      const flat=q().setFromUnitVectors(base,footDir)
      flat.slerp(body.clone().multiply(rot(X,19)),floorBlend)
      const foot=r.world['foot'+j].clone().slerp(flat,blend)
      if(!this.fall)kneeClearance(r.pos['thigh'+j],target,pole,side,lateral.clone().multiplyScalar(sign(side)))
      if(this.fall){
        // Retain the flexion plane across near-straight knees. Tiny changes
        // of a nearly parallel pole must not turn into a half-turn of the leg.
        const axis=target.clone().sub(r.pos['thigh'+j]).normalize()
        const previous=this.bend[side].projectOnPlane(axis).normalize()
        pole.projectOnPlane(axis).normalize()
        // With a stretched knee, projection of last frame's thigh can
        // land on either side of the hip-to-ankle ray. Seed the hinge
        // with the trunk forward vector before the fall bears weight.
        if(this.localDir.z<=.12){
          const guide=forward.clone().addScaledVector(lateral,.14*sign(side)).projectOnPlane(axis).normalize()
          previous.copy(guide)
          pole.lerp(guide,smooth(.57,.31,this.elapsed)).normalize()
        }
        const delta=Math.atan2(axis.dot(previous.clone().cross(pole)),previous.dot(pole))
        previous.applyAxisAngle(axis,clamp(delta,-.095,.095))
        pole.copy(previous)
        if(follow)pole.lerp(forward,follow)
        kneeClearance(r.pos['thigh'+j],target,pole,side,previous)
      }
      if(this.fall&&this.localDir.z>.12){
        // During a face-first landing the lower leg folds behind the knee.
        // Directly sweeping the foot behind a still-loaded knee would force
        // an impossible inversion. Guide its outward arc around the hip.
        const phase=smooth(.265,.68,this.elapsed)
        const weight=smooth(.24,.35,this.elapsed)*smooth(.85,.676,this.elapsed)
        if(weight){
          const hip=r.pos['thigh'+j]
          const dy=clamp(.079-hip.y,-.385,-.004)
          const h=Math.sqrt(limbLength('thigh'+j,'shin'+j)**2-dy*dy)
          const direction=this.direction.clone().applyAxisAngle(Y,sign(side)*(.04+phase*2.98))
          const aim=direction.multiplyScalar(h).addScaledVector(Y,dy)
          const height=mix(.097,.172,phase)-hip.y-dy
          const folded=hip.clone().add(aim).addScaledVector(Y,height)
            .addScaledVector(this.direction,-Math.sqrt(Math.max(0,limbLength('shin'+j,'foot'+j)**2-height*height)))
          target.lerp(folded,weight)
          pole.normalize().lerp(aim.normalize(),weight)
        }
      }
      legIK(r,side,target,pole,foot,w.pressure[side],0,reference)
      this.bend[side].subVectors(r.pos['shin'+j],r.pos['thigh'+j]).normalize()
      const a='upperarm'+j,b='forearm'+j,c='hand'+j
      const goal=r.pos[c].clone().lerp(p(c),blend)
      const elbowPole=p(b).clone().sub(p(a)).addScaledVector(forward,-.16)
      if(floorBlend>0){
        const outward=lateral.clone().multiplyScalar(sign(side))
        const span=goal.clone().sub(r.pos[a])
        const safe=r.pos[a].clone().addScaledVector(up,-clamp(-up.dot(span),.24,.46))
          .addScaledVector(outward,clamp(outward.dot(span),.07,.38))
        safe.y=mix(clamp(goal.y,.078,.19),.041,settle)
        goal.lerp(safe,floorBlend)
        elbowPole.lerp(outward.addScaledVector(Y,.16),floorBlend)
      }
      if(this.fall){
        const lead=sign(side)*this.localDir.x
        const prone=smooth(-.06,.19,this.localDir.z)
        const reach=smooth(.058,.31,this.elapsed)
        const catchArm=1-smooth(.155,.29,-lead)
        const yaw=Math.atan2(-this.direction.x,-this.direction.z)/rad
        const dir=this.direction.clone()
        const outward=lateral.clone().multiplyScalar(sign(side))
        outward.y=0
        // Near a vertical shoulder line the floor projection vanishes.
        // Fade its reach into the landing frame as the body rolls.
        const fallAxis=X.clone().applyQuaternion(rot(Y,yaw)).multiplyScalar(sign(side))
        outward.normalize().lerp(fallAxis,smooth(.39,.095,Math.hypot(lateral.x,lateral.z)))
        const shoulder=r.pos[a],wrist=shoulder.clone()
          .addScaledVector(dir,mix(.225,.421,prone)*smooth(.95,.48,this.elapsed)+.054-.16*settle)
          .addScaledVector(outward,.122+.096*(1-catchArm))
        wrist.y=Math.max(.027,shoulder.y-mix(.481,.355,prone))
        const down=smooth(.54,.19,shoulder.y)
        wrist.y=mix(wrist.y,.027,down)
        wrist.addScaledVector(dir,-.23*(1-catchArm))
        // Bring the palms under the shoulders before taking the load.
        // Leaving the hands at full reach as the torso tips forces a
        // reversal of the elbow plane as soon as the fingers touch.
        const forwardBrace=(this.localDir.z>.12?1:0)*smooth(.236,.535,this.elapsed)
        const handoff=this.localDir.z>.12?smooth(.641,.997,this.elapsed):0
        if(forwardBrace){
          const roll=smooth(.13,.245,lead)*smooth(.451,.624,this.elapsed)
          const aim=shoulder.clone().addScaledVector(up,.054-.193*roll).addScaledVector(outward,.125+.123*roll)
            .addScaledVector(dir,.154).addScaledVector(forward,.163*roll)
          aim.y=Math.max(.029,shoulder.y-.408)
          wrist.lerp(aim,forwardBrace*(1-handoff))
        }
        // As the flank hits, extend the near arm past the ribs and carry
        // the unloaded hand in front of the chest. Continuing along the
        // original impact line would force both hands above the head.
        const sideReach=smooth(.14,.26,Math.abs(lead))*(this.localDir.z>.12?0:1)
        const sideDrop=sideReach*smooth(.31,.736,this.elapsed)
        if(sideDrop){
          const tuck=shoulder.clone().addScaledVector(up,-.316)
            .addScaledVector(lateral,.124*sign(side)).addScaledVector(forward,lead>0?.102:.16)
          tuck.y=lead>0?.036:Math.max(.062,tuck.y)
          wrist.lerp(tuck,sideDrop)
          if(lead>0){
            const curve=smooth(.27,.625,this.elapsed)*smooth(1.037,.79,this.elapsed)
            wrist.addScaledVector(dir.clone().applyAxisAngle(Y,-Math.PI*.5*sign(side)),.430*curve*sideReach)
            // Keep a straight supporting arm as the shoulder passes
            // over the palm. Roll off it before drawing the hand back.
            const span=wrist.clone().sub(shoulder)
            const d=Math.sqrt(Math.max(0,(limbLength(a,b)+limbLength(b,c))**2-span.y**2))
            span.y=0
            const lock=smooth(.442,.547,this.elapsed)*smooth(.865,.762,this.elapsed)*sideReach
            wrist.addScaledVector(span,Math.max(0,d/Math.max(.001,span.length())-1)*lock)
          }
        }
        // A backward fall puts the hands beside the hips. As the trunk
        // rolls the wrists follow the feet instead of trailing the skull.
        const backward=smooth(-.055,-.201,this.localDir.z)*smooth(.185,.513,this.elapsed)
        if(backward){
          const tuck=shoulder.clone().addScaledVector(up,-.365).addScaledVector(lateral,.241*sign(side))
          tuck.y=Math.max(.029,shoulder.y-.436)
          wrist.lerp(tuck,backward)
        }
        const floorPose=rot(Y,yaw+15*sign(side))
          .slerp(w.frame.clone().multiply(rot(Y,-99*sign(side))),backward).multiply(rot(X,108))
        const hand=r.world[c].clone().slerp(floorPose,smooth(.12,.44,this.elapsed))
        const bed=rot(Y,Math.atan2(-up.x,-up.z)/rad)
        if(settle){
          const rest=shoulder.clone().addScaledVector(up,-.483).addScaledVector(lateral,.157*sign(side))
          rest.y=.027
          wrist.lerp(rest,settle)
          hand.slerp(bed.clone().multiply(rot(Y,180+19*sign(side))).multiply(rot(X,107)),settle)
        }
        const flatten=handoff*smooth(.109,.231,Math.abs(lead))
        const overhead=up.clone().projectOnPlane(Y).normalize()
        if(flatten){
          const planted=shoulder.clone().addScaledVector(overhead,.061).addScaledVector(outward,.136)
          planted.y=.027
          wrist.lerp(planted,flatten)
          hand.slerp(rot(Y,Math.atan2(-overhead.x,-overhead.z)/rad+15*sign(side)).multiply(rot(X,108)),flatten)
        }
        goal.lerp(wrist,reach)
        // Clear the raised thigh on the catching side while the fingers
        // are still pointing down and the trunk begins to rotate.
        const clearHip=smooth(.09,.24,lead)*smooth(.018,.073,this.elapsed)*smooth(.165,.093,this.elapsed)
        if(clearHip)goal.addScaledVector(lateral,.051*sign(side)*clearHip)
        // The far hand must come around the flank before it can brace.
        // Keep it outside the moving thorax until it reaches the front.
        const trail=smooth(.035,.17,-lead)*smooth(.052,.196,this.elapsed)*
          (this.localDir.z>.12?smooth(.685,.465,this.elapsed):smooth(1.10,.86,this.elapsed))
        if(trail){
          const turn=this.localDir.z>.12?smooth(.208,.546,this.elapsed):0
          const axis=lateral.clone().multiplyScalar(sign(side)*Math.cos(turn*Math.PI*.5))
            .addScaledVector(forward,Math.sin(turn*Math.PI*.5))
          const center=shoulder.clone().addScaledVector(lateral,-.165*sign(side))
          const offset=goal.clone().sub(center)
          // Until the palm faces the ground, reserve space for the
          // extended fingers of the far hand as it swings across.
          const safe=.282+.051*(1-turn)+.058*sideReach*smooth(.17,.356,this.elapsed)*smooth(.79,.58,this.elapsed)
          goal.addScaledVector(axis,trail*Math.max(0,safe-offset.dot(axis)))
        }
        r.rotate('radius'+j,0,0,mix(50,108,reach))
        grip(r,side,.12*(1-reach))
        for(const d of ['index','middle','ring','little'])r.rotate(d+'1'+j,-17*reach)
        r.rotate('thumb0'+j,8*reach,18*reach,4*reach)
        const pole=outward.multiplyScalar(.95).addScaledVector(dir,-.32)
        if(flatten)pole.addScaledVector(dir,.32*flatten).addScaledVector(overhead,-.32*flatten)
        pole.y=.29
        const hinge=this.bracePole(r,side,goal,pole.clone(),dt)
        if(trail)hinge.lerp(lateral.clone().multiplyScalar(sign(side)).addScaledVector(forward,.16),trail)
        if(handoff)hinge.lerp(pole,handoff)
        if(settle)hinge.lerp(v(.92*sign(side),.12,-.57).applyQuaternion(bed),settle)
        armTarget(r,side,goal,hinge,hand,smooth(0,.17,this.elapsed),{
          elbowY:settle>.01?.049:undefined,weight:settle,bracing:settle<.95&&handoff<.96
        })
        continue
      }
      const e=elbow(r.pos[a],goal,elbowPole,limbLength(a,b),limbLength(b,c))
      r.aim(a,b,e);r.update(b);r.aim(b,c,goal)
      r.rotate('radius'+j,0,0,44)
      r.rotate('hand'+j,-8)
    }
    r.forward()
    if(this.floor){
      const secure=this.localDir.z<=.12?1:smooth(1.012,.798,this.elapsed)
      this.floor.limits(r,secure)
      this.floor.project(r,w,blend,floorBlend,this.fall&&(this.localDir.z<=.12||this.elapsed<.95),reference)
      // A second ankle clamp is needed after the knee solution. Foot
      // rotation changes the supporting point, often onto the hallux.
      // Settle that point even before the hips reach the floor.
      if(this.fall){
        this.floor.limits(r,secure)
        this.floor.settle(r,blend)
      }
      return
    }
    // Fallback for the skeleton-only lab.
    let lift=0
    for(const [name,n] of Object.entries(pts))lift=Math.max(lift,n.radius-r.pos[name].y)
    r.offset.pelvis.y+=Math.min(lift,.029)*blend
    r.forward()
  }
}
