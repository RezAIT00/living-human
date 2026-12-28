import { Matrix4, Vector3 } from 'three/webgpu'
import type { Services, Wound } from '../core/contracts'
import type { ModelState } from '../physio/fields'
import { bind, clamp, ids, Rig, rot, sides, sign, smooth, v, Y, Z, type Triple } from './rig'
import { gravity } from './dynamics'
import { organ } from './space'
import { Passage,type Opening } from './passage'
import { Attachments, member, suspension } from './attachments'

// Attachment zones in the local bounding box (-1..1). The tetrahedra are
// reduced proxies, not measured material constants or a volumetric FEM mesh.
// Keys: anatomical support, direction to support, stiffness (N/m), density
// (kg per litre), fallback mass (kg) where atlas volumes describe shells.
type Support=[string,Triple,number,number,number]
const supports:Record<string,Support>={
  heart:['great vessels / pericardium',[0,1,-.5],440,1.05,.34],
  lung_R:['right pulmonary hilum',[1,.3,-.3],190,.30,.52],
  lung_L:['left pulmonary hilum',[-1,.3,-.3],190,.30,.48],
  liver:['coronary and falciform ligaments',[.4,.95,-.5],530,1.05,1.5],
  stomach:['oesophageal junction / gastrosplenic ligament',[.35,.7,-.5],140,1,.41],
  spleen:['splenorenal ligament',[-.8,0,-.55],175,1.05,.14],
  pancreas:['posterior abdominal wall',[0,0,-1],305,1.04,.09],
  bowel:['root of mesentery',[0,.35,-1],84,1,.68],
  colon:['mesocolon',[0,.1,-1],134,1,.43],
  kidney_L:['renal hilum / fascia',[-1,.1,0],242,1.05,.15],
  kidney_R:['renal hilum / fascia',[1,.1,0],242,1.05,.15],
  bladder:['bladder neck / pelvic floor',[0,-1,0],120,1,.12]
}
// Match the bed names and nominal flow weights from physio/vascular.ts.
// The liver also receives the downstream gut outflow. This is vascular
// filling only and never feeds back into cardiac output or gas exchange.
const supply:Record<string,[string,number]>={
  heart:['heart',245],lung_R:['lung',5100],lung_L:['lung',5100],
  liver:['liver',280],stomach:['foregut',360],spleen:['foregut',360],
  pancreas:['foregut',360],bowel:['midgut',535],colon:['hindgut',145],
  kidney_L:['left_kidney',520],kidney_R:['right_kidney',520],bladder:['other',350]
}
const mat=(a:Vector3[])=>new Matrix4().makeBasis(v().subVectors(a[1],a[0]),v().subVectors(a[2],a[0]),v().subVectors(a[3],a[0])).setPosition(a[0])
const tetra=(a:Vector3[])=>v().subVectors(a[1],a[0]).dot(v().subVectors(a[2],a[0]).cross(v().subVectors(a[3],a[0])))
const sum=(a:Vector3[])=>a.reduce((p,x)=>p.add(x),v()).multiplyScalar(.25)
const edgePairs=[[0,1],[1,2],[2,3],[3,0],[0,2],[1,3]]

