import { complete } from './prepare'
import { Box3, BufferGeometry, DoubleSide, Ray, SkinnedMesh } from 'three/webgpu'
import { MeshBVH } from 'three-mesh-bvh'
import type { Command, Ctx, Services, StructureRecord, TissueId, Wound } from '../core/contracts'
import { Path, regionSteps, SkinSurface, Split } from './incision'
import { Wall } from './wall'
import { Exposure } from './exposure'
import { Exclusions } from './exclude'
import { DeepSurface, type DeepEntry } from './deep'
import {Outflows} from './outflow'
import type { Cage } from './organs'
import {Scalp} from './scalp'
import { BoneOpening } from './saw'
import type { Rig } from './rig'
import { skinMesh } from './space'
import { clamp, mix, smooth, v, type Triple } from './rig'

export type Bleeder={p:Triple;id:number;mlMin:number;arterial:boolean;radius:number;depth:number}
type Incision={w:Wound;path:Path;wall?:Wall;split?:Split;closed:boolean;bleeders:Bleeder[];
  possible:Bleeder[];layers:Map<TissueId,number>;procedure?:Procedure;stage:number;branch?:number;support?:Exposure;scalp?:Scalp;bones?:BoneOpening;deep?:{mesh:DeepSurface,entry:DeepEntry}}
type Procedure=Extract<Command,{type:'procedure'}>['name']
type Plan={depth:number;paths:Triple[][];saw?:boolean}

// Staged paths are rest-space landmarks on this atlas. Depth and support
// parameters are visual model settings, not clinical instructions.
const plans:Record<Procedure,Plan>={
  // The front waistband rolls down to .915 while these procedures are open.
  laparotomy:{depth:.044,paths:[[[.001,1.222,.14],[.001,1.088,.14],[.006,1.047,.14],[.011,1.017,.14],[.006,.987,.14],[.001,.955,.135],[0,.936,.13]]]},
  // End just below the xiphoid (1.221 m) to leave the abdominal
  // viscera under their own wall throughout the chest opening.
  sternotomy:{depth:.038,saw:true,paths:[[[0,1.404,.097],[0,1.32,.145],[0,1.210,.155]]]},
  thoracotomy:{depth:.038,paths:[[[.012,1.238,.158],[.085,1.253,.123],[.142,1.254,.069],[.147,1.255,.038]]]},
  fasciotomy:{depth:.019,paths:[[[.108,.387,.053],[.114,.29,.038],[.105,.181,.029],[.092,.119,.015]]]},
  craniotomy:{depth:.019,saw:true,paths:[[[.074,1.600,.012],[.083,1.655,.022],[.062,1.695,-.012],[.052,1.700,-.050],[.072,1.665,-.082],[.081,1.610,-.075]]]},
  y_incision:{depth:.032,paths:[[[.145,1.399,.073],[.101,1.309,.142],[0,1.194,.15]],[[-.145,1.399,.073],[-.101,1.309,.142],[0,1.194,.15]],[[0,1.194,.15],[0,1.06,.148],[.007,.969,.13],[0,.936,.116]]]}
}

function meetsBox(rec:StructureRecord,area:Box3){
  const [a,b,c,d,e,f]=rec.bbox,min=area.min,max=area.max
  return d>=min.x&&a<=max.x&&e>=min.y&&b<=max.y&&f>=min.z&&c<=max.z
}

export function stopAtBone(path:Path,requested:number,saw:boolean,a:Services['anatomy'],throughFirst=false){
  complete(boneSteps(path,requested,saw,a,throughFirst))
}
function *boneSteps(path:Path,requested:number,saw:boolean,a:Services['anatomy'],throughFirst=false){
  path.saw=saw
  const area=path.box.clone().expandByScalar(requested)
  const count=Math.ceil(path.length/.00175)+1
  const limit=new Float32Array(count).fill(requested)
  const through=throughFirst?new Float32Array(count).fill(Math.min(requested,.012)):undefined
  const ray=new Ray(),points=path.points
  let hitBone=false
  for(const {chunk,geometry} of a.chunks){
    if(chunk.tissueClass!=='bone_cortical')continue
    if(!chunk.structures.some(id=>{const rec=a.byId(id);return rec&&meetsBox(rec,area)}))continue
    const nearby=yield* regionSteps(geometry,area)
    if(!nearby)continue
    yield
    const tree=new MeshBVH(nearby,{indirect:true,targetLeafSize:12})
    yield
    for(let i=0,j=1;i<count;i++){
      const u=i*path.length/(count-1)
      while(j+1<points.length&&points[j].u<u)j++
      const p=points[j-1],q=points[j],t=(u-p.u)/(q.u-p.u)
      ray.origin.lerpVectors(p.p,q.p,t)
      ray.direction.lerpVectors(p.n,q.n,t).normalize().negate()
      const hit=tree.raycastFirst(ray,DoubleSide,0,requested)
      if(hit&&hit.distance<=limit[i]){
        limit[i]=Math.min(limit[i],Math.max(.00035,hit.distance));hitBone=true
        if(through){
          // A planned bone opening ends at the back of the first shell.
          // A free saw stroke instead obeys the viewer's requested depth.
          const exit=tree.raycastFirst(ray,DoubleSide,hit.distance+.0005,requested)
          through[i]=Math.min(requested,exit?exit.distance+.0003:requested)
        }
      }
    }
  }
  if(hitBone)path.cortex=limit
  if(through&&hitBone)path.kerf=through
}

