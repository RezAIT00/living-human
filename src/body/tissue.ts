import { fetchAsset } from '@/core/assets';
import { BufferAttribute, BufferGeometry, Vector3 } from 'three/webgpu'
import type { BodyState, Ctx, Services } from '../core/contracts'
import { clamp, v } from './rig'
import { CardiacMotion } from './heart'
import { Coronaries } from './coronary'
import { Muscles } from './muscle'
import { Peristalsis, Taeniae } from './peristalsis'

interface Fibre{
  id:number
  vertices:number[]
  center:Vector3
  axis:Vector3
  last:number
}

// Compute one principal fibre direction per muscle belly, independently of
// vertex order. Preserve immutable undeformed attributes for the cut shader.
function fibres(g:BufferGeometry,anatomy:Services['anatomy']){
  const P=g.attributes.position,I=g.attributes._structureid
  const result=new Map<number,Fibre>()
  for(let i=0;i<P.count;i++){
    const id=I.getX(i)
    let f=result.get(id)
    if(!f)result.set(id,f={id,vertices:[],center:v(),axis:v(),last:1})
    f.vertices.push(i)
    f.center.x+=P.getX(i);f.center.y+=P.getY(i);f.center.z+=P.getZ(i)
  }
  for(const f of result.values()){
    f.center.divideScalar(f.vertices.length)
    let xx=0,yy=0,zz=0,xy=0,yz=0,xz=0
    for(const i of f.vertices){
      const x=P.getX(i)-f.center.x,y=P.getY(i)-f.center.y,z=P.getZ(i)-f.center.z
      xx+=x*x;yy+=y*y;zz+=z*z;xy+=x*y;yz+=y*z;xz+=x*z
    }
    f.axis.set(xx,yy,zz).normalize()
    for(let i=0;i<10;i++){
      const {x,y,z}=f.axis
      f.axis.set(x*xx+y*xy+z*xz,x*xy+y*yy+z*yz,x*xz+y*yz+z*zz).normalize()
    }
  }
  return [...result.values()].filter(f=>anatomy.byId(f.id)?.tissue==='muscle')
}
export function radial(axial:number){return 1/Math.sqrt(axial)}
function shorten(g:BufferGeometry,groups:Fibre[],s:BodyState,anatomy:Services['anatomy']){
  const pos=g.attributes.position as BufferAttribute,N=g.attributes.normal as BufferAttribute
  const p=g.attributes.restPosition,n=g.attributes.restNormal
  let changed=false
  for(const f of groups){
    const length=s.muscleLength[f.id]||1
    // Gross length is already represented in the joint palette. Add the
    // local fibre component with reciprocal square-root radial compensation.
    const l=clamp(1+.43*(length-1)-.024*s.muscleActivation[f.id],.85,1.12)
    if(Math.abs(l-f.last)<.0018||!anatomy.state.get(f.id).opacity)continue
    changed=true;f.last=l
    const d=radial(l),a=f.axis,c=f.center
    for(const i of f.vertices){
      const x=p.getX(i)-c.x,y=p.getY(i)-c.y,z=p.getZ(i)-c.z
      const along=(x*a.x+y*a.y+z*a.z)*(l-d)
      pos.setXYZ(i,c.x+x*d+along*a.x,c.y+y*d+along*a.y,c.z+z*d+along*a.z)
      const nx=n.getX(i),ny=n.getY(i),nz=n.getZ(i)
      const b=(nx*a.x+ny*a.y+nz*a.z)*(1/l-1/d)
      N.setXYZ(i,nx/d+b*a.x,ny/d+b*a.y,nz/d+b*a.z)
    }
  }
  if(changed){pos.needsUpdate=true;N.needsUpdate=true}
}
function vascular(g:BufferGeometry,amplitude:number){
  const p=g.attributes.restPosition,n=g.attributes.normal,P=g.attributes.position
  if(Math.abs(amplitude-g.userData.vesselPulse)<.000002)return
  g.userData.vesselPulse=amplitude
  for(let i=0;i<P.count;i++)P.setXYZ(i,p.getX(i)+amplitude*n.getX(i),p.getY(i)+amplitude*n.getY(i),p.getZ(i)+amplitude*n.getZ(i))
  P.needsUpdate=true
}
export class Tissue{
  time=0
  kernel?:WebAssembly.Module
  field?:Muscles
  async load(ctx:Ctx){
    try{
      const res=await fetchAsset(import.meta.env.BASE_URL+'assets/motion/fibres.wasm')
      this.kernel=await WebAssembly.compile(await res.arrayBuffer())
    }catch(e){ctx.emit('error',{module:'body',message:'Using local fibre strain only. '+String(e)})}
  }
  muscles=new WeakMap<BufferGeometry,Fibre[]>()
  gut=new WeakMap<BufferGeometry,Peristalsis>()
  bands?:Taeniae
  heart=new WeakMap<BufferGeometry,CardiacMotion>()
  coronaries?:Coronaries
  heartLift=0
  private epicardium(a:Services['anatomy']){
    const current=this.coronaries
    if(current?.chunkCount===a.chunks.length)return current
    const wall=a.chunks.find(c=>c.chunk.tissueClass==='myocardium')?.geometry
    if(wall)return this.coronaries=new Coronaries(wall,a,true)
  }
  private warmed=false
  private scheduled?:number
  private iterator?:Generator<void>
  readonly timing={ready:false,slices:0,totalMs:0,peakMs:0}
  // Anatomy streams complete muscle groups in one turn. Wait for the last
  // chunk before linking structures across files. An earlier user request
  // still takes the synchronous path for just the chunks it actually needs.
  idle(ctx:Ctx,s:BodyState,approaching=false){
    const a=ctx.services.anatomy
    if(this.warmed||!a||!this.kernel||
      (a as {loading?:boolean}).loading||!a.chunks.length||typeof window==='undefined')return
    ctx.scene.userData.bodyPreparation=this.timing
    const advance=(budget:number)=>{
      try{
        this.pump(ctx,s,budget)
      }catch(e){
        this.warmed=true
        ctx.emit('error',{module:'body',message:'Surface preparation stopped. '+String(e)})
      }
    }
    // The shortcut gives us the first part of its camera move to
    // finish the internal surfaces, even on a busy page with no idle time.
    if(approaching)advance(4.5)
    if(this.warmed||this.scheduled!==undefined)return
    const run=(time?:IdleDeadline)=>{
      this.scheduled=undefined
      if(!this.warmed)advance(time&&!time.didTimeout?Math.min(3,Math.max(1.85,time.timeRemaining()-.35)):1.85)
    }
    this.scheduled=window.requestIdleCallback?window.requestIdleCallback(run,{timeout:65}):window.setTimeout(run,0)
  }
  dispose(){
    if(this.scheduled!==undefined){
      if(window.cancelIdleCallback)window.cancelIdleCallback(this.scheduled)
      else window.clearTimeout(this.scheduled)
    }
    this.iterator=undefined
  }
  pump(ctx:Ctx,s:BodyState,budget:number){
    const start=performance.now()
    this.iterator??=this.prepare(ctx,s)
    do{
      if(this.iterator.next().done){
        this.iterator=undefined
        this.timing.ready=this.warmed=true
        break
      }
    }while(performance.now()-start<budget)
    const ms=performance.now()-start
    this.timing.peakMs=Math.max(this.timing.peakMs,ms)
    this.timing.slices++
    this.timing.totalMs+=ms
    return this.warmed
  }
  private *prepare(ctx:Ctx,s:BodyState){
    const a=ctx.services.anatomy
    if(!a)return
    if(this.kernel){
      this.field??=new Muscles(this.kernel,a,s.boneMatrices.length,true)
      yield* this.field.prepare()
    }
    let strips:BufferGeometry|undefined,colon:BufferGeometry|undefined
    for(const {chunk:c,geometry:g} of a.chunks){
      const t=c.tissueClass
      if(t==='muscle'&&c.system==='digestive'&&c.structures.some(id=>a.byId(id)?.key.endsWith('_taenia')))strips=g
      if(t==='large_bowel')colon=g
      const cardiac=t==='myocardium'||t==='valve'||t==='capillary'
      const gut=t==='small_bowel'||t==='large_bowel'||t==='oesophagus'||t==='stomach'||t==='mucosa'||t==='airway'
      if(!cardiac&&!gut)continue
      if(!g.attributes.restPosition)g.setAttribute('restPosition',g.attributes.position.clone())
      yield
      if(cardiac&&!this.heart.has(g)){
        const motion=new CardiacMotion(g,a,true)
        this.heart.set(g,motion)
        yield* motion.prepare()
      }
      if(gut&&!this.gut.has(g)){
        const lumen=new Peristalsis(g,a,true)
        this.gut.set(g,lumen)
        yield* lumen.prepare()
      }
    }
    const bed=this.epicardium(a)
    if(bed)yield* bed.prepare()
    if(strips&&colon&&!this.bands){
      this.bands=new Taeniae(strips,colon,a,true)
      yield* this.bands.prepare()
    }
    // On first exposure only visible bellies need deformation. Finish the
    // heart and gut lookups before priming the entire muscle collection.
    if(this.field)yield* this.field.prime(s)
  }
  update(ctx:Ctx,dt:number,s:BodyState,moved=true){
    const a=ctx.services.anatomy,ph=ctx.services.physio?.state
    if(!a)return
    this.time+=dt
    if(this.time<1/60&&!moved)return
    this.time%=1/60
    const scene=ctx.scene.userData
    if(ph)scene.vesselPulse=clamp((ph.heart.pAorta-ph.heart.diastolic)/40,-1,1.6)*.000117
    const bed=ph&&this.epicardium(a)
    const coronaryVisible=bed?.visibleIds.some(id=>a.state.get(id).opacity>.001)
    let updated=false
    const strips=ph&&a.chunks.find(({chunk:c})=>c.tissueClass==='muscle'&&c.system==='digestive'&&
      c.structures.some(id=>a.byId(id)?.key.endsWith('_taenia')&&a.state.get(id).opacity>.001))?.geometry
    let colon:BufferGeometry|undefined
    for(const {chunk,geometry:g} of a.chunks){
      const t=chunk.tissueClass
      const cardiac=t==='myocardium'||t==='valve'||t==='capillary'
      if(!(cardiac||t==='muscle'||t==='artery'||t==='small_bowel'||t==='large_bowel'||t==='oesophagus'||t==='stomach'||t==='mucosa'||t==='airway'))continue
      if(t==='artery'&&scene.vesselPulseShader)continue
      if(strips&&t==='large_bowel')colon=g
      if(g!==colon&&!(coronaryVisible&&bed?.wall===g)&&!chunk.structures.some(id=>a.state.get(id).opacity>.001))continue
      if(!g.attributes.restPosition)g.setAttribute('restPosition',g.attributes.position.clone())
      if(cardiac&&ph){
        let motion=this.heart.get(g)
        if(!motion){motion=new CardiacMotion(g,a);this.heart.set(g,motion)}
        motion.drive(ph.heart)
      }else if(t==='muscle'){
        if(this.kernel){
          if(updated)continue
          try{
            this.field??=new Muscles(this.kernel,a,s.boneMatrices.length)
            this.field.update(a,s)
            updated=true
            continue
          }catch(e){
            this.kernel=undefined
            this.field=undefined
            ctx.emit('error',{module:'body',message:'Fibre projection unavailable. '+String(e)})
          }
        }
        let groups=this.muscles.get(g)
        if(!groups){
          groups=fibres(g,a);this.muscles.set(g,groups)
          g.setAttribute('restNormal',g.attributes.normal.clone())
        }
        shorten(g,groups,s,a)
      }else if(t==='artery'&&ph){
        if(!g.attributes.restNormal)g.setAttribute('restNormal',g.attributes.normal.clone())
        vascular(g,scene.vesselPulse)
      }
      else if(ph){
        let lumen=this.gut.get(g)
        if(!lumen){lumen=new Peristalsis(g,a);this.gut.set(g,lumen)}
        lumen.update(ph.gut)
      }
    }
    if(coronaryVisible&&bed)bed.drive(a,scene.vesselPulseShader?0:scene.vesselPulse,this.heartLift)
    if(strips&&colon){
      if(this.bands?.bands!==strips||this.bands.colon!==colon)this.bands=new Taeniae(strips,colon,a)
      this.bands.update()
      this.field?.conform(a,strips)
    }
  }
}
