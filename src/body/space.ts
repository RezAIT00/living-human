import type { Ctx, StructureRecord } from '../core/contracts'
import { Matrix4, SkinnedMesh, Vector3, type BufferGeometry } from 'three/webgpu'
import { bind, bones, ids, q, Rig, sides, smooth, tau, v, type Triple } from './rig'

export function organ(s:StructureRecord){
  const t=s.tissue, k=s.key
  if(t==='myocardium'||t==='valve'||/^(left|right)_(atrium|ventricle)$|pericardium|_blood_pool$/.test(k))return 'heart'
  if(t==='lung')return 'lung_'+s.side
  if(t.startsWith('kidney')||/_renal_(pelvis|calyces)$/.test(k))return 'kidney_'+s.side
  if(k==='diaphragm')return 'diaphragm'
  if(k==='tongue')return 'tongue'
  if(/hyoid_bone/.test(k))return 'hyoid'
  if(/thyroid_cartilage|larynx|cricoid_cartilage/.test(k))return 'larynx'
  if(t==='small_bowel')return 'bowel'
  if(t==='large_bowel')return 'colon'
  if(t==='gallbladder')return 'liver'
  if(['liver','stomach','spleen','bladder','pancreas'].includes(t))return t
  return ''
}

const spans:[string,string][]=[]
for(const side of sides){
  for(const [a,b] of [['thigh','shin'],['shin','foot'],['foot','toes'],['upperarm','forearm'],['forearm','hand'],['hand','middle1']]){
    spans.push([a+'_'+side,b+'_'+side])
  }
}
const spines=bones.slice(0,26).map(b=>b.name)
function closest(p:Vector3,pose:Record<string,Vector3>){
  let name='pelvis', d=Infinity
  for(const n of spines){
    const l=pose[n].distanceToSquared(p)
    if(l<d){d=l;name=n}
  }
  for(const [a,b] of spans){
    const line=v().subVectors(pose[b],pose[a])
    const t=v().subVectors(p,pose[a]).dot(line)/line.lengthSq()
    const l=line.multiplyScalar(Math.min(1,Math.max(t,0))).add(pose[a]).distanceToSquared(p)
    if(l<d){d=l;name=a}
  }
  return name
}
export function skinMesh(ctx:Ctx){
  let skin:SkinnedMesh|undefined
  ctx.scene.traverse(o=>{if(o.userData.cuttable && (o as SkinnedMesh).isSkinnedMesh)skin=o as SkinnedMesh})
  return skin
}
export function atVertex(g:BufferGeometry,i:number,r:Rig,m=new Matrix4()){
  const I=g.attributes.skinIndex,W=g.attributes.skinWeight
  const dst=m.elements
  dst.fill(0)
  for(let k=0;k<4;k++){
    const w=W.getComponent(i,k)
    if(w<=0)continue
    const src=16*I.getComponent(i,k)
    for(let j=0;j<16;j++)dst[j]+=w*r.matrices[src+j]
  }
  return m
}

const humerus=sides.map(s=>{
  const name='upperarm_'+s,axis=bind['forearm_'+s].clone().sub(bind[name])
  const length=axis.length()
  return {name,axis:axis.normalize(),length,index:ids[name]}
})
const twistMatrix=new Matrix4(),tmpRot=q(),tmpPos=v()
// Skin-only refinement for the continuous pronation used by the forearm
// shader. Replace just the two rotation contributions. Elbow and hand weights
// are still blended normally. The result remains affine and invertible.
export function atSkinVertex(g:BufferGeometry,i:number,r:Rig,m:Matrix4){
  const I=g.attributes.skinIndex,W=g.attributes.skinWeight,vid=g.attributes.vid
  const packed=g.userData.skinBones as Float32Array|undefined
  const left=g.attributes.position.getX(i)>0
  const ulna=left?'forearm_L':'forearm_R',radius=left?'radius_L':'radius_R'
  const upper=humerus[left?0:1]
  let wf=0,wr=0,wu=0
  const start=packed&&vid?Math.round(vid.getX(i))*8:-1
  if(packed&&start>=0&&start+7<packed.length){
    // Two RGBA texels per skin vertex, containing joint + 0.999 * weight.
    // Match the shader's affine position calculation without a W divide.
    const M=m.elements
    M.fill(0)
    for(let k=start;k<start+8;k++){
      const j=Math.floor(packed[k]),w=(packed[k]-j)/.999
      if(!w)continue
      if(j===ids[ulna])wf+=w
      else if(j===ids[radius])wr+=w
      else if(j===upper.index)wu+=w
      for(let l=0;l<15;l++)M[l]+=w*r.matrices[16*j+l]
    }
    M[15]=1
  }else{
    atVertex(g,i,r,m)
    for(let k=0;k<4;k++){
      const j=I.getComponent(i,k)
      if(j===ids[ulna])wf+=W.getComponent(i,k)
      else if(j===ids[radius])wr+=W.getComponent(i,k)
    }
  }
  if(wu){
    // Mirror the skin shader's gradual humeral twist. Keep the local
    // affine map so wound picking and inverse transforms agree at the
    // same vertex, including blends with the scapula and upper ribs.
    const {axis,length,name}=upper,o=bind[name],u=r.local[name]
    let twist=2*Math.atan2(u.x*axis.x+u.y*axis.y+u.z*axis.z,u.w)
    if(twist>Math.PI)twist-=tau
    if(twist< -Math.PI)twist+=tau
    const t=smooth(.10,.80,tmpPos.fromBufferAttribute(g.attributes.position,i).sub(o).dot(axis)/length)
    tmpRot.setFromAxisAngle(axis,(t-1)*twist)
    twistMatrix.makeRotationFromQuaternion(tmpRot)
    twistMatrix.setPosition(tmpPos.copy(o).applyQuaternion(tmpRot).negate().add(o))
    twistMatrix.premultiply(r.mat[name])
    const a=r.mat[name].elements,b=twistMatrix.elements
    for(let k=0;k<15;k++)m.elements[k]+=wu*(b[k]-a[k])
  }
  if(!wf||!wr)return m
  const rot=q().slerp(r.local[radius],wr/(wf+wr))
  const origin=bind[radius]
  const local=new Matrix4().makeRotationFromQuaternion(rot)
  local.setPosition(origin.clone().applyQuaternion(rot).negate().add(origin))
  const blend=local.premultiply(r.mat[ulna]).elements
  const f=r.mat[ulna].elements,z=r.mat[radius].elements
  for(let j=0;j<16;j++)m.elements[j]+=blend[j]*(wf+wr)-f[j]*wf-z[j]*wr
  return m
}