export class Cage{
  rest:Vector3[]
  points:Vector3[]; prev:Vector3[]; speed:Vector3[]
  volume:number;inv:Matrix4;weight:number;stiff:number
  grip:Vector3|null=null
  // An attached point remembers where the forceps touched the moving surface.
  anchor=v()
  parked:Vector3|null=null
  detached=false;returning=false;open=false
  since=0;startOffset=v()
  severed=0;perfusion=1;filling=1
  passage?:Passage;opening?:Opening
  releaseTime=0
  affine=new Matrix4()
  readonly touch:number[]=[1,1,1,1]
  private frame?:Matrix4
  private gravityLocal=v()
  private inverse=new Matrix4()
  private floor=v() 
  attached:number[]
  lambda=new Float64Array(6)
  intensity=0; active=0; drift=0
  constructor(readonly name:string,readonly origin:Vector3,readonly size:Vector3,ml:number){
    const [,zone,k,density,m]=supports[name]
    const mass=clamp(ml*.001*density,m*.75,m*1.35)
    this.weight=4/mass;this.stiff=k
    const support=v().fromArray(zone)
    this.rest=[v(1,1,1),v(1,-1,-1),v(-1,1,-1),v(-1,-1,1)].map(p=>p.multiply(size).add(origin))
    this.attached=this.rest.map(p=>clamp((p.clone().sub(origin).divide(size).dot(support)+1)/2,.06,1))
    this.points=this.rest.map(p=>p.clone())
    this.prev=this.rest.map(p=>p.clone())
    this.speed=this.rest.map(()=>v())
    this.inv=mat(this.rest).invert()
    this.volume=tetra(this.rest)
    this.anchor.copy(origin)
  }
  hold(at:Vector3){
    this.anchor.copy(at)
    const d=v()
    for(let i=0;i<4;i++){
      const r=d.subVectors(this.rest[i],at).divide(this.size).length()
      this.touch[i]=.4+.6*Math.exp(-.59*r*r)
    }
  }
  start(dt:number,pose:Matrix4){
    this.lambda.fill(0)
    const free=this.detached||this.returning,inv=this.inverse.copy(pose).invert()
    if(free&&this.frame){
      // The cage normally lives in the trunk frame. Once disconnected,
      // carry its inertia in the room while breathing/heart motion continues.
      const delta=inv.clone().multiply(this.frame)
      for(let i=0;i<4;i++){
        this.points[i].applyMatrix4(delta)
        const u=this.speed[i],speed=u.length()
        u.transformDirection(delta).multiplyScalar(speed)
      }
    }
    if(free)(this.frame??=new Matrix4()).copy(pose)
    else this.frame=undefined
    const gravityLocal=this.gravityLocal.set(0,-1,0).transformDirection(inv).multiplyScalar(gravity)
    this.since+=dt
    this.releaseTime=Math.max(0,this.releaseTime-dt)
    const goal=this.returning?v():this.grip?this.grip.clone().applyMatrix4(inv).sub(this.anchor):
      this.parked?this.parked.clone().applyMatrix4(inv).sub(this.origin):null
    if(goal&&free&&!this.grip){
      // Clear the rim before moving laterally, reversing the path when
      // replacing the organ. The compliant body trails the hand.
      const t=clamp(this.since/(this.opening?.74:.57)),u=this.returning?smooth(0,.8,t):smooth(.20,1,t)
      const z=this.returning?smooth(0,1,t):smooth(0,.80,t)
      goal.x=this.startOffset.x*(1-u)+goal.x*u
      goal.y=this.startOffset.y*(1-u)+goal.y*u
      goal.z=this.startOffset.z*(1-z)+goal.z*z
      if(this.opening){
        const o=this.opening.center
        const enter=smooth(0,this.returning?.25:.24,t),leave=smooth(this.returning?.65:.67,1,t)
        const f=enter*(1-leave)
        goal.x+=(o.x-this.origin.x-goal.x)*f
        goal.y+=(o.y-this.origin.y-goal.y)*f
      }
    }
    if(goal)goal.clampLength(0,free?4:.126)
    const stiffness=this.stiff*(1-.65*this.severed)*(.94+.06*this.perfusion)
    const weight=this.weight
    const drag=free&&!goal?1.4:free?Math.min(66,Math.sqrt(weight*205)*1.33):Math.min(28,5+Math.sqrt(this.weight*stiffness)*.23)
    const center=sum(this.points)
    const drive=goal?.clone().add(this.origin).sub(center).clampLength(0,free?.16:.126)
    for(let i=0;i<4;i++){
      const p=this.points[i],u=this.speed[i],x=this.rest[i]
      this.prev[i].copy(p)
      u.multiplyScalar(Math.exp(-dt*drag)).addScaledVector(gravityLocal,dt*(goal&&free?.22:1))
      p.addScaledVector(u,dt)
      if(!free){
        const rate=stiffness*weight*dt*dt*(.25+1.6*this.attached[i]**2)
        p.lerp(x,rate/(1+rate))
      }
      if(goal&&drive){
        const grip=this.grip&&!this.returning?this.touch[i]:.85
        const hold=dt*dt*weight*(free?235:590)*(free?grip:grip*(1.25-.77*this.attached[i]))
        const target=free?center.clone().add(drive).add(x).sub(this.origin):x.clone().add(goal)
        p.lerp(target,hold/(1+hold))
      }
    }
  }
  ground(pose:Matrix4){
    if(!this.detached||this.grip||this.parked)return
    const n=this.gravityLocal
    let low=Infinity
    for(const p of this.points)low=Math.min(low,this.floor.copy(p).applyMatrix4(pose).y)
    if(low<0)for(let i=0;i<4;i++){
      this.points[i].addScaledVector(n,low/gravity)
      this.prev[i].lerp(this.points[i],.48)
    }
  }
  project(dt:number){
    const pts=this.points
    const w=this.weight,alpha=1/(this.stiff*(this.detached||this.returning?3.7:2.2)*dt*dt)
    const dir=v()
    // XPBD compliant edge stretch. Lambda persists through each substep.
    for(let n=0;n<6;n++){
      const [i,j]=edgePairs[n]
      dir.subVectors(pts[i],pts[j])
      const len=dir.length()
      const c=len-this.rest[i].distanceTo(this.rest[j])
      const dl=(-c-alpha*this.lambda[n])/(2*w+alpha)
      this.lambda[n]+=dl
      dir.multiplyScalar(w*dl/Math.max(len,1e-6))
      pts[i].add(dir);pts[j].sub(dir)
    }
    const [a,b,c,d]=pts
    const ab=v().subVectors(b,a),ac=v().subVectors(c,a),ad=v().subVectors(d,a)
    const gb=ac.clone().cross(ad),gc=ad.clone().cross(ab),gd=ab.clone().cross(ac)
    const ga=v().sub(gb).sub(gc).sub(gd)
    const correction=(this.volume-ab.dot(gb))/(ga.lengthSq()+gb.lengthSq()+gc.lengthSq()+gd.lengthSq()+1e-18)
    a.addScaledVector(ga,correction);b.addScaledVector(gb,correction);c.addScaledVector(gc,correction);d.addScaledVector(gd,correction)
  }
  finish(dt:number,r:Rig){
    const volume=tetra(this.points)
    if(!Number.isFinite(volume)||volume/this.volume<.25||volume/this.volume>3){
      this.reset();return
    }
    for(let i=0;i<4;i++)this.speed[i].subVectors(this.points[i],this.prev[i]).divideScalar(dt).clampLength(0,2)
    this.drift=Math.abs(volume/this.volume-1)
    // Project the affine map onto SL(3) about the cage centre. This keeps
    // tissue volume invariant under shear, distinct from the physiological
    // expansion of lung or gastric content in the parent transform.
    const p=this.points.map((pt,i)=>this.rest[i].clone().lerp(pt,this.intensity))
    const center=sum(p),scale=Math.cbrt(this.volume/tetra(p))
    if(!Number.isFinite(scale)||scale<.4||scale>1.8)return
    for(const point of p)point.sub(center).multiplyScalar(scale).add(center)
    this.affine.copy(mat(p)).multiply(this.inv)
    r.mat[this.name].multiply(this.affine).toArray(r.matrices,ids[this.name]*16)
  }
  reset(){
    for(let i=0;i<4;i++){
      this.points[i].copy(this.rest[i]);this.speed[i].setScalar(0)
    }
    this.active=0;this.grip=null;this.intensity=0
    this.passage?.restore();this.releaseTime=0;this.opening=undefined;this.affine.identity()
    this.parked=null;this.frame=undefined;this.severed=0;this.open=false;this.perfusion=this.filling=1
    this.detached=this.returning=false;this.anchor.copy(this.origin);this.touch.fill(1)
  }
}

