import { complete, Prepared } from './prepare'
import { ChestEnvelope,thoraxReach } from './chest'
import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Ray, Triangle, Vector3 } from 'three/webgpu'
import { MeshBVH } from 'three-mesh-bvh'
import { clamp, ids, mix, smooth, v, X, Y, type Triple } from './rig'

type Weights={indices:number[],weights:number[],vid?:number}
type Sample={p:Vector3,n:Vector3,u:number}
export type Edge=Sample & Weights & {across:Vector3,lip?:number,positive?:number,order?:number}
type Near={across:Vector3,u:number,d:number,n:Vector3,depth:number,distance:number}
type Crossing={a:number,b:number,t:number}
type Driver=Near & {idx:number,base:Vector3,side:number}

const index=(g:BufferGeometry,i:number)=>g.index?g.index.getX(i):i
const weights=(g:BufferGeometry,i:number):Weights=>{
  const idx=g.attributes.skinIndex,w=g.attributes.skinWeight
  return {
    vid:g.attributes.vid?.getX(i),
    indices:idx?[idx.getX(i),idx.getY(i),idx.getZ(i),idx.getW(i)]:[0,0,0,0],
    weights:w?[w.getX(i),w.getY(i),w.getZ(i),w.getW(i)]:[1,0,0,0]
  }
}
export function blend(a:Weights,b:Weights,t:number):Weights{
  const w=new Map<number,number>()
  for(const [entry,f] of [[a,1-t],[b,t]] as const){
    for(let i=0;i<4;i++){
      const k=entry.indices[i]
      w.set(k,(w.get(k)??0)+f*entry.weights[i])
    }
  }
  const top=[...w.entries()].sort((a,b)=>b[1]-a[1]).slice(0,4)
  const total=top.reduce((n,p)=>n+p[1],0)||1
  while(top.length<4)top.push([0,0])
  // The eight-weight texture is indexed by a discrete source vertex. Use
  // the same endpoint as the split's flat attributes for both wound lips.
  return {indices:top.map(p=>p[0]),weights:top.map(p=>p[1]/total),vid:(t<.5?a:b).vid}
}

// Build a query mesh for just the box swept by a blade. A six-bit outcode
// rejects a triangle only if all three vertices lie beyond the same face.
// The original index, material groups and current draw range stay intact.
export function queryRegion(g:BufferGeometry,box:Box3,ids?:Set<number>){
  return complete(regionSteps(g,box,ids))
}
export function *regionSteps(g:BufferGeometry,box:Box3,ids?:Set<number>){
  const p=g.attributes.position,I=g.attributes._structureid,src=g.index?.array
  const code=new Uint8Array(p.count),lo=box.min,hi=box.max
  for(let i=0;i<p.count;i++){
    if(!(i%16384))yield
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i)
    code[i]=(x<lo.x?1:x>hi.x?2:0)|(y<lo.y?4:y>hi.y?8:0)|(z<lo.z?16:z>hi.z?32:0)
  }
  const dst:number[]=[]
  for(let i=0,n=src?.length??p.count;i<n;i+=3){
    if(!(i%98304))yield
    const a=src?src[i]:i,b=src?src[i+1]:i+1,c=src?src[i+2]:i+2
    if(code[a]&code[b]&code[c])continue
    if(!ids||ids.has(I.getX(a)))dst.push(a,b,c)
  }
  if(!dst.length)return
  const result=new BufferGeometry().setAttribute('position',p).setIndex(dst)
  if(g.attributes.normal)result.setAttribute('normal',g.attributes.normal)
  return result
}

