import { complete } from './prepare'
import { BufferAttribute, BufferGeometry, CatmullRomCurve3, DoubleSide, Float32BufferAttribute, Mesh, SkinnedMesh, Matrix4, Skeleton, Color, TubeGeometry } from 'three/webgpu'
import { atSkinVertex, atVertex } from './space'
import type { Rig } from './rig'
import type { Bleeder } from './cuts'
import { BodyMaterial } from '../render/shared'
import type { Wound } from '../core/contracts'
import { blend, type Edge, Path, Split } from './incision'
import { clamp, mix, smooth, tau, v } from './rig'

type Station=Edge & {flank:Edge['across'],rise:Edge['n']}
type SkinHook=(builder:unknown)=>{before():void,after(builder:unknown):void}|null
function attachHook(material:BodyMaterial,hook?:SkinHook){
  if(!hook)return material
  const setup=material.setupPosition.bind(material)
  material.setupPosition=builder=>{
    const skin=hook(builder)
    skin?.before()
    const result=setup(builder)
    skin?.after(builder)
    return result
  }
  return material
}
function interpolate(a:Station,b:Station,t:number):Station{
  return {
    p:a.p.clone().lerp(b.p,t), n:a.n.clone().lerp(b.n,t).normalize(), across:a.across.clone().lerp(b.across,t).normalize(),
    flank:a.flank.clone().lerp(b.flank,t),rise:a.rise.clone().lerp(b.rise,t),
    u:mix(a.u,b.u,t),...blend(a,b,t)
  }
}
function resample(line:Edge[],path:Path,moving:boolean){
  const out:Station[]=[]
  for(const edge of line){
    // The skinned lip is straight between consecutive crossings. Re-evaluating
    // the taper between them would leave a slit near the first triangle.
    const taper=path.taper(edge.u)
    const b:Station={...edge,flank:edge.across.clone().multiplyScalar(taper),rise:edge.n.clone().multiplyScalar(taper)}
    const a=out.at(-1)
    if(!a){out.push(b);continue}
    if(a.p.distanceToSquared(b.p)<1e-13){if(edge.order===1)out.push(b);continue}
    // A vid selects one discrete eight-weight record. An interpolated
    // station would follow only one end during pronation and crack the
    // rim. Keep the exact topology of the lip in that case.
    const steps=edge.vid!==undefined||moving?1:clamp(Math.ceil(a.p.distanceTo(b.p)/.0016),1,100)
    for(let i=1;i<steps;i++)out.push(interpolate(a,b,i/steps))
    out.push(b)
  }
  return out
}

function fallback(d:number,u:number,side:number){
  const lobule=Math.sin(u*1337+2*Math.sin(d*1200+side))*Math.sin(1690*d+1.2*Math.cos(u*320))
  const t=d+.00022*lobule
  const c=new Color(t<.00019?0xe3b086:t<.0014?0xac6658:t<.008?0xe4a652:t<.009?0xada18e:0x8d3430)
  return c.multiplyScalar((.87+.18*lobule)*Math.exp(-46*d))
}

