import { Prepared } from './prepare'
import type {Scalp} from './scalp'
import {chestAngle,hinge} from './chest'
import { BufferAttribute, BufferGeometry, DetachedBindMode, DoubleSide, Matrix4, ShapeUtils, SkinnedMesh, Vector2, Vector3 } from 'three/webgpu'
import type { Material, Skeleton } from 'three/webgpu'
import type { Ctx, TissueId } from '../core/contracts'
import { BodyMaterial } from '../render/shared'
import { clamp, ids, Rig, smooth, v, X, Y, Z, type Triple } from './rig'
import type { Path } from './incision'
import type { Exclusions } from './exclude'

type Vertex={p:Vector3,n:Vector3,id:number,s:number}
type Line=[Vertex,Vertex]
type Face=[Vertex,Vertex,Vertex]
type Cone={origin:Vector3,n:Vector3,u:Vector3,w:Vector3}
const pos=(a:Vertex,b:Vertex,f:number):Vertex=>({
  p:a.p.clone().lerp(b.p,f),n:a.n.clone().lerp(b.n,f).normalize(),id:a.id,s:0
})

// Four burrs pass through both tables at the corners of a rounded
// quadrilateral. The vault keeps the outer arcs and the mobile piece
// keeps the inner arcs. Neither piece contains the drilled material.
function outline(x:number,y:number,outer:boolean){
  // Allow 0.8 mm for the saw kerf. A zero-width split locks on the
  // faceted surface as the two cortices slide past one another.
  const square=.0283+(outer?.0004:-.0004)-Math.sqrt(Math.sqrt(x**4+y**4))
  const hole=Math.hypot(Math.abs(x)-.02375,Math.abs(y)-.02375)-.0055
  return outer?Math.max(square,-hole):Math.min(square,hole)
}

// Both pieces use the same saw line between the burrs.
// The radial boundary of the cranial window is perpendicular to the vault.
function *bisect(g:BufferGeometry,targets:Set<number>,cone?:Cone,outer=false){
  const {position:P,normal:N,_structureid:I}=g.attributes
  const index=g.index!.array
  const hidden=new Uint8Array(index.length/3)
  const edges=new Map<number,Vertex>(),cache=new Map<number,Vertex>()
  const cuts=new Map<number,Line[]>(),inside:Face[]=[],outside:Face[]=[]
  const middle=new Map<number,number>()
  let next=P.count
  function sample(t:Vertex){
    let s=t.p.x
    if(cone){
      const d=t.p.clone().sub(cone.origin)
      const inward=-d.dot(cone.n)
      s=Math.min(outline(d.dot(cone.u),d.dot(cone.w),outer),.042-inward)
    }
    t.s=Math.abs(s)<1e-8?1e-8:s
    return t
  }
  function point(i:number){
    let t=cache.get(i)
    if(!t){
      t=sample({p:v().fromBufferAttribute(P,i),n:v().fromBufferAttribute(N,i),id:I.getX(i),s:0})
      cache.set(i,t)
    }
    return t
  }
  const key=(a:number,b:number)=>Math.min(a,b)*0x1000000+Math.max(a,b)
  function midpoint(a:number,b:number){
    const k=key(a,b)
    let m=middle.get(k)
    if(m===undefined){
      m=next++
      middle.set(k,m)
      cache.set(m,sample(pos(point(a),point(b),.5)))
    }
    return m
  }
  const edge=(a:number,b:number)=>{
    const k=key(a,b)
    let e=edges.get(k)
    if(!e){
      const x=point(a),y=point(b)
      e=pos(x,y,x.s/(x.s-y.s))
      edges.set(k,e)
    }
    return e
  }
  // The coarse atlas triangles span several millimetres. Only refine
  // within one edge length of the cylindrical kerf. Both tables and both
  // sides of a split share the midpoint cache, even across material seams.
  function clip(i:number,j:number,k:number,level=0):boolean{
    const a=point(i),b=point(j),c=point(k)
    const lo=Math.min(a.s,b.s,c.s),hi=Math.max(a.s,b.s,c.s)
    if(cone){
      const ab=a.p.distanceToSquared(b.p),ac=a.p.distanceToSquared(c.p),bc=b.p.distanceToSquared(c.p)
      const span=Math.max(ab,ac,bc)
      if((hi>=0||hi*hi<span)&&(lo<=0||lo*lo<span)&&span>.00162**2&&level<15){
        const u=ab===span?i:bc===span?j:k,t=ab===span?j:bc===span?k:i,l=ab===span?k:bc===span?i:j
        const mid=midpoint(u,t)
        const first=clip(u,mid,l,level+1)
        const second=clip(mid,t,l,level+1)
        return first||second
      }
    }
    if(lo>0){inside.push([a,b,c]);return true}
    if(hi<0){outside.push([a,b,c]);return false}
    const positive:Vertex[]=[],negative:Vertex[]=[],segment:Vertex[]=[]
    const tri=[i,j,k]
    for(let n=0;n<3;n++){
      const u=tri[n],t=tri[(n+1)%3]
      const p=point(u)
      ;(p.s>0?positive:negative).push(p)
      if(p.s*point(t).s<0){
        const e=edge(u,t)
        positive.push(e);negative.push(e);segment.push(e)
      }
    }
    for(let n=2;n<positive.length;n++)inside.push([positive[0],positive[n-1],positive[n]])
    for(let n=2;n<negative.length;n++)outside.push([negative[0],negative[n-1],negative[n]])
    if(!cuts.has(a.id))cuts.set(a.id,[])
    cuts.get(a.id)!.push([segment[0],segment[1]])
    return true
  }
  for(let i=0;i<index.length;i+=3){
    if(!(i%49152))yield
    if(!targets.has(I.getX(index[i])))continue
    const start=outside.length
    const overlap=clip(index[i],index[i+1],index[i+2])
    if(!overlap&&cone)outside.length=start
    else hidden[i/3]=1
  }
  return {inside,outside,hidden,cuts}
}