export class SkinSurface{
  tree:MeshBVH
  readonly g:BufferGeometry
  private complete?:SkinSurface
  constructor(readonly source:BufferGeometry,box?:Box3,region?:BufferGeometry){
    this.g=region??(box?queryRegion(source,box)??source:source)
    this.tree=new MeshBVH(this.g,{indirect:true,targetLeafSize:12})
  }
  project(point:Vector3,frontal=false,normal?:Vector3):{p:Vector3,n:Vector3}{
    const ray=frontal?new Ray(v(point.x,point.y,point.z+.12),v(0,0,-1)):null
    const front=ray&&this.tree.raycastFirst(ray,DoubleSide,0,.26)
    let hit=front||this.tree.closestPointToPoint(point)
    if(normal&&hit&&hit.distance>.0005){
      // Closest points alternate between opposite banks of a fold when
      // the blade is above the skin. Cast a short ray in the fitted tool
      // direction instead. Stop near the locally closest sheet.
      const offset=normal.dot(hit.point)-normal.dot(point)
      const height=Math.max(.002,offset+.018)
      const direct=new Ray(point.clone().addScaledVector(normal,height),normal.clone().negate())
      const projected=this.tree.raycastFirst(direct,DoubleSide,0,height+hit.distance+.012)
      if(projected&&projected.point.distanceToSquared(hit.point)<.024**2)hit=projected
    }
    if(this.g!==this.source&&!front&&(!hit||hit.distance>=.06)){
      this.complete??=new SkinSurface(this.source)
      return this.complete.project(point,frontal,normal)
    }
    if(!hit||hit.faceIndex==null)throw new Error('Empty skin surface')
    const face=hit.faceIndex
    const g=this.g,A=g.attributes
    const [a,b,c]=[0,1,2].map(j=>index(g,face*3+j))
    const xyz=(i:number)=>v().fromBufferAttribute(A.position,i)
    const tri=new Triangle(xyz(a),xyz(b),xyz(c))
    const mix=tri.getBarycoord(hit.point,v())
    const n=mix&&A.normal?v().fromBufferAttribute(A.normal,a).multiplyScalar(mix.x)
      .addScaledVector(v().fromBufferAttribute(A.normal,b),mix.y)
      .addScaledVector(v().fromBufferAttribute(A.normal,c),mix.z).normalize():tri.getNormal(v())
    return {p:hit.point,n}
  }
}

