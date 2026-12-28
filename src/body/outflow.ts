import { BufferAttribute, BufferGeometry, DoubleSide, DetachedBindMode, Matrix4, SkinnedMesh, type Material, type Skeleton, type Vector3 } from 'three/webgpu'
import type { Ctx, Services } from '../core/contracts'
import { BodyMaterial } from '../render/shared'
import { ids, smooth, tau, v, X } from './rig'
import type { Passage } from './passage'
import type { Exclusions } from './exclude'

// Start at the two contours shared with the arch or the bifurcation.
// A breadth-first walk recovers the original loft stations even when
// mesh compression has permuted every vertex. At an interior station
// there are two separate cycles, one for the wall and one for the lumen.
type Vertex={i:number,p:Vector3,links:Set<Vertex>,row:number,outer:boolean,turn:number}
type Face=[Vertex,Vertex,Vertex]
type Row={vertices:Vertex[],center:Vector3,normal:Vector3,length:number}
type Surface='exterior'|'intima'|'wall'
type Piece={mesh:SkinnedMesh,free:boolean,vertices:Vertex[]}
type Vessel={rows:Row[],cut:number,bend:number,pieces:Piece[],seat?:Vector3}
const key=(p:Vector3)=>p.x+':'+p.y+':'+p.z
function extract(a:Services['anatomy'],name:string,distal:string,cut:number){
  const id=a.byKey(name)?.id,adj=a.byKey(distal)?.id
  if(!id||!adj)return
  const chunk=a.chunks.find(c=>c.chunk.lod===0&&c.chunk.structures.includes(id))
  const neighbor=a.chunks.find(c=>c.chunk.lod===0&&c.chunk.structures.includes(adj))
  if(!chunk||!neighbor)return
  const g=chunk.geometry
  if(!g.index)return
  const P=g.attributes.restPosition??g.attributes.position,I=g.attributes._structureid
  const Q=neighbor.geometry.attributes,rest=Q.restPosition??Q.position
  const rim=new Set<string>(),p=v()
  for(let i=0;i<rest.count;i++)if(Q._structureid.getX(i)===adj)rim.add(key(p.fromBufferAttribute(rest,i)))
  const byIndex=new Map<number,Vertex>()
  let band:Vertex[]=[]
  for(let i=0;i<I.count;i++)if(I.getX(i)===id){
    const point=v().fromBufferAttribute(P,i)
    const t:Vertex={i,p:point,links:new Set(),row:-1,outer:false,turn:0}
    if(rim.has(key(point))){t.row=0;band.push(t)}
    byIndex.set(i,t)
  }
  const index=g.index.array,faces:{face:Face,at:number}[]=[]
  for(let j=0;j<index.length;j+=3)if(I.getX(index[j])===id){
    const u=byIndex.get(index[j])!,b=byIndex.get(index[j+1])!,c=byIndex.get(index[j+2])!
    u.links.add(b).add(c);b.links.add(c).add(u);c.links.add(u).add(b)
    faces.push({face:[u,b,c],at:j/3})
  }
  const rows:Row[]=[]
  while(band.length){
    const next:Vertex[]=[],center=v(),normal=v()
    for(const t of band){
      center.add(t.p)
      for(const other of t.links)if(other.row<0){other.row=rows.length+1;next.push(other)}
    }
    center.divideScalar(band.length)
    rows.push({vertices:band,center,normal,length:0})
    band=next
  }
  if(rows.length<=cut+2||[...byIndex.values()].some(t=>t.row<0))return
  const split=rows[cut],center=split.center
  const cycle=new Set([split.vertices[0]])
  for(const t of cycle)for(const d of t.links)if(d.row===cut)cycle.add(d)
  const r1=Array.from(cycle),r2=split.vertices.filter(t=>!cycle.has(t))
  if(r1.length<6||r2.length<6)return
  const radius=(r:Vertex[])=>r.reduce((s,t)=>s+t.p.distanceTo(center),0)/r.length
  const [outside,inside]=radius(r1)>radius(r2)?[r1,r2]:[r2,r1]
  for(const t of outside)t.outer=true
  // Follow both sides to their ends. The interior remaining in the
  // thorax must be lined as well, otherwise one sees the adventitia
  // of the opposite wall through the cut.
  for(const step of [-1,1])for(let j=cut+step;j>=0&&j<rows.length;j+=step){
    const row=rows[j],prev=rows[j-step]
    row.length=prev.length+prev.center.distanceTo(row.center)
    for(const t of row.vertices){
      for(const d of t.links)if(d.row===j-step){t.outer=d.outer;break}
    }
  }
  const tangent=rows[cut-1].center.clone().sub(rows[cut+1].center).normalize()
  const U=outside[0].p.clone().sub(center).normalize()
  const across=outside.reduce((best,t)=>Math.abs(p.subVectors(t.p,center).dot(U))<Math.abs(v().subVectors(best.p,center).dot(U))?t:best)
  const A=split.normal.crossVectors(U,p.subVectors(across.p,center)).normalize()
  if(A.dot(tangent)<0)A.negate()
  const V=v().crossVectors(A,U).normalize()
  for(const t of byIndex.values()){
    p.subVectors(t.p,rows[t.row].center)
    t.turn=(1+Math.atan2(p.dot(V),p.dot(U))/tau)%1
  }
  const rotate=(ring:Vertex[])=>{
    ring.sort((a,b)=>a.turn-b.turn)
    if(ring.at(-1)!.turn>1-ring[0].turn)ring.unshift(ring.pop()!)
  }
  rotate(outside);rotate(inside)
  const lid:Face[]=[],shell:Face[]=[],lining:Face[]=[],hidden:number[]=[]
  const fixedInterior:Face[]=[],fixedExterior:Face[]=[]
  // The pulmonary mesh has sixteen points per circumference. Preserve
  // every native sample and add three cubic samples along each interval
  // of the incision. Share these vertices with all four incident strips.
  const arcs=new Map<Vertex,Map<Vertex,Vertex[]>>()
  const refine=(ring:Vertex[])=>{
    const n=ring.length
    if(n>=30)return ring
    const result:Vertex[]=[]
    const add=(a:Vertex,b:Vertex,p:Vertex[])=>{
      if(!arcs.has(a))arcs.set(a,new Map())
      arcs.get(a)!.set(b,p)
    }
    for(let i=0;i<n;i++){
      const a=ring[i],b=ring[(i+1)%n],u=ring[(i+n-1)%n],w=ring[(i+2)%n]
      const samples=[.25,.5,.75].map(f=>{
        const point=a.p.clone().lerp(b.p,f*f*(3-2*f))
          .addScaledVector(v().subVectors(b.p,u.p),.5*f*(1-f)**2)
          .addScaledVector(v().subVectors(a.p,w.p),.5*f*f*(1-f))
        const turn=(a.turn+f*((1+b.turn-a.turn)%1))%1
        return {...(f<.5?a:b),p:point,turn}
      })
      add(a,b,samples);add(b,a,samples.slice().reverse())
      result.push(a,...samples)
    }
    return result
  }
  const outerLip=refine(outside),innerLip=refine(inside)
  // Stitch the two rings even where their sample counts differ. The
  // cross-section is an annulus, never a disk spanning the bore.
  let x=0,y=0
  const m=outerLip.length,n=innerLip.length
  while(x<m||y<n){
    const b=outerLip[x%m],d=innerLip[y%n]
    if((2*x+1)*n<=(2*y+1)*m)lid.push([b,outerLip[++x%m],d])
    else lid.push([b,innerLip[++y%n],d])
  }
  for(const {face,at} of faces){
    const fixed=face.every(t=>t.row<=cut),outer=face.some(t=>t.outer)
    if(fixed&&outer&&(!arcs.size||!face.some(t=>t.row===cut)))continue
    hidden.push(at)
    const list=fixed?(outer?fixedExterior:fixedInterior):(outer?shell:lining)
    let divided=false
    for(let j=0;j<3;j++){
      const a=face[j],b=face[(j+1)%3],c=face[(j+2)%3]
      const arc=arcs.get(a)?.get(b)
      if(!arc)continue
      let last=a
      for(const t of arc){list.push([last,t,c]);last=t}
      list.push([last,b,c])
      divided=true
      break
    }
    if(!divided)list.push(face)
  }
  return {id,g,rows,shell,lining,lid,hidden,fixedInterior,fixedExterior}
}