// Opening a body cavity does not continue the blade through its contents.
// Locate the lining along the same rays used for the wound wall. A planned
// saw window protects the vessels behind the first cortical surface.
function *cavitySteps(path:Path,depth:number,procedure:Procedure,a:Services['anatomy'],estimate?:(p:Triple,inward:Triple)=>number|null){
  const count=Math.ceil(path.length/.002)+1
  const limits=new Float32Array(count).fill(depth)
  const surfaces=new Set(['pleura','pericardium','parietal_peritoneum'])
  const ray=new Ray(),points=path.points
  for(const {chunk,geometry:g} of a.chunks){
    if(chunk.tissueClass!=='fascia')continue
    const ids=new Set(chunk.structures.filter(id=>surfaces.has(a.byId(id)?.key??'')))
    if(!ids.size)continue
    const nearby=yield* regionSteps(g,path.box.clone().expandByScalar(depth),ids)
    if(!nearby)continue
    yield
    const tree=new MeshBVH(nearby,{indirect:true,targetLeafSize:12})
    yield
    for(let i=0,j=1;i<count;i++){
      const u=i*path.length/(count-1)
      while(j+1<points.length&&points[j].u<u)j++
      const p=points[j-1],q=points[j],t=clamp((u-p.u)/(q.u-p.u))
      ray.origin.copy(p.p).lerp(q.p,t)
      ray.direction.copy(p.n).lerp(q.n,t).normalize().negate()
      const hit=tree.raycastFirst(ray,DoubleSide,0,limits[i])
      if(hit)limits[i]=Math.min(limits[i],hit.distance)
    }
  }
  if(estimate&&!plans[procedure].saw){
    for(let i=0,j=1;i<count;i++){
      const u=i*path.length/(count-1)
      while(j+1<points.length&&points[j].u<u)j++
      const p=points[j-1],q=points[j],t=clamp((u-p.u)/(q.u-p.u))
      const d=estimate(p.p.clone().lerp(q.p,t).toArray(),p.n.clone().lerp(q.n,t).normalize().negate().toArray())
      if(d!=null&&d>0)limits[i]=Math.min(limits[i],d)
    }
  }
  return (u:number)=>{
    const x=clamp(u/path.length)*(count-1),i=Math.min(count-2,Math.floor(x))
    const d=mix(limits[i],limits[i+1],x-i)
    return plans[procedure].saw?Math.min(d,path.boneAt(u)):d
  }
}