// Contact evaluation only needs the world height of each candidate.
// Decode the skin palette once and evaluate one matrix row. Use the
// same two continuous twist corrections as atSkinVertex above. Skin
// positions remain live, including a retracted or newly sutured lip.
export class SkinHeights{
  readonly index:Uint32Array
  private start:Uint32Array
  private joint:Uint16Array
  private weight:Float64Array
  private result:Float64Array
  private twist:{i:number,s:number,wu:number,wf:number,wr:number}[]=[]
  private m=new Matrix4()
  private p=v()
  private rot=q()
  private packed:boolean
  constructor(readonly g:BufferGeometry,index:ArrayLike<number>){
    const {vid,position}=g.attributes
    const packed=g.userData.skinBones as Float32Array|undefined
    this.packed=!!(packed&&vid)
    const n=index.length
    this.index=Uint32Array.from(index)
    this.start=new Uint32Array(n+1)
    this.joint=new Uint16Array(8*n)
    this.weight=new Float64Array(8*n)
    this.result=new Float64Array(n)
    if(!packed||!vid)return
    let k=0
    for(let i=0;i<n;i++){
      const j=index[i],s=position.getX(j)>0?0:1
      const at=8*Math.round(vid.getX(j))
      if(at<0||at+7>=packed.length){this.packed=false;return}
      const upper=humerus[s],ulna=s?ids.forearm_R:ids.forearm_L,radius=s?ids.radius_R:ids.radius_L
      let wu=0,wf=0,wr=0
      this.start[i]=k
      for(let l=at;l<at+8;l++){
        const bone=Math.floor(packed[l]),w=(packed[l]-bone)/.999
        if(!w)continue
        this.joint[k]=bone*16+1
        this.weight[k++]=w
        if(bone===upper.index)wu+=w
        if(bone===ulna)wf+=w
        if(bone===radius)wr+=w
      }
      if(wu||wf&&wr)this.twist.push({i,s,wu,wf,wr})
    }
    this.start[n]=k
  }
  sample(r:Rig){
    const {index,start,joint,weight,result,p,rot}=this
    const pos=this.g.attributes.position,P=pos.array,M=r.matrices
    if(!this.packed){
      for(let i=0;i<index.length;i++)result[i]=p.fromBufferAttribute(pos,index[i]).applyMatrix4(atSkinVertex(this.g,index[i],r,this.m)).y
      return result
    }
    for(let i=0;i<index.length;i++){
      const at=index[i]*3,x=P[at],y=P[at+1],z=P[at+2]
      let a=0,b=0,c=0,d=0
      for(let j=start[i];j<start[i+1];j++){
        const k=joint[j],w=weight[j]
        a+=w*M[k];b+=w*M[k+4];c+=w*M[k+8];d+=w*M[k+12]
      }
      result[i]=x*a+y*b+z*c+d
    }
    const angles=humerus.map(({axis,name})=>{
      const q=r.local[name]
      const t=2*Math.atan2(q.x*axis.x+q.y*axis.y+q.z*axis.z,q.w)
      return t>Math.PI?t-tau:t< -Math.PI?t+tau:t
    })
    for(const {i,s,wu,wf,wr} of this.twist){
      if(wu){
        const {name,axis,length}=humerus[s],o=bind[name]
        p.fromBufferAttribute(pos,index[i]).sub(o)
        const twist=(smooth(.1,.8,p.dot(axis)/length)-1)*angles[s]
        const a=r.mat[name].elements
        const initial=p.x*a[1]+p.y*a[5]+p.z*a[9]
        p.applyQuaternion(rot.setFromAxisAngle(axis,twist))
        result[i]+=wu*(p.x*a[1]+p.y*a[5]+p.z*a[9]-initial)
      }
      if(wf&&wr){
        const radius=s?'radius_R':'radius_L',ulna=s?'forearm_R':'forearm_L'
        const origin=bind[radius],f=r.mat[ulna].elements,z=r.mat[radius].elements
        p.fromBufferAttribute(pos,index[i])
        const prior=wf*(p.x*f[1]+p.y*f[5]+p.z*f[9]+f[13])+wr*(p.x*z[1]+p.y*z[5]+p.z*z[9]+z[13])
        p.sub(origin).applyQuaternion(rot.identity().slerp(r.local[radius],wr/(wf+wr))).add(origin)
        result[i]+=(wf+wr)*(p.x*f[1]+p.y*f[5]+p.z*f[9]+f[13])-prior
      }
    }
    return result
  }
}