function surface(base:BufferGeometry,id:number,faces:Face[],free:boolean,kind:Surface,rows:Row[]){
  const vertices:Vertex[]=[],lookup=new Map<Vertex,number>(),indices:number[]=[]
  for(const f of faces)for(const t of f){
    let i=lookup.get(t)
    if(i===undefined){i=vertices.length;lookup.set(t,i);vertices.push(t)}
    indices.push(i)
  }
  const g=new BufferGeometry(),n=vertices.length,P=new Float32Array(3*n)
  const J=new Uint16Array(n*4),W=new Float32Array(n*4),UV=new Float32Array(n*2)
  const joint=base.attributes.skinIndex,weight=base.attributes.skinWeight
  for(let i=0;i<n;i++){
    const t=vertices[i]
    t.p.toArray(P,i*3)
    if(free){J[4*i]=ids.heart;W[4*i]=1}
    else for(let j=0;j<4;j++){
      J[4*i+j]=joint.getComponent(t.i,j);W[4*i+j]=weight.getComponent(t.i,j)
    }
    UV[2*i]=t.turn
    UV[2*i+1]=kind==='wall'?+t.outer:rows[t.row].length
  }
  g.setIndex(indices)
  g.setAttribute('position',new BufferAttribute(P,3))
  g.setAttribute('restPosition',new BufferAttribute(P.slice(),3))
  g.setAttribute('_structureid',new BufferAttribute(new Float32Array(n).fill(id),1))
  g.setAttribute('_radius',new BufferAttribute(new Float32Array(n),1))
  g.setAttribute('skinIndex',new BufferAttribute(J,4));g.setAttribute('skinWeight',new BufferAttribute(W,4))
  g.setAttribute('uv',new BufferAttribute(UV,2))
  g.computeVertexNormals()
  g.setAttribute('restNormal',g.attributes.normal.clone())
  return {g,vertices}
}