function collide(a:Cage,b:Cage){
  // Ellipsoid support along the line of centres, capped at the separation of
  // the registered anatomy so that the nested rest shapes never repel.
  const delta=sum(a.points).sub(b.intensity?sum(b.points):b.origin),dist=delta.length()
  if(dist<1e-7)return
  delta.divideScalar(dist)
  const span=(r:Vector3)=>1/delta.clone().divide(r).length()
  const gap=Math.min(.96*a.origin.distanceTo(b.origin),.8*(span(a.size)+span(b.size)))
  if(dist>=gap)return
  const weightB=b.intensity?b.weight:0
  delta.multiplyScalar((gap-dist)/(a.weight+weightB))
  for(let i=0;i<4;i++){
    a.points[i].addScaledVector(delta,a.weight)
    if(weightB)b.points[i].addScaledVector(delta,-weightB)
  }
}

export class Organs{
  cages:Record<string,Cage>={}
  private readonly links:Attachments
  readonly members=new Map<string,number[]>()
  constructor(readonly anatomy:Services['anatomy']){
    this.links=new Attachments(anatomy)
    for(const name of Object.keys(supports)){
      const records=anatomy.atlas.structures.filter(s=>organ(s)===name)
      if(!records.length)continue
      this.members.set(name,anatomy.atlas.structures.filter(s=>member(s)===name).map(s=>s.id))
      const lo=v(10,10,10),hi=v(-10,-10,-10)
      let ml=0
      for(const rec of records){
        lo.min(v().fromArray(rec.bbox));hi.max(v().fromArray(rec.bbox,3))
        if(!rec.parent)ml+=rec.volumeMl??0
      }
      const size=hi.clone().sub(lo).multiplyScalar(.5).max(v(.018,.018,.018))
      this.cages[name]=new Cage(name,lo.lerp(hi,.5),size,ml)
    }
  }
  grab(id:number,to:Triple|null,action?:'detach'|'replace',at?:Triple,r?:Rig,opening?:(name:string)=>Opening|undefined){
    const rec=this.anatomy.byId(id)
    if(!rec)return false
    const c=this.cages[member(rec)]
    if(!c)return false
    const pose=r?.mat[c.name]??new Matrix4()
    c.opening=opening?.(c.name)
    if(c.opening)c.passage??=new Passage(this.anatomy,this.members.get(c.name)!)
    if(action==='replace'){
      if(!c.detached)return false
      c.startOffset.copy(sum(c.points)).sub(c.origin);c.since=0
      c.returning=true;c.detached=false;c.parked=c.grip=null
    }else if(action==='detach'){
      if(c.detached)return false
      this.links.release(c.name)
      c.startOffset.copy(sum(c.points)).sub(c.origin);c.since=0
      c.detached=true;c.returning=false;c.grip=null;c.intensity=1
      // A click lifts into a stable inspection pose. An explicit drag
      // overrides it, after which letting go releases the body to gravity.
      const side=c.origin.x>=0?1:-1
      const lift=v(side*(.13+c.size.x*.45),.073,.204+c.size.z*.61)
      c.parked=to?v().fromArray(to):c.origin.clone().add(lift).applyMatrix4(pose)
      c.hold(c.origin)
    }else{
      if(to&&(!c.grip||at)){
        if(at)c.hold(v().fromArray(at).applyMatrix4(pose.clone().invert()))
        else c.hold(c.origin)
        c.parked=null
      }
      c.grip=to&&to.every(Number.isFinite)?v().fromArray(to):null
    }
    c.releaseTime=.72
    c.active=Math.max(c.active,1)
    return true
  }
  list(movable:number[],detached:number[],held?:number[]){
    for(const [name,ids] of this.members){
      const c=this.cages[name]
      if(c.grip||c.returning||c.releaseTime>0||c.active>0&&c.active<Infinity)held?.push(...ids)
      if(c.detached||c.returning)detached.push(...ids)
      else if(!c.returning)movable.push(...ids)
    }
  }
  expose(wounds:Wound[],opening?:(name:string)=>Opening|undefined){
    for(const c of Object.values(this.cages)){
      // Retractor changes can arrive halfway through a forceps drag.
      if(c.passage&&opening)c.opening=opening(c.name)
      const cut=wounds.some(w=>w.depthM>.013&&w.open>0&&w.path.some(pt=>{
        const d=v().fromArray(pt).sub(c.origin)
        return Math.abs(d.x)<c.size.x+.046&&Math.abs(d.y)<c.size.y+.052&&Math.abs(d.z)<c.size.z+w.depthM+.04
      }))
      c.open=cut
      let severed=0
      for(const w of wounds){
        const entry=w as Wound&{target?:number,closed?:boolean}
        if(entry.closed)continue
        const target=entry.target?this.anatomy.byId(entry.target):undefined
        if(target&&suspension(target)===c.name)severed+=clamp(w.depthM/.008)
        for(const id of w.vessels){
          const vessel=this.anatomy.byId(id)
          if(vessel&&suspension(vessel)===c.name)severed+=.33
        }
      }
      c.severed=clamp(severed)
      c.active=cut||severed?Infinity:c.grip?1:c.intensity?.48:0
    }
  }
  vascular(dt:number,r:Rig,ph?:ModelState){
    // A small, delayed filling response around the baseline (at most
    // 1.05% volume change). Keep this separate from XPBD material drift,
    // respiratory excursion and the contraction of individual chambers.
    const beds=ph?.organs
    if(!beds)return
    const fast=1-Math.exp(-dt/.8),slow=1-Math.exp(-dt/1.35)
    for(const c of Object.values(this.cages)){
      const [name,reference]=supply[c.name],bed=beds[name]
      if(!bed)continue
      const flow=bed.flowMlMin
      const portal=c.name==='liver'?beds.gut?.flowMlMin:undefined
      const ratio=flow===undefined?bed.perfusion:(flow+(portal??0))/(reference+(portal===undefined?0:1040))
      c.perfusion+=((c.detached?0:clamp(bed.perfusion,0,1.6))-c.perfusion)*fast
      c.filling+=((c.detached?0:clamp(ratio,0,2))-c.filling)*slow
      if(name!=='heart')r.scale[c.name].multiplyScalar(Math.cbrt(1+.0105*(c.filling-1)))
    }
  }
  step(dt:number,r:Rig){
    const active:Cage[]=[]
    for(const c of Object.values(this.cages)){
      c.active=Math.max(0,c.active-dt)
      c.intensity=clamp(c.intensity+(c.grip||c.active||c.detached||c.returning?4:-2.6)*dt)
      if(c.intensity){
        active.push(c)
        c.start(dt,r.mat[c.name])
      }
    }
    if(!active.length)return
    for(let it=0;it<6;it++){
      for(let i=0;i<active.length;i++){
        if(it%2===0&&!active[i].detached&&!active[i].returning){
          for(let j=i+1;j<active.length;j++)if(!active[j].detached&&!active[j].returning)collide(active[i],active[j])
          for(const c of Object.values(this.cages))if(!c.intensity)collide(active[i],c)
        }
        active[i].project(dt)
      }
    }
    for(const c of active){
      c.ground(r.mat[c.name])
      // Bring the feet of the suspension back into register before
      // reattaching their vessels. Returning pieces cannot be dragged.
      if(c.returning&&c.since>.57&&sum(c.points).distanceTo(c.origin)<.012){
        this.links.restore(c.name)
        c.returning=false;c.severed=0;c.active=c.open?Infinity:1
      }
      c.finish(dt,r)
    }
  }
  restore(){
    for(const c of Object.values(this.cages))c.passage?.restore()
  }
  contact(){
    for(const c of Object.values(this.cages)){
      if(!c.opening||!c.passage||!c.intensity)continue
      const through=c.detached||c.returning
      if(!through&&!c.grip&&!c.releaseTime)continue
      const dz=c.origin.clone().applyMatrix4(c.affine).z-c.origin.z
      const weight=through?smooth(.003,.025,dz):smooth(.001,.014,dz)
      c.passage.apply(c.affine,c.opening,through,weight,c.origin,c.size)
    }
  }
  reset(){this.links.reset();for(const c of Object.values(this.cages))c.reset()}
}