// Bucket by both spatial location and dominant bone. Neighbouring fingers
// and closely apposed thighs may move apart by much more than a cell width.
// First test just the representatives, then refine in cells near the pick.
class SurfaceIndex{
  cells:number[][]=[]
  private spatial=new Map<number,number[][]>()
  private hash(x:number,y:number,z:number){return (y*128+x)*128+z}
  constructor(readonly g:BufferGeometry){
    const bins=new Map<number,number[]>(),p=g.attributes.position,j=g.attributes.skinIndex
    for(let i=0;i<p.count;i++){
      const h=(((j.getX(i)*256+Math.floor(55*p.getY(i)))*128+Math.floor(55*p.getX(i)))*128+Math.floor(55*p.getZ(i)))
      let bin=bins.get(h)
      if(!bin){
        bin=[];bins.set(h,bin);this.cells.push(bin)
        const key=this.hash(Math.floor(55*p.getX(i)),Math.floor(55*p.getY(i)),Math.floor(55*p.getZ(i)))
        let region=this.spatial.get(key)
        if(!region){region=[];this.spatial.set(key,region)}
        region.push(bin)
      }
      bin.push(i)
    }
    this.distances=new Float32Array(this.cells.length)
  }
  distances:Float32Array
  nearest(point:Vector3,r:Rig,inverse:boolean,twist=false){
    const sample=twist?atSkinVertex:atVertex
    const m=new Matrix4(),u=v(),g=this.g,P=g.attributes.position
    const distance=(i:number)=>{
      u.fromBufferAttribute(P,i)
      if(inverse)u.applyMatrix4(sample(g,i,r,m))
      return u.distanceToSquared(point)
    }
    let best=Infinity,winner=0
    const cells=this.cells
    if(!inverse){
      // Surface flow repeatedly queries neighbouring points. Rest-space
      // bins need no pose-dependent scan or per-vertex matrix evaluation.
      const x=Math.floor(point.x*55),y=Math.floor(point.y*55),z=Math.floor(point.z*55)
      for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++){
        const region=this.spatial.get(this.hash(x+dx,y+dy,z+dz))
        if(region)for(const bin of region)for(const i of bin){
          const d=distance(i)
          if(d<best){best=d;winner=i}
        }
      }
      if(best<.0004)return sample(g,winner,r,m)
    }
    for(let j=0;j<cells.length;j++){
      const i=cells[j][0]
      const d=this.distances[j]=distance(i)
      if(d<best){best=d;winner=i}
    }
    const cutoff=(Math.sqrt(best)+(inverse?.05:.032))**2
    for(let j=0;j<cells.length;j++)if(this.distances[j]<=cutoff){
      for(const i of cells[j]){
        const d=distance(i)
        if(d<best){best=d;winner=i}
      }
    }
    return sample(g,winner,r,m)
  }
}
export class Space{
  private surface?:SurfaceIndex
  constructor(readonly ctx:Ctx,readonly rig:Rig){}
  transform(p:Triple,id?:number,inverse=false):Triple{
    const a=this.ctx.services.anatomy,point=v().fromArray(p)
    const s=id?a?.byId(id):undefined
    const n=s&&(s.bone||organ(s))
    if(n&&n in ids){
      const m=this.rig.mat[n]
      return point.applyMatrix4(inverse?m.clone().invert():m).toArray()
    }
    // For a picked surface, reconstruct its blended matrix. Inverse skinning
    // uses the inverse of that sum rather than averaging inverse transforms.
    if(!s||s.tissue==='skin'){
      const surface=skinMesh(this.ctx),g=surface?.geometry
      if(g?.attributes.skinIndex){
        if(this.surface?.g!==g)this.surface=new SurfaceIndex(g)
        const m=this.surface.nearest(point,this.rig,inverse,!!(surface?.userData.forearmTwist||g.userData.skinBones))
        if(Math.abs(m.determinant())>1e-5)return point.applyMatrix4(inverse?m.invert():m).toArray()
      }
    }
    const nearest=closest(point,inverse?this.rig.pos:bind)
    const m=this.rig.mat[nearest]
    return point.applyMatrix4(inverse?m.clone().invert():m).toArray()
  }
}