// The source is a set of manifold shells. Weld the duplicate vertices at
// hard shading boundaries, then follow each undirected intersection loop.
function rings(segments:Line[]){
  const key=(t:Vertex)=>t.p.toArray().map(x=>Math.round(x*1e7)).join(',')
  const links=new Map<string,Line[]>()
  const unused=new Set(segments)
  for(const e of segments)for(const t of e){
    const k=key(t)
    if(!links.has(k))links.set(k,[])
    links.get(k)!.push(e)
  }
  const result:Vertex[][]=[]
  for(const e of segments){
    if(!unused.delete(e))continue
    const row=[e[0],e[1]],start=key(e[0])
    while(true){
      const at=key(row[row.length-1])
      if(at===start){row.pop();break}
      const next=links.get(at)?.find(x=>unused.has(x))
      if(!next)break
      unused.delete(next)
      row.push(key(next[0])===at?next[1]:next[0])
    }
    if(row.length>2)result.push(row)
  }
  return result
}

function planarCaps(loop:Vertex[],uv:Vector2[]){
  const faces=ShapeUtils.triangulateShape(uv,[])
  return faces.map(([a,b,c])=>[loop[a],loop[b],loop[c]] as Face)
}
function caps(segments:Line[],cone?:Cone){
  const loops=rings(segments)
  if(!cone)return loops.flatMap(loop=>planarCaps(loop,loop.map(t=>new Vector2(t.p.y,t.p.z))))
  const {origin,n,u,w}=cone
  // Keep the skull's outer and inner tables as two boundaries. Zip their
  // angular coordinates together instead of filling the central opening.
  const unwrap=(row:Vertex[])=>{
    const mapped=row.map(t=>{
      const d=t.p.clone().sub(origin)
      return {t,angle:Math.atan2(d.dot(w),d.dot(u)),depth:d.dot(n)}
    })
    for(let k=1;k<mapped.length;k++){
      const a=mapped[k-1].angle,b=mapped[k].angle
      mapped[k].angle+=Math.round((a-b)/(2*Math.PI))*2*Math.PI
    }
    return mapped
  }
  const faces:Face[]=[],full:ReturnType<typeof unwrap>[]=[]
  for(const loop of loops){
    const stations=unwrap(loop)
    if(Math.abs(stations[0].angle-stations.at(-1)!.angle)>Math.PI){
      full.push(stations)
      continue
    }
    faces.push(...planarCaps(loop,stations.map(s=>new Vector2(s.angle*.032,s.depth))))
  }
  if(full.length===2){
    const [a,b]=full
    for(const row of full){
      if(row.at(-1)!.angle<row[0].angle)row.reverse()
      for(const s of row)s.angle=Math.atan2(Math.sin(s.angle),Math.cos(s.angle))
      let j=0
      for(let i=1;i<row.length;i++)if(row[i].angle<row[j].angle)j=i
      row.push(...row.splice(0,j))
      row.push({...row[0],angle:row[0].angle+2*Math.PI})
    }
    let i=0,j=0
    while(i+1<a.length||j+1<b.length){
      const A=a[i],B=b[j]
      if(i+1<a.length&&(j+1===b.length||a[i+1].angle<=b[j+1].angle))faces.push([A.t,B.t,a[++i].t])
      else faces.push([A.t,B.t,b[++j].t])
    }
  }
  return faces
}