// Test the swept blade ribbon against the atlas centreline tubes, including
// their radii, instead of labelling every vessel in the bounding box as cut.
export function intersections(path:Path,depth:number,a:Services['anatomy'],limit?:(u:number)=>number){
  return complete(vesselSteps(path,depth,a,limit))
}
function *vesselSteps(path:Path,depth:number,a:Services['anatomy'],limit?:(u:number)=>number){
  const out:Bleeder[]=[]
  const area=path.box.clone().expandByScalar(depth+.013)
  for(const rec of a.atlas.structures){
    if((rec.tissue!=='artery'&&rec.tissue!=='vein')||!meetsBox(rec,area))continue
    const line=a.centerline(rec.key)
    if(!line)continue
    let best=Infinity,hit:Bleeder|undefined
    const {points:P,radii:R}=line
    const p=v(),last=v(),pt=v(),box=new Box3()
    for(let i=1;i<R.length;i++){
      if(!(i%32))yield
      last.fromArray(P,(i-1)*3);p.fromArray(P,i*3)
      box.makeEmpty().expandByPoint(last).expandByPoint(p)
      if(!box.intersectsBox(area))continue
      const samples=clamp(Math.ceil(last.distanceTo(p)/.00075),1,256)
      for(let j=0;j<=samples;j++){
        const t=j/samples
        pt.lerpVectors(last,p,t)
        if(!area.containsPoint(pt))continue
        const h=path.nearest(pt)
        const radius=Math.max(.00018,mix(R[i-1],R[i],t))
        const blade=Math.min(path.atDepth(h.u,depth),limit?.(h.u)??depth)
        const dist=Math.hypot(h.d,Math.max(0,-h.u,h.u-path.length),Math.max(0,-h.depth,h.depth-blade))
        if(dist>radius||dist>=best)continue
        best=dist
        hit={id:rec.id,p:pt.toArray(),mlMin:0,radius,arterial:rec.tissue==='artery',depth:Math.max(0,h.depth-radius)}
      }
    }
    if(hit)out.push(hit)
  }
  return out
}
function layers(path:Path,depth:number,a:Services['anatomy']|undefined,sample?: (p:Triple)=>TissueId|undefined,barrier?:(u:number)=>number){
  const result=new Map<TissueId,number>([['skin',0]])
  if(sample){
    let labelled=false
    const point=v()
    for(const {p,n,u} of path.points){
      const end=Math.min(path.atDepth(u,depth),barrier?.(u)??depth)
      for(let d=.00075;d<=end;d+=.001){
        const tissue=sample(point.copy(p).addScaledVector(n,-d).toArray())
        if(!tissue)continue
        labelled=true
        result.set(tissue,Math.min(result.get(tissue)??Infinity,d))
      }
    }
    if(labelled){
      if(path.cortex)result.set('bone_cortical',Math.min(...path.cortex))
      return new Map([...result.entries()].sort((a,b)=>a[1]-b[1]))
    }
  }
  if(depth>.0016)result.set('fat',.0016)
  const area=path.box.clone().expandByScalar(depth+.003)
  // A sample near the blade adds a layer. The renderer has a finer
  // label-volume lookup for each individual fragment on the wall.
  if(a)for(const {geometry:g,chunk} of a.chunks){
    const tissue=chunk.tissueClass
    if(!['fascia','muscle','bone_cortical','cartilage','tendon','ligament','lung','liver','small_bowel','stomach'].includes(tissue))continue
    if(!chunk.structures.some(id=>{const rec=a.byId(id);return rec&&meetsBox(rec,area)}))continue
    const P=g.attributes.restPosition??g.attributes.position,p=v()
    let min=Infinity
    for(let i=0;i<P.count;i++){
      p.fromBufferAttribute(P,i)
      if(!area.containsPoint(p))continue
      const h=path.nearest(p)
      if(h.u<0||h.u>path.length||Math.abs(h.d)>.0021||h.depth<0||h.depth>Math.min(path.atDepth(h.u,depth),barrier?.(h.u)??depth))continue
      min=Math.min(min,h.depth)
    }
    if(Number.isFinite(min))result.set(tissue,Math.max(Math.min(.00161,depth),Math.min(min,result.get(tissue)??Infinity)))
  }
  if(path.cortex)result.set('bone_cortical',Math.min(...path.cortex))
  return new Map([...result.entries()].sort((a,b)=>a[1]-b[1]))
}
function updateDepth(e:Incision,depth:number){
  const {w,bleeders}=e
  if(e.procedure){
    const p=plans[e.procedure]
    // Each branch of the Y starts separately. After the first pass
    // the full line remains open as the deeper layers are exposed.
    const branch=(e.branch??0)/p.paths.length
    e.path.advance((e.stage-.5*branch)/.15)
    Object.assign(w,{cutFraction:e.path.cutFraction})
  }
  w.depthM=depth
  w.layers=[...e.layers].filter(([,d])=>d<=depth).map(([t])=>t)
  bleeders.length=0
  for(const b of e.possible)if(b.depth<=depth&&(e.path.cutFraction===1||e.path.engaged(e.path.nearest(v().fromArray(b.p)).u)*depth>b.depth))bleeders.push(b)
  w.vessels=bleeders.map(b=>b.id)
}
function stagedDepth(depth:number,t:number){
  // Open superficial layers first. Keep one mesh and one injury identity
  // as the depth changes, so moving the slider cannot duplicate blood loss.
  if(t<=.12)return mix(.0005,.0016,smooth(0,.12,t))
  if(t<=.27)return mix(.0016,.0068,smooth(.12,.27,t))
  if(t<=.38)return mix(.0068,.011,smooth(.27,.38,t))
  return mix(.011,depth,smooth(.38,.63,t))
}
const retractAt=(t:number)=>.29*smooth(.08,.42,t)+.71*smooth(.45,.87,t)

// All inputs for the first midline opening are known when the skin and
// anatomy have arrived. Until commit nothing here changes a visible
// mesh, consumes a wound number, emits an injury or samples a live organ.
interface StagedChest{
  skin:SkinnedMesh
  source:BufferGeometry
  a:Services['anatomy']
  path?:Path
  limit?:(u:number)=>number
  possible?:Bleeder[]
  split?:Split
  wall?:Wall
  support?:Exposure
  bones?:BoneOpening
  pending?:Generator<void>
}