// A wall is one continuous skinned surface around both lips and the trough.
// The outer row shares the clipping intersections and their bone weights.
export class Wall {
  readonly mesh:SkinnedMesh
  readonly fallback=new BodyMaterial({vertexColors:true,roughness:.47,side:DoubleSide},{structures:false})
  line:Station[]=[]
  depths:number[]=[]
  private nearest:number[]=[]
  private frame=new Matrix4()
  private gravity=v()
  private perpendicular=v()
  clips:SkinnedMesh[]=[]
  constructor(readonly wound:Wound,sk:Skeleton,readonly hook?:SkinHook){
    attachHook(this.fallback,hook)
    this.mesh=new SkinnedMesh(new BufferGeometry(),this.fallback)
    this.mesh.name='wound-'+wound.id
    this.mesh.bind(sk,new Matrix4())
    this.mesh.frustumCulled=false
    this.mesh.castShadow=true;this.mesh.receiveShadow=true
    this.mesh.userData.bleeders=[]
  }
  rebuild(split:Split,depth=this.wound.depthM){
    complete(this.build(split,depth))
  }
  *build(split:Split,depth:number){
    this.depths=[0,.00012,.0003,.00063,.001,.0015,.002,.003,.004,.005,.006].filter(d=>d<depth)
    for(let d=.0083;d<depth;d+=.0023)this.depths.push(d)
    this.depths.push(depth)
    this.line=resample(split.contour,split.path,!!this.mesh.userData.structure)
    const cols=this.line.length, rows=this.depths.length
    const flow=this.mesh.userData.flow=new Float32Array(3*split.path.points.length)
    this.nearest=split.path.points.map(({u,n},k)=>{
      const j=this.line.reduce((best,p,i)=>Math.abs(p.u-u)<Math.abs(this.line[best].u-u)?i:best,0)
      this.gravity.set(0,-1,0).projectOnPlane(n).normalize().toArray(flow,3*k)
      return j*rows
    })
    this.mesh.userData.rows=rows
    this.mesh.userData.columns=cols
    const g=new BufferGeometry()
    const uv:number[]=[],rgb:number[]=[],indices:number[]=[],sides:number[]=[],levels:number[]=[],joints:number[]=[],weights:number[]=[],vid:number[]=[]
    for(const side of [-1,1]){
      for(let i=0;i<cols;i++){
        if(!(i%32))yield
        const edge=this.line[i]
        for(let j=0;j<rows;j++){
          const d=this.depths[j],k=levels.length
          if(i&&j&&edge.order!==1){
            const a=k-rows-1,b=k-rows,c=k-1
            if(side<0)indices.push(a,c,k,a,k,b)
            else indices.push(a,k,c,a,b,k)
          }
          uv.push(edge.u,d)
          rgb.push(...fallback(d,edge.u,side).toArray())
          levels.push(d);sides.push(side)
          if(edge.vid!==undefined)vid.push(edge.vid)
          joints.push(...edge.indices);weights.push(...edge.weights)
        }
      }
    }
    if(this.mesh.userData.solid){
      // A deep cut in parenchyma stops within the tissue. Join its last
      // two rows with triangles which follow the lips through deformation.
      const offset=cols*rows
      for(let i=1;i<cols;i++)if(this.line[i].order!==1){
        const a=i*rows-1,b=a+offset,c=a+rows,d=b+rows
        indices.push(a,b,d,a,d,c)
      }
    }
    g.setAttribute('position',new BufferAttribute(new Float32Array(levels.length*3),3))
    g.setAttribute('restPosition',new BufferAttribute(new Float32Array(levels.length*3),3))
    g.setAttribute('uv',new Float32BufferAttribute(uv,2))
    g.setAttribute('color',new Float32BufferAttribute(rgb,3))
    g.setAttribute('depth',new Float32BufferAttribute(levels,1))
    g.setAttribute('side',new Float32BufferAttribute(sides,1))
    g.setAttribute('skinIndex',new BufferAttribute(new Uint16Array(joints),4))
    g.setAttribute('skinWeight',new Float32BufferAttribute(weights,4))
    if(vid.length===levels.length){
      g.setAttribute('vid',new Float32BufferAttribute(vid,1))
      g.userData.skinBones=split.geometry.userData.skinBones
    }
    g.setIndex(indices)
    this.mesh.geometry.dispose()
    this.mesh.geometry=g
    g.userData.skinBones=split.geometry.userData.skinBones
    this.mesh.userData.cavity=new Float32Array(8*clamp(Math.ceil(split.path.length/.0015)+1,2,48))
  }
  // Gravity at each original path sample, in the skin's undeformed tangent
  // plane. Use the inverse transpose for the surface normal, then pull the
  // downhill direction back through the linear map (never the translation).
  surfaceFlow(path:Path,r:Rig){
    const g=this.mesh.geometry,m=this.frame,flow=this.mesh.userData.flow
    for(let j=0;j<this.nearest.length;j++){
      const idx=this.nearest[j]
      if(g.userData.skinBones)atSkinVertex(g,idx,r,m)
      else atVertex(g,idx,r,m)
      m.invert().transpose()
      const normal=this.perpendicular.copy(path.points[j].n).transformDirection(m)
      const downhill=this.gravity.set(0,-1,0).projectOnPlane(normal)
      if(downhill.lengthSq()<1e-8)downhill.setScalar(0)
      else downhill.transformDirection(m.transpose())
      downhill.toArray(flow,j*3)
    }
  }
  shape(path:Path,half:number,skin?:BufferGeometry){
    const g=this.mesh.geometry, pos=g.attributes.position, rest=g.attributes.restPosition
    if(!pos)return
    const temp=v(),bias=v(),corner=v(),opening=this.mesh.userData.aperture??0
    const full=this.depths.at(-1)!
    this.mesh.userData.cutFraction=path.cutFraction
    let k=0
    for(const side of [-1,1]){
      for(const edge of this.line){
        // At either end of the abdominal cut, turn the wall under the
        // lip and join it at the inner layer rather than leaving a hole.
        const end=Math.min(edge.u,path.length-edge.u)
        const aperture=path.abdomen?opening*smooth(.015,.032,end):opening
        const pass=path.engaged(edge.u),lift=pass*Math.min(.0019,.21*half)
        const taper=edge.flank.length()
        const natural=path.atDepth(edge.u,this.wound.depthM)
        const cortex=path.saw?path.boneAt(edge.u):Infinity
        const blade=path.thorax&&cortex<natural&&aperture>0
        // The cut bone has two real, capped pieces. The mobile soft wall
        // stops at their front surface with only a short strip of lining.
        const depth=path.abdomen?Math.max(natural,this.wound.depthM*smooth(.026,.015,end)):path.cranium?Math.min(.0056,natural):blade?Math.min(natural,cortex+.0024):natural
        if(skin&&edge.lip!==undefined){
          corner.fromBufferAttribute(skin.attributes.position,side>0?(edge.positive??edge.lip+1):edge.lip).sub(edge.p)
          bias.copy(corner).addScaledVector(edge.flank,-side*half*pass).addScaledVector(edge.rise,-lift)
        }else bias.setScalar(0)
        for(const row of this.depths){
          const d=pass*row*depth/full
          g.attributes.depth.setX(k,d)
          g.attributes.uv.setY(k,d)
          const h=row/full
          const round=.00028*Math.sin(.5*Math.PI*smooth(0,.0005,d))
          // Sawed cortex projects past the elastic superficial layers. A
          // small bevel exposes the measured anterior cortical edge.
          const step=Number.isFinite(cortex)?smooth(cortex-.0016,cortex+.0008,d):0
          const lip=step*aperture*Math.min(half*.26,.0065)*taper
          const gap=blade?half*taper*(1+.035*h*aperture)-round*(1-h):Math.max(0,half*taper*(1-(1-aperture)*h**1.65)-round*(1-h)-lip)
          temp.copy(edge.p).addScaledVector(edge.n,-d)
          rest.setXYZ(k,temp.x,temp.y,temp.z)
          temp.addScaledVector(edge.rise,lift*Math.exp(-d/.0014)).addScaledVector(edge.flank,pass*side*gap/Math.max(taper,1e-9))
          temp.addScaledVector(bias,1-(1-aperture)*h**1.65)
          if(edge.order&&skin)temp.copy(edge.p).addScaledVector(edge.n,-d).addScaledVector(corner,1-h**1.65)
          pos.setXYZ(k,temp.x,temp.y,temp.z)
          k++
        }
      }
    }
    pos.needsUpdate=true;rest.needsUpdate=true;g.attributes.depth.needsUpdate=true;g.attributes.uv.needsUpdate=true;g.computeVertexNormals()
    const cavity=this.mesh.userData.cavity as Float32Array
    if(!cavity)return
    // The label bake, blood film and cut mask address this array by arc
    // length. The triangulation may be denser at one end than the other.
    let j=1
    for(let i=0;i<cavity.length/8;i++){
      const u=path.length*i/(cavity.length/8-1)
      while(j+1<this.line.length&&this.line[j].u<u)j++
      const a=this.line[j-1],b=this.line[j]
      const e=interpolate(a,b,clamp((u-a.u)/Math.max(b.u-a.u,1e-8)))
      const depth=path.atDepth(e.u,this.wound.depthM)
      const spread=this.mesh.userData.procedure==='sternotomy'?smooth(.46,.76,this.mesh.userData.stage):0
      // Only the mask over the atlas spans the widening mediastinal
      // aperture. The wall and vessel tests stop at the cortical shell.
      const pass=path.engaged(e.u)
      const mask=pass*(depth+spread*Math.max(0,.073-depth))
      cavity.set([e.p.x,e.p.y,e.p.z,pass*half*e.flank.length(),-e.n.x,-e.n.y,-e.n.z,mask],i*8)
    }
  }
  // A small spring clip follows the exposed end of a crossed centreline.
  // Tie its vertices to the same local skin weights as the wound wall.
  clampVessels(path:Path,active:Bleeder[]){
    for(const clip of this.clips){
      clip.removeFromParent()
      clip.geometry.dispose()
      if(!Array.isArray(clip.material))clip.material.dispose()
    }
    this.clips.length=0
    if(!active.length)return
    const P=this.mesh.geometry.attributes.position
    for(const vessel of active){
      const hit=path.nearest(v().fromArray(vessel.p))
      let index=0
      for(let j=1;j<this.line.length;j++)if(Math.abs(this.line[j].u-hit.u)<Math.abs(this.line[index].u-hit.u))index=j
      const e=this.line[index],side=hit.d<0?-1:1
      const rows=this.depths.length
      const base=(index+(side>0?this.line.length:0))*rows
      let row=0
      while(row<rows-1&&this.mesh.geometry.attributes.depth.getX(base+row)<vessel.depth)row++
      const inside=v().fromBufferAttribute(P,base+row),lip=v().fromBufferAttribute(P,base)
      const along=e.n.clone().cross(e.across).normalize()
      const clipWidth=clamp(vessel.radius*1.7,.0012,.0036)
      const c=lip.clone().addScaledVector(e.n,.0036).addScaledVector(e.across,-side*.0012)
      const line=[inside.clone().addScaledVector(along,-.0004),lip.clone().addScaledVector(along,-clipWidth),
        c.clone().addScaledVector(along,-clipWidth),c.clone().addScaledVector(e.n,.0013),
        c.clone().addScaledVector(along,clipWidth),lip.clone().addScaledVector(along,clipWidth),
        inside.clone().addScaledVector(along,.0004)]
      const g=new TubeGeometry(new CatmullRomCurve3(line),32,.00048,8,false)
      const count=g.attributes.position.count
      const joints=new Uint16Array(4*count),weights=new Float32Array(4*count)
      for(let i=0;i<count;i++){joints.set(e.indices,i*4);weights.set(e.weights,i*4)}
      g.setAttribute('skinIndex',new BufferAttribute(joints,4))
      g.setAttribute('skinWeight',new Float32BufferAttribute(weights,4))
      if(e.vid!==undefined)g.setAttribute('vid',new Float32BufferAttribute(new Float32Array(count).fill(e.vid),1))
      const clip=new SkinnedMesh(g,attachHook(new BodyMaterial({color:0xd9dfda,metalness:.64,roughness:.31},{structures:false}),this.hook))
      clip.name='clip-'+this.wound.id+'-'+vessel.id
      clip.frustumCulled=false;clip.bind(this.mesh.skeleton,new Matrix4())
      this.clips.push(clip)
      this.mesh.add(clip)
    }
  }
  stitch(outer?:BufferGeometry){
    const g=new BufferGeometry()
    const P:number[]=[],I:number[]=[],W:number[]=[],idx:number[]=[],vid:number[]=[]
    let next=.004
    for(const e of this.line){
      if(e.u<next)continue
      next=e.u+.009
      const tangent=e.n.clone().cross(e.across).normalize()
      const center=outer&&e.lip!==undefined?v().fromBufferAttribute(outer.attributes.position,e.lip)
        .lerp(v().fromBufferAttribute(outer.attributes.position,e.positive??e.lip+1),.5):e.p
      const p=v()
      for(let j=0;j<13;j++){
        const angle=j/12*Math.PI
        for(let k=0;k<6;k++){
          const q=tau*k/6
          const radius=.00022*Math.cos(q)
          const at=P.length/3
          p.copy(center).addScaledVector(e.across,(.004+radius)*Math.cos(angle))
            .addScaledVector(e.n,(.0021+radius)*Math.sin(angle)-.00025)
            .addScaledVector(tangent,.00022*Math.sin(q))
          P.push(p.x,p.y,p.z);I.push(...e.indices);W.push(...e.weights)
          if(e.vid!==undefined)vid.push(e.vid)
          const b=k===5?at-5:at+1
          if(j>0)idx.push(at-6,at,b,b,b-6,at-6)
        }
      }
    }
    g.setAttribute('position',new Float32BufferAttribute(P,3));g.setIndex(idx);g.computeVertexNormals()
    g.setAttribute('skinIndex',new BufferAttribute(new Uint16Array(I),4))
    g.setAttribute('skinWeight',new Float32BufferAttribute(W,4))
    if(vid.length===P.length/3)g.setAttribute('vid',new Float32BufferAttribute(vid,1))
    const m=new SkinnedMesh(g,attachHook(new BodyMaterial({color:0x183742,roughness:.38,side:DoubleSide},{structures:false}),this.hook))
    m.frustumCulled=false;m.bind(this.mesh.skeleton,new Matrix4());m.name='suture-'+this.wound.id
    this.mesh.add(m)
  }
  dispose(){
    this.mesh.removeFromParent()
    for(const o of this.mesh.children)if(o instanceof Mesh){o.geometry.dispose();o.material.dispose()}
    this.mesh.geometry.dispose();this.fallback.dispose()
  }
}