class Surface{
  private P:number[]=[]
  private N:number[]=[]
  private I:number[]=[]
  private rim:number[]=[]
  private indices:number[]=[]
  private used=new Map<Vertex,number>()
  constructor(readonly bone:number,readonly cut=false){}
  get count(){return this.indices.length}
  private add(t:Vertex){
    const found=this.used.get(t)
    if(found!==undefined)return found
    const i=this.I.push(t.id)-1
    this.P.push(t.p.x,t.p.y,t.p.z);this.N.push(t.n.x,t.n.y,t.n.z)
    this.rim.push(t.s)
    this.used.set(t,i)
    return i
  }
  append(triangles:Face[]){
    for(const [a,b,c] of triangles)this.indices.push(this.add(a),this.add(b),this.add(c))
  }
  // Compute cortical depth on the actual sawn face. Recursively split
  // the longest edge to sample inside the rim, even in a thin triangle.
  *seal(triangles:Face[],boundary:Line[],side:number,depths:number[],cone?:Cone){
    const d=v(),q=v(),map=new Map<Vertex,Vertex>()
    // Each side of a linear sternotomy subdivides the very same
    // triangles, in the same order. Reuse the distance to the cut rim.
    let cursor=0
    const segments=boundary.map(([a,b])=>{
      const delta=v().subVectors(b.p,a.p)
      return {start:a.p,delta,d2:Math.max(1e-20,delta.lengthSq())}
    })
    const distance=(p:Vector3)=>{
      let r=Infinity
      for(const {start,delta,d2} of segments){
        const x=p.x-start.x,y=p.y-start.y,z=p.z-start.z
        const f=clamp((x*delta.x+y*delta.y+z*delta.z)/d2)
        const dx=x-f*delta.x,dy=y-f*delta.y,dz=z-f*delta.z
        r=Math.min(r,dx*dx+dy*dy+dz*dz)
      }
      return Math.sqrt(r)
    }
    const corner=(t:Vertex)=>{
      let out=map.get(t)
      if(out)return out
      const rim=depths[cursor]??=distance(t.p)
      cursor++
      const n=X.clone().multiplyScalar(-side)
      if(cone){
        q.subVectors(t.p,cone.origin)
        const x=q.dot(cone.u),y=q.dot(cone.w),h=.00003,outer=side<0
        const dx=outline(x-h,y,outer)-outline(x+h,y,outer)
        const dy=outline(x,y-h,outer)-outline(x,y+h,outer)
        n.copy(cone.u).multiplyScalar(dx).addScaledVector(cone.w,dy).normalize().multiplyScalar(side)
      }
      out={...t,n,s:rim}
      map.set(t,out)
      return out
    }
    const split=(a:Vertex,b:Vertex,c:Vertex,depth:number)=>{
      const ab=a.p.distanceToSquared(b.p),ac=a.p.distanceToSquared(c.p),bc=b.p.distanceToSquared(c.p)
      if(Math.max(ab,ac,bc)>.0024**2&&depth<15){
        if(bc>=ab&&bc>=ac)[a,b,c]=[b,c,a]
        else if(ac>=ab&&ac>=bc)[a,b,c]=[c,a,b]
        const mid=pos(a,b,.5)
        split(a,mid,c,depth+1);split(mid,b,c,depth+1)
      }else{
        const t=corner(a),u=corner(b),v=corner(c)
        const forwards=d.subVectors(b.p,a.p).cross(q.subVectors(c.p,a.p)).dot(t.n)>0
        this.indices.push(this.add(t),this.add(forwards?u:v),this.add(forwards?v:u))
      }
    }
    let start=0
    for(const [a,b,c] of triangles){
      split(a,b,c,0)
      if(this.count-start>=384){start=this.count;yield}
    }
  }
  geometry(){
    const g=new BufferGeometry(),J=new Uint16Array(this.I.length*4),W=new Float32Array(this.I.length*4)
    for(let j=0;j<this.I.length;j++){J[j*4]=this.bone;W[j*4]=1}
    g.setIndex(this.indices)
    g.setAttribute('position',new BufferAttribute(Float32Array.from(this.P),3))
    g.setAttribute('normal',new BufferAttribute(Float32Array.from(this.N),3))
    g.setAttribute('_structureid',new BufferAttribute(Float32Array.from(this.I),1))
    g.setAttribute('skinIndex',new BufferAttribute(J,4))
    g.setAttribute('skinWeight',new BufferAttribute(W,4))
    if(this.cut)g.setAttribute('rim',new BufferAttribute(Float32Array.from(this.rim),1))
    return g
  }
}

