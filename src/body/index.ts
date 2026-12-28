import type { BodyState, Ctx, Module, Wound } from '../core/contracts'
import { Rig, key, ids, v, clamp, type Triple } from './rig'
import { Locomotion, arms, spine } from './locomotion'
import { Dynamics } from './dynamics'
import { Space, skinMesh } from './space'
import { Floor } from './floor'
import { Posture } from './posture'
import { Balance } from './ragdoll'
import { Feeding } from './feeding'
import { Portion } from './portion'
import { Seat } from './seat'
import { Organs, viscera } from './organs'
import { Tissue } from './tissue'
import { Surgery } from './cuts'
import { articulate, Reflex, SectionPose } from './pose'

export class Body {
  readonly ctx:Ctx
  readonly rig=new Rig()
  readonly state:BodyState={
    mode:'stand',movable:[],detached:[],origin:[0,0,0],heading:0,destination:null,speed:0,gaitPhase:0,boneMatrices:this.rig.matrices,
    muscleActivation:new Float32Array(8192),muscleLength:new Float32Array(8192).fill(1),
    jointAngles:this.rig.angles,jointTorques:{},grfL:[0,0,0],grfR:[0,0,0],com:[0,0,0],jawOpen:0,swallow:0
  }
  readonly wounds:Wound[]=[]
  readonly space:Space
  walk=new Locomotion()
  dynamics=new Dynamics()
  posture=new Posture()
  balance=new Balance()
  feeding=new Feeding()
  reflex=new Reflex()
  section=new SectionPose()
  portion?:Portion
  seat?:Seat
  organs?:Organs
  tissue=new Tissue()
  surgery:Surgery
  readonly pose=new Map<string,Triple>()
  readonly off:(()=>void)[]=[]
  private approachingUntil=0
  pending=0;paused=false
  look:Triple|null=null
  constructor(ctx:Ctx){
    this.ctx=ctx
    this.surgery=new Surgery(ctx,this.wounds,()=>this.organs?.restore())
    this.space=new Space(ctx,this.rig)
    const begin=(food:string,liquid=false)=>{
      if(!this.portion&&typeof window!=='undefined')this.portion=new Portion(ctx)
      const standing=(this.state.mode==='stand'||this.state.mode==='eat')&&
        !this.posture.sit&&!this.posture.lie&&!this.balance.active&&!this.walk.activity
      this.walk.command('eat')
      this.state.mode='eat'
      this.pose.clear()
      this.feeding.start(food,liquid,standing?this.walk:undefined)
      ctx.scene.userData.mealTable=standing?this.feeding.tableTop:undefined
    }
    const stopMeal=()=>{
      delete ctx.scene.userData.mealTable
      delete ctx.scene.userData.mealGaze
      this.feeding.reset()
      this.portion?.update(this.feeding)
    }
    const expose=()=>this.organs?.expose(this.wounds,name=>this.surgery.opening(name))
    this.off.push(
      ctx.onCmd('eat',c=>begin(c.food)),
      ctx.onCmd('drink',c=>begin(c.fluid,true)),
      ctx.onCmd('preset',c=>{this.approachingUntil=c.name==='openchest'?performance.now()+180:0}),
      ctx.onCmd('section',c=>{this.section.active=!!c.plane;this.section.photo=!!c.photo}),
      ctx.onCmd('grab',c=>{
        if(c.to&&!c.to.every(Number.isFinite)||c.at&&!c.at.every(Number.isFinite))return
        if(!this.surgery.grab(c,this.rig))this.organs?.grab(c.id,c.to,c.action,c.at,this.rig,n=>this.surgery.opening(n))
        this.inventory()
      }),
      ctx.onCmd('stimulus',c=>{if(c.kind==='knee_jerk')this.reflex.tap(this.rig,c.at,c.intensity)}),
      ctx.on('wound',expose),
      ctx.on('woundChanged',expose),
      ctx.on('healed',()=>{this.organs?.reset();this.inventory()}),
      ctx.on('swallow',()=>{this.feeding.sinceSwallow=0}),
      ctx.onCmd('motion',c=>{
        if(c.mode==='eat'){begin('apple');return}
        this.pose.clear()
        this.state.mode=c.mode
        this.walk.command(c.mode,c.speed,c.incline,c.heading,c.destination,c.treadmill)
        this.state.destination=this.walk.destination?.toArray()??null
        if(this.feeding.food)stopMeal()
        if(c.mode==='ragdoll')this.balance.push(this.rig,this.walk,[0,1.3,0],[7,0,-23],true)
        else if(this.balance.active){this.balance.manual=false;this.balance.elapsed=Math.max(this.balance.elapsed,1.03)}
      }),
      ctx.onCmd('push',c=>{
        if(!c.at.every(Number.isFinite)||!c.impulse.every(Number.isFinite))return
        if(this.feeding.food){stopMeal();this.state.mode='stand'}
        this.balance.push(this.rig,this.walk,c.at,c.impulse)
        if(this.balance.fall){this.state.mode='ragdoll';this.walk.command('stand')}
      }),
      ctx.onCmd('joint',c=>{
        const n=key(c.joint)
        if(ids[n]===undefined||!c.angles.every(Number.isFinite))return
        if(this.feeding.food)stopMeal()
        this.state.mode='pose'
        this.walk.command('pose')
        this.pose.set(n,c.angles)
      }),
      ctx.onCmd('look',c=>{if(!c.at||c.at.every(Number.isFinite))this.look=c.at}),
      ctx.onCmd('reset',()=>{
        this.approachingUntil=0
        this.pose.clear(); this.paused=false;this.state.mode='stand';this.look=null
        this.walk=new Locomotion();this.state.origin=[0,0,0];this.state.heading=0;this.state.destination=null
        this.dynamics.init=true;this.pending=0
        this.posture=new Posture();this.balance.stop();this.reflex=new Reflex();this.section=new SectionPose()
        stopMeal()
        this.organs?.reset()
        this.rig.reset();this.rig.forward();this.rig.bake()
      }),
      ctx.onCmd('pause',c=>{this.paused=c.on})
    )
  }
  private inventory(){
    const {movable,detached}=this.state
    if(!movable||!detached)return
    movable.length=detached.length=0
    const held:number[]=this.ctx.scene.userData.heldIds??=[]
    held.length=0
    this.organs?.list(movable,detached,held)
    const heart=this.organs?.cages.heart
    this.surgery.heart(heart)
    this.tissue.heartLift=heart&&(heart.detached||heart.returning)?
      heart.origin.clone().applyMatrix4(heart.affine).distanceTo(heart.origin):0
    this.surgery.list(movable,detached)
  }
  restToWorld=(p:Triple,id?:number)=>this.space.transform(p,id)
  worldToRest=(p:Triple,id?:number)=>this.space.transform(p,id,true)
  step(dt:number){
    const {ctx,rig:r,state:s,walk:w,dynamics:d}=this
    const a=ctx.services.anatomy
    if(a&&a!==d.anatomy){
      d.attach(a,s)
      this.organs=new Organs(a)
    }
    const ph=ctx.services.physio?.state
    const inhale=ph?clamp((ph.lungs.volumeMl-2400)/500,-.18,2.1):0
    w.tick(dt,ctx,s,!!(this.posture.lie||this.posture.sit||this.balance.fall))
    r.reset()
    w.body(r)
    spine(r,w,inhale)
    viscera(r,ph,inhale)
    this.organs?.vascular(dt,r,ph)
    arms(r,w,inhale)
    this.posture.tick(dt,r,w,s,inhale)
    if(this.look){
      r.forward()
      const dir=v().fromArray(this.look).sub(w.origin).sub(r.pos.head).applyQuaternion(w.frame.clone().invert())
      const yaw=clamp(Math.atan2(dir.x,dir.z)*180/Math.PI,-63,63)
      const nod=clamp(-Math.atan2(dir.y,Math.hypot(dir.x,dir.z))*180/Math.PI,-36,42)
      for(let i=1;i<=7;i++)r.rotate('C'+i,nod*.11,0,i===1?yaw*.47:yaw*.08)
      r.rotate('head',nod*.23,0,yaw*.05)
    }
    this.feeding.tick(dt,r,w,s,ctx,this.surgery.chestBrace)
    this.feeding.prop.add(w.origin)
    r.offset.pelvis.add(w.origin)
    this.section.apply(r,w,dt,s.mode==='stand'&&!w.activity&&!this.posture.sit&&!this.posture.lie&&!this.balance.active)
    if(this.pose.size)articulate(r,s,this.pose)
    this.reflex.step(r,dt*clamp(ph?.timeScale??1))
    r.forward()
    if((this.balance.active||this.posture.lie)&&!this.balance.floor){
      const skin=skinMesh(ctx)
      if(skin)this.balance.floor=new Floor(skin.geometry)
    }
    this.balance.solve(dt,r,w,s)
    const display=this.section.visible
    w.origin.clone().multiplyScalar(display).toArray(s.origin!)
    s.heading=display===1?w.heading:(((w.heading+180)%360+360)%360-180)*display
    if(w.destination)w.destination.toArray(s.destination??=[0,0,0])
    else s.destination=null
    r.bake()
    this.organs?.step(dt,r)
    this.inventory()
    d.step(dt,r,w,s,inhale,this.posture.lie>0||this.balance.fall,this.balance.floor?.skin,this.posture.sit)
    if(this.balance.active&&this.balance.fall&&!this.balance.recovery.active){
      s.grfL[1]=clamp(this.balance.contact.L,0,3000)
      s.grfR[1]=clamp(this.balance.contact.R,0,3000)
    }
  }
  update(dt:number){
    // The skin, skeleton and static atlas can prepare the first incision
    // as soon as they arrive, even if muscle projection is still loading.
    if(!this.portion&&this.ctx.scene.userData.tissueWarm?.first){
      this.portion=new Portion(this.ctx)
      this.portion.prepare(this.ctx.scene.userData.tissueWarm)
    }
    const approaching=!this.wounds.length&&this.approachingUntil>0&&performance.now()<this.approachingUntil
    this.surgery.idle(approaching)
    this.tissue.idle(this.ctx,this.state,approaching)
    if(this.paused||!Number.isFinite(dt))return
    const fixed=1/120
    this.pending+=clamp(dt,0,.1)
    const moved=this.pending>=fixed-1e-9
    while(this.pending>=fixed-1e-9){
      this.step(fixed)
      this.pending-=fixed
    }
    this.feeding.publish(this.ctx)
    if(!this.seat&&this.state.mode==='sit'&&typeof window!=='undefined')this.seat=new Seat(this.ctx)
    this.seat?.update(this.posture,this.walk.heading,this.state.mode,dt,this.walk.origin)
    this.portion?.update(this.feeding)
    this.organs?.restore()
    this.tissue.update(this.ctx,dt,this.state,moved)
    this.surgery.outflows?.update(this.tissue.heartLift)
    this.organs?.contact()
    this.surgery.update(this.rig,dt)
  }
  dispose(){this.tissue.dispose();delete this.ctx.scene.userData.mealTable;delete this.ctx.scene.userData.mealGaze;delete this.ctx.scene.userData.heldIds;this.organs?.reset();for(const fn of this.off)fn();this.portion?.dispose();this.seat?.dispose();this.surgery.dispose()}
}

let current:Body|undefined
const mod:Module={
  id:'body',
  async init(ctx){
    current?.dispose()
    current=new Body(ctx)
    ctx.provide('body',{state:current.state,wounds:current.wounds,restToWorld:current.restToWorld,...{worldToRest:current.worldToRest}})
    // The initial skin view only consumes the pose palette. Fetch the SIMD
    // projector concurrently, with local fibre strain available meanwhile.
    void current.tissue.load(ctx)
  },
  update(dt){current?.update(dt)},
  dispose(){current?.dispose();current=undefined}
}
export default mod