export class Path{
  readonly points:Sample[]=[]
  readonly box=new Box3()
  private readonly transverse:Vector3[]=[]
  private readonly segments:{start:Vector3,delta:Vector3,inv:number}[]=[]
  length=0; acrossLines=0
  // Local maximum cutting depth. The saw records the encounter for the
  // wall shader but is allowed to continue through the cortical surface.
  cortex?:Float32Array
  kerf?:Float32Array
  thickness?:Float32Array
  abdomen=false
  cranium=false
  thorax=false
  lateralChest=false
  get reach(){return this.thorax||this.abdomen?thoraxReach:.048}
  saw=false
  private stop=Infinity
  // Keep the split topology stable. During the superficial pass both lips
  // are coincident until the travelling tip reaches that material point.
  advance(fraction:number){
    this.stop=fraction>=1?Infinity:Math.max(0,fraction)*(this.length+.008)
  }
  get cutFraction(){return clamp(this.stop/this.length)}
  engaged(u:number){return this.stop===Infinity?1:smooth(0,.008,this.stop-u)}
  boneAt(u:number){
    if(!this.cortex)return Infinity
    const x=clamp(u/this.length)*(this.cortex.length-1)
    const i=Math.min(this.cortex.length-2,Math.floor(x))
    return mix(this.cortex[i],this.cortex[i+1],x-i)
  }
  atDepth(u:number,requested:number){
    const stop=this.saw?this.kerf:this.cortex
    if(this.thickness){
      const x=clamp(u/this.length)*(this.thickness.length-1)
      const i=Math.min(this.thickness.length-2,Math.floor(x))
      requested=Math.min(requested,mix(this.thickness[i],this.thickness[i+1],x-i))
    }
    if(!stop)return requested
    const x=clamp(u/this.length)*(stop.length-1)
    const i=Math.min(stop.length-2,Math.floor(x))
    return Math.min(requested,mix(stop[i],stop[i+1],x-i))
  }
  constructor(raw:Triple[],surface?:SkinSurface,frontal=false,skinStroke=false){
    const pairs=raw.filter(p=>p.every(Number.isFinite)).map(p=>v().fromArray(p))
    let normal:Vector3|undefined
    if(skinStroke&&surface&&pairs.length>1){
      const a=pairs[0],b=pairs.at(-1)!,c=pairs.length===2?a.clone().lerp(b,.5):pairs[pairs.length>>1]
      const normals=[a,c,b].map(p=>surface.project(p).n)
      const dir=normals[0].clone().add(normals[1]).add(normals[2]).normalize()
      if(normals.every(n=>dir.dot(n)>.65)){
        const major=Math.max(Math.abs(dir.x),Math.abs(dir.y),Math.abs(dir.z))
        if(major>.95)for(const key of ['x','y','z'] as const)dir[key]=Math.abs(dir[key])===major?Math.sign(dir[key]):0
        normal=dir
      }
    }
    // Put the supplied control points on the surface before subdividing.
    // Otherwise rays leaving the silhouette of a limb can abruptly
    // snap back to the closest point and reverse the end of the cut.
    if(skinStroke&&surface)for(const point of pairs)point.copy(surface.project(point,false,normal).p)
    const push=(point:Vector3,level=0):void=>{
      const {p,n}=surface?.project(point,frontal,level===0?normal:undefined)??{p:point,n:v(0,0,1)}
      const last=this.points.at(-1)
      if(last){
        const len=last.p.distanceTo(p)
        // At the throat and other deep folds, the nearest sheet changes
        // between samples. Reproject shorter chords along the surface.
        if(skinStroke&&surface&&len>.008&&level<4){
          push(last.p.clone().lerp(p,.5),level+1)
          return push(p,level+1)
        }
        if(len<.00025)return
        this.length+=len
      }
      this.points.push({p,n,u:this.length})
      this.box.expandByPoint(p)
    }
    for(let i=1;i<pairs.length;i++){
      const a=pairs[i-1],b=pairs[i]
      const count=clamp(Math.ceil(a.distanceTo(b)/.006),1,120)
      for(let j=0;j<count;j++)push(a.clone().lerp(b,j/count))
    }
    if(pairs.length)push(pairs[pairs.length-1])
    if(this.points.length<2||this.length<.001)throw new Error('Draw a longer incision')
    for(let j=1;j<this.points.length;j++){
      const start=this.points[j-1].p,delta=this.points[j].p.clone().sub(start)
      this.segments.push({start,delta,inv:1/delta.lengthSq()})
    }
    const t=this.points.at(-1)!.p.clone().sub(this.points[0].p).normalize()
    const middle=this.points[this.points.length>>1]
    // Transport a continuous frame along the wound. A single small triangle
    // at a crease must not swing a deep wall across the opposite lip.
    const radius=Math.min(.035,this.length*.21)
    const normals=this.points.map(({u})=>{
      const n=v()
      for(const s of this.points)n.addScaledVector(s.n,smooth(radius,0,Math.abs(s.u-u)))
      return n.normalize()
    })
    const straight=this.points.every(s=>s.p.clone().sub(this.points[0].p).cross(t).length()<.13*this.length)
    for(let i=0;i<this.points.length;i++){
      const a=this.points[Math.max(0,i-2)],b=this.points[Math.min(this.points.length-1,i+2)]
      const dir=straight?t.clone():b.p.clone().sub(a.p)
      this.points[i].n.copy(normals[i])
      this.transverse.push(dir.cross(normals[i]).normalize())
    }
    // Relaxed skin tension field: circumferential on trunk and limbs, turning
    // obliquely at shoulders and groin. Scalar anisotropy is a model parameter.
    const lines=Y.clone().cross(middle.n).normalize()
    if(lines.lengthSq()<.1)lines.copy(X)
    const arm=Math.abs(middle.p.x)>.16
    if(arm)lines.y=.17*Math.sign(middle.p.x)
    this.acrossLines=1-Math.abs(lines.normalize().dot(t))**2
  }
  nearest(p:Vector3):Near{
    const pts=this.points
    let best=Infinity,j=1,t=0
    for(let i=0;i<this.segments.length;i++){
      const {start,delta,inv}=this.segments[i]
      let x=p.x-start.x,y=p.y-start.y,z=p.z-start.z
      const w=(x*delta.x+y*delta.y+z*delta.z)*inv,f=clamp(w)
      x-=f*delta.x;y-=f*delta.y;z-=f*delta.z
      const d=x*x+y*y+z*z
      if(d<best){best=d;j=i+1;t=w}
    }
    const a=pts[j-1],b=pts[j]
    const u=mix(a.u,b.u,clamp(t,j===1?-10:0,j===pts.length-1?11:1))
    const n=a.n.clone().lerp(b.n,clamp(t)).normalize()
    const across=this.transverse[j-1].clone().lerp(this.transverse[j],clamp(t)).normalize()
    const diff=v().subVectors(p,a.p).addScaledVector(this.segments[j-1].delta,-clamp(t))
    const d=diff.dot(across)
    const depth=-diff.dot(n)
    return {u,n,across,d,depth,distance:Math.sqrt(best)}
  }
  taper(u:number){
    const t=clamp(u/this.length)
    if(this.thorax||this.abdomen)return 1-Math.abs(2*t-1)**(this.thorax?5:7)
    return (t===0||t===1)?0:Math.sin(Math.PI*t)**.75
  }
  halfWidth(depth:number,open:number){
    if(this.cranium)return .0019*clamp(open)
    const elastic=Math.min(this.length*.047,depth*.48)*mix(.32,1,this.acrossLines)
    const full=this.thorax?.050:this.abdomen?.045:Math.min(.032,elastic+Math.min(this.length*.218,depth*.86+.003))
    return mix(Math.min(.018,elastic),full,clamp(open))
  }
}