class Part{
  readonly meshes:SkinnedMesh[]=[]
  readonly members=new Set<number>()
  readonly center=v()
  readonly shift=v()
  readonly offset=v()
  private start=v()
  private goal=v()
  private progress=1
  private pressed?:Vector3
  detached=false
  returning=false
  constructor(readonly side:number,readonly fixed:boolean){}
  move(to:Vector3,out:boolean){
    this.start.copy(this.offset);this.goal.copy(to)
    this.progress=0;this.detached=out;this.returning=!out
    this.pressed=undefined
  }
  grab(at:Vector3|null,to:Vector3|null){
    if(!to){this.pressed=undefined;return}
    if(at||!this.pressed)this.pressed=(at??this.center.clone().add(this.shift)).clone().sub(this.shift)
    this.progress=1
    this.offset.copy(to).sub(this.pressed)
    if(!this.detached)this.offset.clampLength(0,.043)
  }
  update(dt:number,pose:Matrix4,spread:Vector3,tilt:number,turnAxis=Z){
    if(this.progress<1){
      this.progress=clamp(this.progress+dt/.48)
      this.offset.lerpVectors(this.start,this.goal,smooth(0,1,this.progress))
      if(this.progress===1)this.returning=false
    }
    this.shift.copy(this.offset).add(spread)
    const p=this.center.clone().applyMatrix4(pose)
    const delta=this.shift.clone().applyMatrix4(pose).sub(v().setFromMatrixPosition(pose))
    const axis=turnAxis.clone().transformDirection(pose)
    const m=new Matrix4().makeTranslation(p.x+delta.x,p.y+delta.y,p.z+delta.z)
      .multiply(new Matrix4().makeRotationAxis(axis,tilt))
      .multiply(new Matrix4().makeTranslation(-p.x,-p.y,-p.z))
    for(const mesh of this.meshes){
      mesh.matrix.copy(m);mesh.matrixWorldNeedsUpdate=true
    }
  }
}