export class Surgery{
  private staged?:StagedChest
  private scheduled?:number
  private failed=false
  readonly timing={ready:false,peakMs:0,totalMs:0,slices:0}
  private *stage(c:StagedChest){
    const {skin,source,a}=c
    const {paths:[raw],depth}=plans.sternotomy
    const area=new Box3()
    for(const point of raw)area.expandByPoint(v().fromArray(point))
    // The prescribed incision projects every station along -Z. A face
    // wholly outside the sagittal strip cannot meet one of those rays.
    area.expandByVector(v(.001,.004,.141))
    const region=yield* regionSteps(source,area)
    yield
    const surface=new SkinSurface(source,undefined,region)
    yield
    const path=c.path=new Path(raw,surface,true,false)
    path.thorax=true
    yield
    yield* boneSteps(path,depth,true,a,true)
    c.limit=yield* cavitySteps(path,depth,'sternotomy',a)
    c.possible=yield* vesselSteps(path,depth,a,c.limit)
    const split=c.split=new Split(source,path,true)
    yield* split.prepare()
    yield
    const w:Wound={id:0,path:[],depthM:depth,layers:[],vessels:[],open:0,bleedMlMin:0}
    c.wall=new Wall(w,skin.skeleton,this.ctx.scene.userData.woundSkinHook)
    yield* c.wall.build(split,depth)
    if(a.excludeTriangles){
      this.masks??=new Exclusions(a)
      c.bones=new BoneOpening(this.ctx,this.masks,true,path,skin.skeleton,undefined,true)
      yield* c.bones.prepare()
    }
    c.support=new Exposure(true,path,a,true)
    yield* c.support.prepare()
  }
  // Keep even a late idle callback bounded. A real command can take over
  // the same iterator at any point without repeating completed work.
  pump(budget:number){
    const a=this.ctx.services.anatomy
    if(this.entries.length||this.failed||!a||!a.chunks.length||(a as {loading?:boolean}).loading)return
    this.initSkin()
    const skin=this.skin
    if(!skin||!this.original||skin.geometry!==this.original)return
    const start=performance.now()
    if(!this.staged){
      const s:StagedChest={a,skin,source:this.original}
      s.pending=this.stage(s)
      this.staged=s
    }
    const c=this.staged
    do{
      if(!c.pending||c.pending.next().done){
        c.pending=undefined
        this.timing.ready=true
        break
      }
    }while(performance.now()-start<budget)
    const ms=performance.now()-start
    this.timing.peakMs=Math.max(this.timing.peakMs,ms)
    this.timing.totalMs+=ms
    this.timing.slices++
    return this.timing.ready
  }
  idle(approaching=false){
    if(typeof window==='undefined'||this.staged&&!this.staged.pending||this.failed||
       this.entries.length)return
    this.ctx.scene.userData.chestPreparation=this.timing
    const a=this.ctx.services.anatomy
    if(!a||!a.chunks.length||(a as {loading?:boolean}).loading)return
    const advance=(budget:number)=>{
      try{
        this.pump(budget)
      }catch(e){
        this.discard()
        this.failed=true
        this.ctx.emit('error',{module:'body',message:'Early preparation of sternotomy stopped. '+String(e)})
      }
    }
    if(approaching)advance(2.5)
    if(this.scheduled!==undefined||this.timing.ready||this.failed)return
    const run=(time?:IdleDeadline)=>{
      this.scheduled=undefined
      if(!this.timing.ready)advance(time&&!time.didTimeout?Math.min(2,Math.max(1.15,time.timeRemaining()-.45)):1.15)
    }
    this.scheduled=window.requestIdleCallback?window.requestIdleCallback(run,{timeout:75}):window.setTimeout(run,0)
  }
  private discard(){
    const c=this.staged
    c?.split?.geometry?.dispose()
    c?.wall?.dispose()
    c?.bones?.dispose()
    this.staged=undefined
    this.timing.ready=false
  }
  private take(procedure?:Procedure){
    const c=this.staged
    if(!c)return
    if(procedure!=='sternotomy'||this.entries.length||this.skin!==c.skin||this.skin.geometry!==c.source||
       c.a!==this.ctx.services.anatomy||c.wall&&c.wall.hook!==this.ctx.scene.userData.woundSkinHook){
      this.discard()
      return
    }
    if(c.pending){
      try{complete(c.pending)}
      catch{
        // On an unexpected preparation failure use the ordinary live
        // projection so the operation can still be performed.
        this.failed=true
        this.discard()
        return
      }
    }
    this.staged=undefined
    this.timing.ready=false
    return c
  }
  private serial=0
  private masks?:Exclusions
  outflows?:Outflows
  private unavailable=false
  heart(c?:Cage){
    if(!c?.detached&&!c?.returning){
      this.outflows?.dispose()
      this.outflows=undefined;this.unavailable=false
      return
    }
    if(this.outflows||this.unavailable)return
    const a=this.ctx.services.anatomy
    this.initSkin()
    if(!a?.excludeTriangles||!this.skin)return
    try{
      this.masks??=new Exclusions(a)
      this.outflows=new Outflows(this.ctx,this.masks,this.skin.skeleton,c.passage)
    }catch(error){
      this.unavailable=true
      this.ctx.emit('error',{module:'body',message:'Great vessel section failed. '+String(error)})
    }
  }
  private exposed=new Map<number,DeepSurface>()
  private entries:Incision[]=[]
  private byProcedure=new Map<Procedure,Incision[]>()
  private skin?:SkinnedMesh
  private original?:BufferGeometry
  private clamped=new Set<number>()
  tool='orbit'
  private listeners:(()=>void)[]=[]
  private generation=0
  private waiting:{run:()=>void,key?:string}[]=[]
  constructor(readonly ctx:Ctx,readonly wounds:Wound[],private beforeEdit?:()=>void){
    const safe=(fn:()=>void)=>{
      try{this.beforeEdit?.();fn()}catch(e){ctx.emit('error',{module:'body',message:String(e)})}
    }
    // Streaming atlas builds publish structure metadata first. Both the
    // hidden cortex and the lining must exist before testing blade depth.
    // Keep event ordering and collapse consecutive updates to one slider.
    const ready=(run:()=>void,key?:string)=>{
      const a=ctx.services.anatomy as (Services['anatomy']&{loading?:boolean,loaded?:Promise<void>})|undefined
      if(!a?.loading||!a.loaded){safe(run);return}
      const last=this.waiting.at(-1)
      if(key&&last?.key===key){last.run=run;return}
      this.waiting.push({run,key})
      if(this.waiting.length!==1)return
      const token=this.generation
      void a.loaded.then(()=>{
        if(token!==this.generation)return
        for(const entry of this.waiting.splice(0)){
          if(token!==this.generation)break
          safe(entry.run)
        }
      },error=>{
        if(token!==this.generation)return
        this.waiting.length=0
        ctx.emit('error',{module:'body',message:'Incision unavailable while anatomy is missing. '+String(error)})
      })
    }
    this.listeners=[
      ctx.onCmd('tool',c=>{this.tool=c.tool}),
      ctx.onCmd('incise',c=>{
        const saw=this.tool==='saw'
        ready(()=>{
          const prior=this.entries.find(e=>e.w.id===c.wound)
          const target=c.target&&this.ctx.services.anatomy?.byId(c.target)
          if(prior)this.deepen(prior,c.depthM,saw,true)
          else if(target&&target.tissue!=='skin'&&target.system!=='integumentary')this.internal(c.path,c.depthM,saw,target)
          else this.incise(c.path,c.depthM,saw)
        })
      }),
      ctx.onCmd('procedure',c=>ready(()=>this.procedure(c.name,c.progress),c.name)),
      ctx.onCmd('retract',c=>ready(()=>this.retract(c.wound,c.open),'retract-'+c.wound)),
      ctx.onCmd('suture',c=>ready(()=>this.suture(c.wound))),
      ctx.onCmd('clamp',c=>ready(()=>{
        if(c.on)this.clamped.add(c.vessel);else this.clamped.delete(c.vessel)
        for(const e of this.entries)if(e.w.vessels.includes(c.vessel)){
          this.distribute(e)
          this.clips(e)
        }
      })),
      ctx.onCmd('heal',()=>this.heal()),
      ctx.onCmd('reset',()=>this.heal()),
      (ctx.on as (k:string,fn:(e:{wound:number;mlMin:number})=>void)=>()=>void)('bleed',e=>{
        const cut=this.entries.find(x=>x.w.id===e.wound)
        if(!cut||cut.closed)return
        cut.w.bleedMlMin=e.mlMin
        this.distribute(cut)
      })
    ]
  }
  private distribute(e:Incision){
    const factor=(b:Bleeder)=>this.clamped.has(b.id)?0:b.radius*b.radius*(b.arterial?3:1)
    const total=e.bleeders.reduce((w,b)=>w+factor(b),0)
    for(const b of e.bleeders)b.mlMin=total?.91*e.w.bleedMlMin*factor(b)/total:0
  }
  private clips(e:Incision){
    e.wall?.clampVessels(e.path,e.closed?[]:e.bleeders.filter(b=>this.clamped.has(b.id)))
  }
  private initSkin(){
    if(this.skin)return
    const skin=skinMesh(this.ctx)
    if(!skin)return
    this.skin=skin;this.original=skin.geometry
  }
  incise(raw:Triple[],depthM:number,saw=false,open=0,procedure?:Procedure,t=1){
    if(raw.length<2||!Number.isFinite(depthM)||depthM<=0)return
    this.initSkin()
    const depth=clamp(depthM,.00035,.14)
    const frontal=procedure==='sternotomy'||procedure==='laparotomy'||procedure==='y_incision'
    const area=new Box3()
    for(const p of raw)if(p.every(Number.isFinite))area.expandByPoint(v().fromArray(p))
    area.expandByVector(v(.061,.061,frontal?.141:.061))
    const prepared=this.take(procedure)
    const path=prepared?.path??new Path(raw,this.original&&new SkinSurface(this.original,area),frontal,!procedure)
    path.thorax=procedure==='sternotomy'
    path.lateralChest=procedure==='thoracotomy'
    path.cranium=procedure==='craniotomy'
    path.abdomen=procedure==='laparotomy'
    if(!procedure){
      const prior=this.entries.find(e=>!e.closed&&!e.procedure&&e.split&&
        Math.abs(e.path.length-path.length)<.14*e.path.length&&path.points.every(t=>e.path.nearest(t.p).distance<.0016))
      if(prior){this.deepen(prior,depth,saw);return prior}
    }
    const a=this.ctx.services.anatomy
    if(a&&!prepared)stopAtBone(path,depth,saw,a,!!procedure&&saw)
    const barrier=prepared?prepared.limit:a&&procedure&&procedure!=='fasciotomy'?
      complete(cavitySteps(path,depth,procedure,a,this.ctx.scene.userData.wallThickness)):undefined
    const possible=prepared?.possible??(a?intersections(path,depth,a,barrier):[])
    const w:Wound=Object.assign(prepared?.wall?.wound??{},{id:++this.serial,path:path.points.map(p=>p.p.toArray()),depthM:depth,layers:[],
      vessels:[],open:clamp(open),bleedMlMin:0})
    if(procedure)Object.assign(w,{procedure,stage:t})
    const e:Incision={w,path,bleeders:[],possible,closed:false,procedure,stage:t,layers:layers(path,depth,a,this.ctx.scene.userData.sampleTissue,barrier)}
    if(procedure)e.branch=plans[procedure].paths.indexOf(raw)
    updateDepth(e,procedure?stagedDepth(depth,t):depth)
    if(this.skin){
      // Always cut against the undeformed material surface. Reapply the
      // separate retraction fields after the new shared topology exists.
      for(const old of this.entries){old.scalp?.restore(this.skin.geometry);old.split?.restore(this.skin.geometry)}
      const split=prepared?.split??new Split(this.skin.geometry,path)
      if(split.line.length<2||!split.line.some(point=>point.p.distanceToSquared(split.line[0].p)>=1e-13)){
        split.geometry.dispose()
        this.reshape()
        this.ctx.emit('toast',{text:'Extend the incision across the skin surface.'})
        return
      }
      e.split=split
      for(const older of this.entries)if(older.split?.connect(split)){
        older.wall?.rebuild(older.split,older.wall.depths.at(-1))
      }
      const wall=e.wall=prepared?.wall??new Wall(w,this.skin.skeleton,this.ctx.scene.userData.woundSkinHook)
      wall.mesh.name='wound-'+w.id
      wall.mesh.userData.bleeders=e.bleeders
      wall.mesh.userData.saw=saw
      wall.mesh.userData.woundId=w.id
      wall.mesh.userData.procedure=procedure
      wall.mesh.userData.stage=t
      wall.mesh.userData.sutured=false
      if(!prepared?.wall)wall.rebuild(split,depth)
      if(path.cranium)e.scalp=new Scalp(this.ctx,split,this.skin.skeleton)
      if(a?.excludeTriangles&&(procedure==='sternotomy'||procedure==='craniotomy')){
        this.masks??=new Exclusions(a)
        if(prepared?.bones){e.bones=prepared.bones;e.bones.attach()}
        else e.bones=new BoneOpening(this.ctx,this.masks,procedure==='sternotomy',path,this.skin.skeleton,e.scalp)
      }
      if(a&&(procedure==='sternotomy'||procedure==='laparotomy'))e.support=prepared?.support??new Exposure(procedure==='sternotomy',path,a)
      split.replace(this.skin.geometry,this.entries)
      this.skin.geometry=split.geometry
      this.ctx.scene.add(wall.mesh)
    }
    this.entries.push(e);this.wounds.push(w)
    this.reshape()
    this.ctx.emit('wound',w)
    return e
  }
  private internal(raw:Triple[],depthM:number,saw:boolean,rec:StructureRecord){
    this.initSkin()
    const a=this.ctx.services.anatomy
    if(!a||!this.skin||raw.length<2||!Number.isFinite(depthM)||depthM<=0)return
    if(!saw&&rec.tissue.startsWith('bone_')){
      this.ctx.emit('toast',{text:'Use the saw to divide bone.'});return
    }
    const depth=clamp(depthM,.00035,.14)
    this.masks??=new Exclusions(a)
    let mesh=this.exposed.get(rec.id)
    if(!mesh){
      mesh=new DeepSurface(this.ctx,this.masks,rec,this.skin.skeleton)
      this.exposed.set(rec.id,mesh)
    }
    this.discard()
    const path=mesh.project(raw)
    const prior=this.entries.find(e=>e.deep?.mesh===mesh&&!e.closed&&
      Math.abs(path.length-e.path.length)<.14*e.path.length&&path.points.every(pt=>e.path.nearest(pt.p).distance<.0016))
    if(prior){this.deepen(prior,depth,saw);return}
    stopAtBone(path,depth,saw,a)
    const w:Wound={id:++this.serial,path:path.points.map(p=>p.p.toArray()),depthM:depth,layers:[rec.tissue],vessels:[],open:0,bleedMlMin:0}
    Object.assign(w,{target:rec.id})
    const entry=mesh.cut(w,path)
    if(!entry){this.ctx.emit('toast',{text:'Extend the cut across this surface.'});return}
    const possible=intersections(path,depth,a)
    const e:Incision={w,path,possible,layers:new Map([[rec.tissue,0]]),bleeders:[],closed:false,stage:1,wall:entry.wall,deep:{mesh,entry}}
    updateDepth(e,depth)
    e.wall!.mesh.userData.bleeders=e.bleeders
    this.entries.push(e);this.wounds.push(w)
    this.ctx.emit('wound',w)
  }
  private deepen(e:Incision,depth:number,saw:boolean,advance=false){
    if(e.closed||!Number.isFinite(depth)||depth<=0)return
    const requested=clamp(advance&&depth<=e.w.depthM?e.w.depthM+depth:Math.max(e.w.depthM,depth),.00035,.14)
    if(e.procedure){
      const plan=plans[e.procedure]
      const t=requested>=plan.depth?1:.38+.25*clamp((requested-.011)/(plan.depth-.011))
      this.procedure(e.procedure,Math.max(t,e.stage))
      return
    }
    // Keep the established line and wound identity. A switch to the saw
    // can extend an existing cut beyond a previously encountered cortex.
    const a=this.ctx.services.anatomy,through=saw||e.path.saw
    const path=e.path
    path.cortex=path.kerf=undefined
    if(a)stopAtBone(path,requested,through,a,false)
    e.possible=a?intersections(path,requested,a):[]
    if(!e.deep)e.layers=layers(path,requested,a,this.ctx.scene.userData.sampleTissue)
    updateDepth(e,requested)
    if(e.split&&e.wall){
      e.wall.mesh.userData.saw=through
      e.wall.rebuild(e.split,requested)
    }
    this.distribute(e);this.refresh(e)
    this.ctx.emit('woundChanged',e.w)
  }
  private refresh(e:Incision){
    if(e.deep){
      e.deep.entry.closed=e.closed
      e.deep.mesh.reshape()
      this.clips(e)
    }else this.reshape()
  }
  private reshape(){
    if(!this.skin)return
    const cuts=this.entries.filter(e=>e.split)
    if(!cuts.length)return
    const g=this.skin.geometry
    const joined=cuts.length>1
    const series=cuts.map(e=>({e,path:e.path,half:e.closed?.0001:e.path.halfWidth(e.w.depthM,e.w.open),depth:e.w.depthM}))
    for(const {e} of series){
      e.scalp?.restore(g)
      if(joined)e.split!.restore(g)
    }
    for(const {e,half} of series)e.split!.deform(half,g,joined)
    for(const {e} of series){
      this.shape(e)
    }
  }
  private shape(e:Incision){
    if(!this.skin||!e.split||!e.wall)return
    const half=e.closed?.0001:e.path.halfWidth(e.w.depthM,e.w.open)
    if(e.procedure&&plans[e.procedure].saw){
      e.path.saw=e.stage>.38&&!e.closed
      // The actual clipped atlas shell defines the aperture. A second
      // shader kerf would remove the intact vault surrounding the flap.
      e.wall.mesh.userData.saw=e.path.saw&&!e.bones
    }
    e.support?.shape(half,e.closed?0:e.stage)
    e.bones?.shape(half,e.closed?0:e.stage)
    const exposes=e.procedure&&['sternotomy','thoracotomy','laparotomy','craniotomy','y_incision'].includes(e.procedure)
    e.wall.mesh.userData.aperture=exposes?(e.path.thorax?.94:.72)*smooth(.12,.85,e.w.open):0
    // Follow the final lip even on a single incision. The manubrial
    // lift and any procedure-specific offsets happen after spreading.
    e.wall.shape(e.path,half,this.skin.geometry)
    e.scalp?.shape(this.skin.geometry,e.wall,e.closed?0:e.stage)
    this.clips(e)
  }
  retract(id:number,open:number){
    const e=this.entries.find(x=>x.w.id===id)
    if(!e||e.closed||!Number.isFinite(open))return
    e.w.open=clamp(open)
    this.refresh(e)
    this.ctx.emit('woundChanged',e.w)
  }
  suture(id:number){
    const e=this.entries.find(x=>x.w.id===id)
    if(!e||e.closed)return
    e.closed=true;e.w.open=0;e.w.bleedMlMin=0;Object.assign(e.w,{closed:true})
    if(e.procedure){e.stage=0;Object.assign(e.w,{stage:0});if(e.wall)e.wall.mesh.userData.stage=0}
    if(e.wall)e.wall.mesh.userData.sutured=true
    this.distribute(e);this.refresh(e)
    e.wall?.stitch(e.deep?undefined:this.skin?.geometry)
    this.ctx.emit('woundChanged',e.w)
  }
  procedure(name:Procedure,progress:number){
    const plan=plans[name], t=clamp(progress)
    if(!plan||!Number.isFinite(t))return
    const old=this.byProcedure.get(name)??[]
    if(!t){
      old.forEach(e=>this.ctx.cmd({type:'suture',wound:e.w.id}));this.byProcedure.delete(name)
      return
    }
    const count=Math.ceil(plan.paths.length*clamp(t*2))
    const initial=old.length
    for(let i=initial;i<count;i++){
      const e=this.incise(plan.paths[i],plan.depth,plan.saw,retractAt(t),name,t)
      if(e)old.push(e)
    }
    for(const e of old)if(!e.closed){
      e.stage=t
      updateDepth(e,stagedDepth(plan.depth,t))
      Object.assign(e.w,{stage:t})
      if(e.wall)e.wall.mesh.userData.stage=t
      this.distribute(e)
      // incise already shaped the first branch at the requested depth
      // and opening. Keep the change event for the blood and wall hooks.
      if(!initial&&this.entries.length===1&&e.w.open===retractAt(t))this.ctx.emit('woundChanged',e.w)
      else this.retract(e.w.id,retractAt(t))
    }
    this.byProcedure.set(name,old)
  }
  get chestBrace(){
    for(const e of this.entries)if(e.procedure==='sternotomy'&&!e.closed)
      return smooth(.12,.7,e.w.open)*smooth(.4,.68,e.stage)
    return 0
  }
  opening(name:string){
    const thorax=name==='heart'||name.startsWith('lung')
    const procedure=thorax?'sternotomy':'laparotomy'
    const wound=this.entries.find(e=>e.procedure===procedure&&!e.closed&&e.stage>.53&&e.w.open>.17)
    if(!wound)return
    const cavity=wound.wall?.mesh.userData.cavity as Float32Array|undefined
    if(!cavity)return
    const middle=Math.floor(cavity.length/16)*8
    return {center:v().fromArray(cavity,middle),
      halfWidth:Math.max(.011,cavity[middle+3]*.92),
      halfHeight:wound.path.length*.418}
  }
  list(movable:number[],detached:number[]){for(const e of this.entries)e.bones?.list(movable,detached)}
  grab(c:Extract<Command,{type:'grab'}>,r:Rig){
    return this.entries.some(e=>e.bones?.grab(c.id,c.to,c.action,c.at,r))
  }
  update(r:Rig,dt=1/60){
    for(const m of this.exposed.values())m.update()
    for(const e of this.entries)if(!e.closed){e.wall?.surfaceFlow(e.path,r);e.bones?.update(dt,r)}
  }
  heal(announce=true){
    // Reverse the outermost, temporary organ contact first. Its backup
    // still contains the wound retraction that is undone just below.
    this.beforeEdit?.()
    this.heart()
    this.generation++
    this.waiting.length=0
    if(this.skin&&this.original){
      const current=this.skin.geometry
      this.skin.geometry=this.original
      if(this.entries.some(e=>e.split?.geometry===current))current.dispose()
    }
    for(const e of this.entries)if(!e.deep){e.support?.restore();e.scalp?.dispose();e.bones?.dispose();e.wall?.dispose()}
    for(const m of this.exposed.values())m.dispose()
    this.exposed.clear()
    this.entries.length=this.wounds.length=0
    this.clamped.clear();this.byProcedure.clear()
    if(announce)this.ctx.emit('healed',{})
  }
  dispose(){
    if(this.scheduled!==undefined){
      if(window.cancelIdleCallback)window.cancelIdleCallback(this.scheduled)
      else window.clearTimeout(this.scheduled)
    }
    this.discard()
    this.heal(false)
    this.listeners.forEach(off=>off())
  }
}