// Build a compact extension of the original vertex buffers. The source remains
// untouched for undo. Preserve normalization, skin palette, flat face indices,
// material groups, and relative morph target deltas.
function *extend(g:BufferGeometry,crossings:Crossing[],triangles:Uint32Array,groups:BufferGeometry['groups']){
  const dst=new BufferGeometry()
  const flat=new Set<string>(['_structureid','vid',...(g.userData.flat??[])])
  const mixes=crossings.map(e=>blend(weights(g,e.a),weights(g,e.b),e.t))
  function attr(a:BufferAttribute,key:string){
    const old=a.array,k=a.itemSize
    const ctor=old.constructor as new(n:number)=>typeof old
    const data=new ctor(old.length+crossings.length*k)
    data.set(old)
    const out=new BufferAttribute(data,k,a.normalized)
    for(let j=0;j<crossings.length;j++){
      const {a:i,b:h,t}=crossings[j]
      for(let m=0;m<k;m++){
        const val=key==='skinIndex'?mixes[j].indices[m]:key==='skinWeight'?mixes[j].weights[m]:
          flat.has(key)?a.getComponent(t<.5?i:h,m):mix(a.getComponent(i,m),a.getComponent(h,m),t)
        out.setComponent(a.count+j,m,val)
      }
    }
    return out
  }
  for(const [key,a] of Object.entries(g.attributes)){
    yield
    dst.setAttribute(key,attr(a as BufferAttribute,key))
  }
  for(const [key,attrs] of Object.entries(g.morphAttributes)){
    ;(dst.morphAttributes as Record<string,BufferAttribute[]>)[key]=attrs!.map(a=>attr(a as BufferAttribute,key))
  }
  dst.morphTargetsRelative=g.morphTargetsRelative
  dst.setIndex(new BufferAttribute(triangles,1))
  dst.groups=groups
  dst.userData={...g.userData}
  dst.boundingSphere=g.boundingSphere?.clone()??null
  if(dst.boundingSphere)dst.boundingSphere.radius+=.07
  return dst
}

