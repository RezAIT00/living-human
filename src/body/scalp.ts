import {BufferGeometry,DoubleSide,Float32BufferAttribute,Matrix4,SkinnedMesh,Uint16BufferAttribute,type Material,type Skeleton,type Vector3} from 'three/webgpu'
import {BodyMaterial} from '../render/shared'
import type {Ctx} from '../core/contracts'
import {clamp,ids,rad,smooth,v} from './rig'
import type {Split} from './incision'
import type {Wall} from './wall'

const thickness=.0056
type Vertex={i:number,p:Vector3,n:Vector3}
export class Scalp{
  readonly axis=v()
  readonly up=v()
  readonly normal=v()
  readonly root=v()
  readonly center=v()
  readonly underside:SkinnedMesh
  private span=0
  private inner=1
  private curve=0
  private theta=0
  private vertices:Vertex[]=[]
  private owns=false
  constructor(ctx:Ctx,split:Split,sk:Skeleton){
    const path=split.path,pts=path.points
    this.root.copy(pts[0].p)
    this.axis.subVectors(pts.at(-1)!.p,this.root)
    this.span=this.axis.length()
    this.axis.normalize()
    for(const s of pts)this.normal.add(s.n)
    this.normal.projectOnPlane(this.axis).normalize()
    this.up.crossVectors(this.normal,this.axis)
    const d=v(),mid=this.root.clone().addScaledVector(this.axis,.5*this.span)
    const profile=pts.map(s=>{
      d.subVectors(s.p,this.root)
      return [d.dot(this.axis),d.dot(this.up)] as const
    })
    const height=Math.max(...profile.map(p=>p[1]))
    this.center.copy(mid).addScaledVector(this.up,.5*height)
    const g=split.geometry,{position:P,normal:N}=g.attributes,idx=g.index!.array
    const index=new Map<number,number>()
    const middle=split.line[split.line.length>>1]
    this.inner=Math.sign(d.subVectors(this.center,middle.p).dot(middle.across))||1
    // Follow triangle adjacency from the inner lip up to the hinge line.
    // A projected outline can slice through an intact triangle, leaving a
    // long, thin bridge between the rolling flap and the stationary head.
    const parent=new Int32Array(P.count).fill(-1)
    const find=(i:number)=>{
      while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i]}
      return i
    }
    for(let i=0;i<P.count;i++){
      if(P.getY(i)<this.root.y-.04)continue
      d.fromBufferAttribute(P,i).sub(this.root)
      const y=d.dot(this.up)
      if(y>.003&&y<height+.026&&Math.abs(d.dot(this.axis)-.5*this.span)<.094&&d.dot(this.normal)>-.071)parent[i]=i
    }
    for(let j=0;j<idx.length;j++){
      const a=idx[j],b=idx[j%3===2?j-2:j+1]
      if(parent[a]>=0&&parent[b]>=0)parent[find(a)]=find(b)
    }
    const seed=middle.lip!+(this.inner>0?1:0)
    if(parent[seed]<0)throw new Error('No scalp triangles above the hinge')
    const component=find(seed)
    let highest=-Infinity
    for(let i=0;i<P.count;i++){
      d.fromBufferAttribute(P,i).sub(this.root)
      const x=d.dot(this.axis),y=d.dot(this.up),z=d.dot(this.normal)
      if(Math.abs(x-this.span*.5)>.089||y<-.01||y>height+.018||z<-.072)continue
      if(Math.abs(x-this.span*.5)<.012&&Math.abs(y)<.006)this.curve=Math.max(this.curve,z)
      if(parent[i]<0||find(i)!==component)continue
      const p=v().fromBufferAttribute(P,i),n=v().fromBufferAttribute(N,i)
      if(Math.abs(x-this.span*.5)<.008&&Math.abs(y-height*.5)<.006)highest=Math.max(highest,z)
      index.set(i,this.vertices.length)
      this.vertices.push({i,p,n})
    }
    this.curve=clamp(this.curve,0,.019)
    this.center.addScaledVector(this.normal,Number.isFinite(highest)?highest:.005)
    const triangles:number[]=[]
    for(let j=0;j<idx.length;j+=3){
      const a=index.get(idx[j]),b=index.get(idx[j+1]),c=index.get(idx[j+2])
      if(a!==undefined&&b!==undefined&&c!==undefined)triangles.push(c,b,a)
    }
    const back=new BufferGeometry(),xyz:number[]=[],uv:number[]=[],bones:number[]=[],weights:number[]=[]
    for(const {p,n} of this.vertices){
      d.copy(p).addScaledVector(n,-thickness)
      xyz.push(d.x,d.y,d.z)
      d.sub(this.root)
      uv.push(d.dot(this.axis),d.dot(this.up));bones.push(ids.head,0,0,0);weights.push(1,0,0,0)
    }
    back.setIndex(triangles)
    back.setAttribute('position',new Float32BufferAttribute(xyz,3))
    back.setAttribute('restPosition',new Float32BufferAttribute(xyz,3))
    back.setAttribute('depth',new Float32BufferAttribute(new Float32Array(xyz.length/3).fill(thickness),1))
    back.setAttribute('uv',new Float32BufferAttribute(uv,2))
    back.setAttribute('skinIndex',new Uint16BufferAttribute(bones,4))
    back.setAttribute('skinWeight',new Float32BufferAttribute(weights,4))
    const shared:Material|undefined=ctx.scene.userData.scalpMaterial?.()
    this.owns=!shared
    const material=shared??new BodyMaterial({color:0xd4a598,roughness:.39,side:DoubleSide},{structures:false})
    const mesh=this.underside=new SkinnedMesh(back,material)
    mesh.bind(sk,new Matrix4());mesh.name='scalp-flap';mesh.userData.fragment='scalp-flap'
    mesh.frustumCulled=false;mesh.castShadow=mesh.receiveShadow=true
    mesh.visible=false;ctx.scene.add(mesh)
  }
  // Roll the first 14 mm around a finite radius. Beyond the curved hinge
  // the scalp turns as a single sheet. The hinge follows the skull rather
  // than cutting straight through the temple between the two endpoints.
  private turn(p:Vector3,n?:Vector3){
    if(!this.theta)return
    const d=p.clone().sub(this.root)
    const x=d.dot(this.axis),y=d.dot(this.up)
    if(y<=0)return
    const crown=this.curve*4*clamp(x/this.span)*(1-clamp(x/this.span))
    const z=d.dot(this.normal)-crown,r=.014/this.theta
    const a=Math.min(y/.014,1)*this.theta,t=Math.max(0,y-.014)
    const c=Math.cos(a),s=Math.sin(a)
    p.addScaledVector(this.up,(r-z)*s+t*c-y)
    p.addScaledVector(this.normal,(r-z)*(1-c)+t*s)
    n?.applyAxisAngle(this.axis,a)
  }
  restore(skin:BufferGeometry){
    const {position:P,normal:N}=skin.attributes
    for(const {i,p,n} of this.vertices){
      P.setXYZ(i,p.x,p.y,p.z)
      N.setXYZ(i,n.x,n.y,n.z)
    }
    P.needsUpdate=N.needsUpdate=true
  }
  shape(skin:BufferGeometry,wall:Wall,stage:number){
    this.theta=139*rad*smooth(.18,.65,stage)
    const {position:P,normal:N}=skin.attributes,base=this.underside.geometry
    const {position:B}=base.attributes
    const p=v(),n=v()
    for(const [j,{i,n:normal}] of this.vertices.entries()){
      p.fromBufferAttribute(P,i);n.copy(normal)
      this.turn(p,n)
      P.setXYZ(i,p.x,p.y,p.z);N.setXYZ(i,n.x,n.y,n.z)
      p.addScaledVector(n,-thickness)
      B.setXYZ(j,p.x,p.y,p.z)
    }
    const g=wall.mesh.geometry,q=g.attributes.position
    const first=this.inner>0?q.count/2:0
    for(let k=first;k<first+q.count/2;k++){
      p.fromBufferAttribute(q,k)
      this.turn(p)
      q.setXYZ(k,p.x,p.y,p.z)
    }
    this.underside.visible=this.theta>0
    P.needsUpdate=N.needsUpdate=B.needsUpdate=q.needsUpdate=true
    base.computeVertexNormals();g.computeVertexNormals()
  }
  dispose(){
    const m=this.underside
    m.removeFromParent()
    if(this.owns)(m.material as Material).dispose()
    m.geometry.dispose()
  }
}