// A sternotomy yields two independent halves. A cranial saw produces a
// mobile flap and the corresponding bevel on the stationary vault.
export class BoneOpening extends Prepared{
  private parts:Part[]=[]
  private ignored=new Map<BufferGeometry,Uint8Array>()
  private owned=new Set<Material>()
  private cone?:Cone
  private bone:string
  private active=false
  private spread=0
  private stage=0
  private selected?:Part
  constructor(readonly ctx:Ctx,readonly masks:Exclusions,readonly chest:boolean,path:Path,sk:Skeleton,scalp?:Scalp,defer=false){
    super()
    this.bone=chest?'sternum':'head'
    this.initialize(this.build(path,sk,scalp),defer)
    if(!defer)this.attach()
  }
  attach(){
    for(const part of this.parts)for(const m of part.meshes)this.ctx.scene.add(m)
  }
  private *build(path:Path,sk:Skeleton,scalp?:Scalp){
    const {ctx,chest}=this
    const a=ctx.services.anatomy!
    const bone=ids[this.bone]
    const loose=new Part(1,false),other=new Part(-1,!chest)
    this.parts=[loose,other]
    if(!chest){
      const middle=path.points[Math.floor(path.points.length*.51)],n=middle.n.clone()
      const u=n.clone().cross(Z).normalize(),w=n.clone().cross(u)
      this.cone=scalp?{origin:scalp.center,n:scalp.normal,u:scalp.axis,w:scalp.up}:{origin:middle.p.clone(),n,u,w}
    }
    const attach=(part:Part,surf:Surface,tissue:TissueId)=>{
      if(!surf.count)return
      const data=ctx.scene.userData
      let material=surf.cut?data.cutBoneMaterial?.():data.fragmentMaterial?.(tissue)
      if(!material&&!surf.cut)material=ctx.services.render?.material(tissue,{skinned:true,doubleSided:true})
      if(!material){
        material=new BodyMaterial({side:DoubleSide,color:surf.cut?0xb68063:0xe1c595,roughness:.55})
        this.owned.add(material)
      }
      const g=surf.geometry()
      const mesh=new SkinnedMesh(g,material)
      mesh.name=(chest?'sternum-'+(part.side>0?'L':'R'):part.fixed?'vault':'skull-flap')+(surf.cut?'-cap':'-surface')
      mesh.userData.fragment=mesh.name
      mesh.bindMode=DetachedBindMode;mesh.bind(sk,new Matrix4())
      mesh.matrixAutoUpdate=false;mesh.frustumCulled=false
      mesh.castShadow=mesh.receiveShadow=true
      mesh.visible=false
      part.meshes.push(mesh)
    }
    for(const {chunk,geometry:g} of a.chunks){
      if(!g.index||!['bone_cortical','bone_cancellous'].includes(chunk.tissueClass))continue
      const faces=new Set(chunk.structures.filter(id=>{
        const rec=a.byId(id)
        return rec?.bone===this.bone&&(chest||/parietal_bone|frontal_bone|occipital_bone|temporal_bone/.test(rec.key))
      }))
      if(!faces.size)continue
      const cut=yield* bisect(g,faces,this.cone)
      if(!cut.inside.length)continue
      const vault=this.cone?yield* bisect(g,faces,this.cone,true):cut
      this.ignored.set(g,vault.hidden)
      // Cancellous tissue is nested inside the cortex. Retain the exposed
      // outer shell and give the cut cap its actual distance-to-rim field.
      if(chunk.tissueClass==='bone_cancellous')continue
      const patches=(piece:typeof cut)=>Array.from(piece.cuts.values(),segments=>({segments,depths:[] as number[],triangles:caps(segments,this.cone)}))
      yield
      const looseCaps=patches(cut),fixedCaps=vault===cut?looseCaps:patches(vault)
      for(const part of this.parts){
        const side=part.side,triangles=side===1?cut.inside:vault.outside
        const shell=new Surface(bone),cap=new Surface(bone,true)
        yield
        shell.append(triangles)
        yield
        for(const patch of side===1?looseCaps:fixedCaps)yield* cap.seal(patch.triangles,patch.segments,side,patch.depths,this.cone)
        for(const [a,b,c] of triangles){
          part.members.add(a.id)
          part.center.add(a.p).add(b.p).add(c.p)
        }
        if(triangles.length)part.center.divideScalar(3*triangles.length)
        yield
        attach(part,shell,chunk.tissueClass)
        yield
        attach(part,cap,chunk.tissueClass)
      }
    }
  }
  shape(half:number,stage:number){
    this.stage=stage
    this.spread=this.chest?chestAngle(half,stage):smooth(.62,.95,stage)*clamp(half/.00188)
    const on=stage>.42
    if(on===this.active)return
    this.active=on
    if(on)for(const [g,mask] of this.ignored)this.masks.apply(this,g,mask)
    else this.masks.release(this)
    for(const part of this.parts)for(const m of part.meshes)m.visible=on
  }
  list(movable:number[],detached:number[]){
    if(!this.active||this.stage<.55)return
    for(const part of this.parts)if(!part.fixed){
      const target=part.detached||part.returning?detached:movable
      for(const id of part.members)if(!target.includes(id))target.push(id)
    }
  }
  grab(id:number,to:Triple|null,action:'detach'|'replace'|undefined,at:Triple|undefined,r:Rig){
    if(!this.active)return false
    const choices=this.parts.filter(p=>!p.fixed&&p.members.has(id))
    if(!choices.length)return false
    const inv=r.mat[this.bone].clone().invert()
    const hit=at?v().fromArray(at).applyMatrix4(inv):null
    if(hit)choices.sort((a,b)=>a.center.clone().add(a.shift).distanceToSquared(hit)-b.center.clone().add(b.shift).distanceToSquared(hit))
    else if(action==='replace')choices.sort((a,b)=>Number(b.detached)-Number(a.detached))
    const part=(!hit&&!action&&this.selected&&choices.includes(this.selected))?this.selected:choices[0]
    this.selected=part
    if(action==='replace'&&(part.detached||!this.chest))part.move(v(),false)
    else if(action){
      const lift=this.chest?v(part.side*.135,.025,.15):this.cone!.n.clone().multiplyScalar(.11).addScaledVector(Z,.068)
      part.move(to?v().fromArray(to).applyMatrix4(inv).sub(part.center):lift,true)
    }else part.grab(hit,to?v().fromArray(to).applyMatrix4(inv):null)
    return true
  }
  update(dt:number,r:Rig){
    if(!this.active)return
    for(const part of this.parts){
      if(part.fixed)continue
      if(this.chest){
        const pivot=hinge(part.side),turn=part.side*this.spread
        const arc=part.center.clone().sub(pivot).applyAxisAngle(Y,turn).add(pivot).sub(part.center)
        part.update(dt,r.mat[this.bone],arc,turn,Y)
      }else{
        const {n,w}=this.cone!
        // Clear the bevel first. A simultaneous tilt and tangential
        // translation catches the lower edge on the stationary table.
        const lift=1-(1-this.spread)**3,turn=smooth(.18,1,this.spread)
        const spread=n.clone().multiplyScalar(lift*.030).addScaledVector(w,turn*.062)
        // Match the local crown of the head. The direction of the
        // incision's chord depends on which side the hinge was drawn.
        const upright=v(.08,.996,.018).normalize()
        const axis=n.clone().cross(upright).normalize()
        part.update(dt,r.mat[this.bone],spread,turn*n.angleTo(upright),axis)
      }
    }
  }
  dispose(){
    this.masks.release(this)
    for(const p of this.parts)for(const m of p.meshes){m.removeFromParent();m.geometry.dispose()}
    for(const m of this.owned)m.dispose()
  }
}