const edgeOrder=(a:Edge,b:Edge)=>a.u-b.u||(a.order??0)-(b.order??0)
export class Split extends Prepared{
  private current!:BufferGeometry
  get geometry(){return this.current}
  // Each successful cut appends vertices to the same surface. All prior
  // indices still address the new mesh, so retain the sparse lip data and
  // drop the superseded full vertex/index buffers. The untouched original
  // belongs to the surface owner and must stay available for healing.
  replace(source:BufferGeometry,entries:Iterable<{split?:Split}>){
    let release=false
    for(const {split} of entries)if(split&&split.current===source){
      split.current=this.current
      release=true
    }
    if(release)source.dispose()
  }
  readonly drivers:Driver[]=[]
  private chest?:ChestEnvelope
  readonly line:Edge[]=[]
  private readonly inserted:Edge[]=[]
  get contour(){return !this.inserted.length?this.line:[...this.line,...this.inserted].sort(edgeOrder)}
  private vertices:Crossing[]=[]
  private sourceCount=0
  constructor(source:BufferGeometry,readonly path:Path,defer=false){
    super()
    this.initialize(this.build(source,path),defer)
  }
  private *build(source:BufferGeometry,path:Path){
    if(path.thorax){
      this.chest=new ChestEnvelope(source,true)
      yield* this.chest.prepare()
    }
    const buf=source.attributes.position,N=source.attributes.normal
    const area=path.box.clone().expandByScalar(Math.min(.12,.025+.45*path.length))
    const samples=new Array<Near|undefined>(buf.count)
    const pt=(i:number)=>v().fromBufferAttribute(buf,i)
    const point=v(),normal=v()
    for(let i=0;i<buf.count;i++){
      if(!(i%2048))yield
      point.fromBufferAttribute(buf,i)
      if(!area.containsPoint(point))continue
      // The dependent arm can lie within the retraction radius. It is
      // a different sheet, even where the two surfaces nearly touch.
      if(path.lateralChest&&source.attributes.skinIndex?.getX(i)===ids.upperarm_L)continue
      const f=path.nearest(point)
      if(f.distance>path.reach)continue
      if(N&&normal.fromBufferAttribute(N,i).dot(f.n)<.14)continue
      if(Math.abs(f.d)<1e-8)f.d=1e-8
      samples[i]=f
      if(f.u>0&&f.u<path.length&&f.distance<path.reach)this.drivers.push({...f,idx:i,base:point.clone(),side:Math.sign(f.d)})
    }
    const n=buf.count
    this.sourceCount=n
    const cuts=this.vertices,groups:BufferGeometry['groups']=[]
    const cross=new Map<number,number>()
    const edge=(i:number,j:number,side:number)=>{
      const a=Math.min(i,j),b=Math.max(i,j),k=a*n+b
      let at=cross.get(k)
      if(at===undefined){
        const h=samples[a]!,l=samples[b]!
        const t=clamp(h.d/(h.d-l.d),.000001,.999999)
        const p=pt(a).lerp(pt(b),t), f=path.nearest(p)
        const u=mix(h.u,l.u,t)
        at=n+cuts.length;cross.set(k,at)
        const w=blend(weights(source,a),weights(source,b),t)
        this.line.push({p,n:f.n,u,across:f.across,lip:at,...w})
        for(const sg of [-1,1]){
          this.drivers.push({...f,u,d:0,base:p,idx:n+cuts.length,side:sg})
          cuts.push({a,b,t})
        }
      }
      return at+(side>0?1:0)
    }
    const count=source.index?.count??n
    // Only crossed triangles change. Copy uninterrupted runs from the
    // original typed index in bulk and avoid a boxed array for the full skin.
    const src=source.index?.array
    let out=new Uint32Array(count+2048),size=0
    const copy=(from:number,to:number)=>{
      if(src)out.set(src.subarray(from,to),size)
      else for(let i=from;i<to;i++)out[size+i-from]=i
      size+=to-from
    }
    const partitions=source.groups.length?source.groups:[{start:0,count,materialIndex:0}]
    for(const g of partitions){
      const start=size
      let first=g.start
      for(let i=g.start;i<g.start+g.count;i+=3){
        if(!(i%49152))yield
        const a=src?src[i]:i,f=samples[a]
        if(!f)continue
        const b=src?src[i+1]:i+1,c=src?src[i+2]:i+2
        const h=samples[b],l=samples[c]
        if(!h||!l||Math.min(f.u,h.u,l.u)>=path.length||Math.max(f.u,h.u,l.u)<=0||
           Math.min(f.d,h.d,l.d)>0||Math.max(f.d,h.d,l.d)<0)continue
        copy(first,i);first=i+3
        if(size+9+count-first>out.length){
          const larger=new Uint32Array(out.length+Math.max(2048,out.length-count))
          larger.set(out);out=larger
        }
        // Sutherland-Hodgman in a local tangent frame, one duplicate intersection
        // per lip. Both child polygons preserve the parent winding.
        for(const side of [-1,1]){
          const poly:number[]=[]
          for(const [i,j] of [[a,b],[b,c],[c,a]]){
            const inside=samples[i]!.d*side>0
            if(inside)poly.push(i)
            if(inside!==(samples[j]!.d*side>0))poly.push(edge(i,j,side))
          }
          for(let j=2;j<poly.length;j++){
            out[size++]=poly[0];out[size++]=poly[j-1];out[size++]=poly[j]
          }
        }
      }
      copy(first,g.start+g.count)
      if(source.groups.length)groups.push({start,count:size-start,materialIndex:g.materialIndex})
    }
    this.current=yield* extend(source,cuts,out.subarray(0,size),groups)
    this.line.sort((a,b)=>a.u-b.u)
  }
  // Each new cut that crosses a split creates a pair of vertices on each
  // existing lip. Share all four with the old wall. Two stations have the
  // same undeformed position but lead into different quadrants, so never
  // draw a wall quad between them.
  connect(next:Split){
    if(!this.path.box.clone().expandByScalar(.005).intersectsBox(next.path.box))return false
    const side=new Map<number,number>()
    for(const e of this.contour)if(e.lip!==undefined){
      side.set(e.lip,-1);side.set(e.positive??e.lip+1,1)
    }
    const incoming=new Map<number,Edge[]>()
    for(const e of next.line){
      const {a,b}=next.vertices[e.lip!-next.sourceCount]
      const s=side.get(a)
      if(!s||s!==side.get(b))continue
      const key=Math.round(e.u*1e7)
      let pair=incoming.get(key)
      if(!pair)incoming.set(key,pair=[])
      pair[s>0?1:0]=e
    }
    let found=false
    for(const [neg,positive] of incoming.values()){
      if(!neg||!positive)continue
      const {p}=neg,near=this.path.nearest(p)
      const forward=near.n.clone().cross(near.across).dot(neg.across)>0?1:-1
      const second=neg.n.clone().cross(neg.across).dot(near.across)>0?1:-1
      const n=near.n.clone().add(neg.n).normalize()
      neg.order=-second;positive.order=second
      neg.n=positive.n=n
      for(const k of [0,1]){
        this.inserted.push({...neg,n,across:near.across,u:near.u,
          lip:neg.lip!+k,positive:positive.lip!+k,order:k?forward:-forward})
      }
      found=true
    }
    if(found)next.line.sort(edgeOrder)
    return found
  }