export function viscera(r:Rig,ph:ModelState|undefined,breath:number){
  if(!ph)return
  const h=ph.heart
  const eject=clamp(1-(h.vLV+h.vRV)/(2*Math.max(80,h.strokeVolumeMl/Math.max(.25,h.ejectionFraction))),0,.8)
  const torsion=h.tension?3.5*clamp(h.tension.septum):5*eject
  r.local.heart.copy(rot(Y,torsion)).multiply(rot(Z,-torsion*.6))
  r.scale.heart.set(1-eject*.088,1-eject*.14,1-eject*.105)
  r.offset.heart.set(-.002*eject,-.004*breath+.002*eject,.003*eject+.001*breath)
  for(const side of sides){
    const n='lung_'+side
    r.scale[n].set(1+.023*breath,1+.059*breath,1+.041*breath)
    r.offset[n].set(sign(side)*.00155*breath,-.0069*breath,.0023*breath)
    r.offset['kidney_'+side].y-=.004*breath
  }
  // The diaphragmatic surface of the liver follows the dome. A smaller
  // excursion here drives segment II through the diaphragm on inspiration.
  r.offset.liver.copy(r.offset.diaphragm)
  for(const n of ['spleen','stomach','pancreas'])r.offset[n].set(0,-.007*breath,.0018*breath)
  const expansion=clamp(ph.gut.stomachMl/1100,0,.9)
  r.scale.stomach.set(1+expansion*.26,1+expansion*.18,1+expansion*.37)
  r.offset.stomach.z+=expansion*.008
  for(const b of ph.gut.boluses){
    if(!['jejunum','ileum','duodenum','colon'].includes(b.stage))continue
    const n=b.stage==='colon'?'colon':'bowel'
    r.offset[n].x+=.0017*Math.sin(b.s*24)
    r.offset[n].z+=.001*Math.cos(b.s*24)
  }
}