export class Outflows{
  readonly vessels:Vessel[]=[]
  private owned=new Set<Material>()
  private unlink:(()=>void)[]=[]
  private last=0
  constructor(private ctx:Ctx,private masks:Exclusions,sk:Skeleton,passage?:Passage){
    const a=ctx.services.anatomy!
    const hidden=new Map<BufferGeometry,Uint8Array>()
    const build=(key:string,neighbor:string,cut:number,bend:number)=>{
      const data=extract(a,key,neighbor,cut)
      if(!data)return
      const {g:base,id,rows}=data
      let mask=hidden.get(base)
      if(!mask)hidden.set(base,mask=new Uint8Array(base.index!.count/3))
      for(const i of data.hidden)mask[i]=1
      const pieces:Piece[]=[]
      const attach=(faces:Face[],free:boolean,kind:Surface)=>{
        const {g,vertices}=surface(base,id,faces,free,kind,rows)
        const user=ctx.scene.userData
        let material:Material=kind==='exterior'?user.fragmentMaterial?.('artery'):user.vesselCutMaterial?.(kind)
        if(!material){
          material=new BodyMaterial({side:DoubleSide,color:kind==='wall'?0xd59679:kind==='intima'?0x6c2019:0xab5042,roughness:.33})
          this.owned.add(material)
        }
        const mesh=new SkinnedMesh(g,material)
        mesh.name=key+'-'+(free?'heart-':'thorax-')+kind
        mesh.userData.fragment=mesh.name
        mesh.bindMode=DetachedBindMode;mesh.bind(sk,new Matrix4())
        mesh.matrixAutoUpdate=false;mesh.frustumCulled=false
        mesh.castShadow=mesh.receiveShadow=true
        pieces.push({mesh,free,vertices})
        if(free&&passage)this.unlink.push(passage.append(g.attributes.position as BufferAttribute))
        ctx.scene.add(mesh)
      }
      // The HRA pulmonary annulus is posterior to the centreline from
      // the bifurcation donor. Seat the relaxed root around the measured
      // valve centre, keeping the attached loft exact on replacement.
      const valve=key==='pulmonary_trunk'&&a.byKey('pulmonary_valve')
      const seat=valve?v().fromArray(valve.centroid).sub(rows.at(-4)!.center):undefined
      this.vessels.push({rows,cut,bend,pieces,seat})
      attach(data.shell,true,'exterior')
      attach(data.lining,true,'intima')
      attach(data.lid,true,'wall')
      attach(data.lid.map(([a,b,c])=>[a,c,b]),false,'wall')
      attach(data.fixedInterior,false,'intima')
      if(data.fixedExterior.length)attach(data.fixedExterior,false,'exterior')
    }
    try{
      build('ascending_aorta','aortic_arch',5,.82)
      build('pulmonary_trunk','bifurcation_of_pulmonary_trunk',4,1.48)
      for(const [g,mask] of hidden)this.masks.apply(this,g,mask)
    }catch(e){this.dispose();throw e}
  }
  // Once free of distal tension the upper arch and the backward bend
  // of the pulmonary trunk relax. Integrate the new tangent along the
  // centreline. Preserve the cross-sections, arc lengths and basal rings.
  update(lift:number){
    const amount=smooth(.01,.105,lift)
    if(amount===this.last)return
    this.last=amount
    const p=v(),d=v()
    for(const {rows,cut,bend,pieces,seat} of this.vessels){
      const start=Math.max(cut+1,rows.length-5),span=rows[start].length
      const map:Vector3[]=[],angles:number[]=[],radii:number[]=[]
      for(let j=rows.length-1;j>=cut;j--){
        const r=rows[j],f=1-r.length/span
        const angle=angles[j]=bend*amount*Math.max(0,f)
        const center=map[j]=r.center.clone()
        if(j<start){
          d.subVectors(r.center,rows[j+1].center).applyAxisAngle(X,.5*(angle+angles[j+1]))
          center.copy(map[j+1]).add(d)
        }
      }
      if(seat)for(let j=cut;j<rows.length;j++){
        map[j].addScaledVector(seat,amount)
        // Taper the pulmonary sinuses into the narrow trunk beyond the
        // cusps. Apply the same radial scale to the endothelium.
        const r=rows[j],span=rows.at(-4)!.length-r.length
        const radius=r.vertices.find(t=>t.outer)!.p.distanceTo(r.center)
        radii[j]=1+amount*smooth(.014,.006,span)*(.0148/radius-1)
      }
      for(const {mesh,vertices,free} of pieces)if(free){
        const g=mesh.geometry,P=g.attributes.position
        for(let i=0;i<vertices.length;i++){
          const t=vertices[i],j=t.row
          p.subVectors(t.p,rows[j].center).multiplyScalar(radii[j]??1).applyAxisAngle(X,angles[j]).add(map[j])
          P.setXYZ(i,p.x,p.y,p.z)
        }
        P.needsUpdate=true;g.computeVertexNormals()
      }
    }
  }
  dispose(){
    this.masks.release(this)
    for(const remove of this.unlink)remove()
    for(const {pieces} of this.vessels)for(const {mesh} of pieces){mesh.removeFromParent();mesh.geometry.dispose()}
    for(const material of this.owned)material.dispose()
  }
}