  // Propagate a later animation (cardiac contraction, gut wave, muscle
  // strain) to vertices created by this cut, including prior intersections.
  propagate(g:BufferGeometry,base:Float32Array){
    const p=g.attributes.position.array
    for(let i=0;i<this.vertices.length;i++){
      const {a,b,t}=this.vertices[i]
      for(let k=0;k<3;k++){
        const j=3*(i+this.sourceCount)+k,u=3*a+k,w=3*b+k
        p[j]=base[j]+mix(p[u]-base[u],p[w]-base[w],t)
      }
    }
  }
  restore(g=this.geometry){
    this.chest?.restore(g)
    const p=g.attributes.position
    for(const d of this.drivers)p.setXYZ(d.idx,d.base.x,d.base.y,d.base.z)
  }
  deform(half:number,g=this.geometry,combine=false){
    if(!combine)this.chest?.restore(g)
    const pos=g.attributes.position
    // Child vertices at a crossing inherit the motion of the precise edge
    // on which they were cut. An adjacent edge may belong to the other lip.
    if(combine)for(let k=0;k<this.vertices.length;k++){
      const {a,b,t}=this.vertices[k]
      pos.setXYZ(this.sourceCount+k,mix(pos.getX(a),pos.getX(b),t),mix(pos.getY(a),pos.getY(b),t),mix(pos.getZ(a),pos.getZ(b),t))
    }
    for(const d of this.drivers){
      const u=this.path.taper(d.u)*this.path.engaged(d.u)
      // Monotone, compact displacement. The last 28% eases to zero with
      // zero slope. Use true 3-D distance so unrelated patches behind a
      // folded incision cannot be carried along with a projected lip.
      const radius=clamp(half*2.15+.005,.014,this.path.reach)
      const t=clamp(d.distance/radius)
      const edge=d.d===0?1:(t<.72?1-t/.86:(1-t)**2/(.28*1.72))
      const move=half*u*edge
      const x=(combine?v().fromBufferAttribute(pos,d.idx):d.base.clone()).addScaledVector(d.across,d.side*move)
      x.addScaledVector(d.n,Math.min(.0019,.21*half)*u*edge*Math.exp(-Math.abs(d.d)/.004))
      // The superior cortex swings forwards as the manubrium rolls out.
      // Lift the attached skin and its cut margin together around the notch.
      if(this.chest){
        const h=d.base.y
        const upper=.009*smooth(1.345,1.37,h)*smooth(1.42,1.39,h)
        const lower=.004*smooth(1.21,1.232,h)*smooth(1.275,1.248,h)
        x.z+=(upper+lower)*smooth(.012,.044,half)*smooth(.06,.01,d.distance)
      }
      pos.setXYZ(d.idx,x.x,x.y,x.z)
    }
    this.chest?.shape(g,half)
    pos.needsUpdate=true
  }
}
