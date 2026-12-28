import {Matrix4, type BufferGeometry, type Vector3} from 'three/webgpu'
import {bones,clamp,v,type Rig} from './rig'
import {atSkinVertex,SkinHeights} from './space'
import sensors from './sensors.json'

export const region:Record<string,string>=Object.create(null)
for(const {name} of bones){
  const side=name.slice(-2)
  region[name]=/^(foot|arch|toes|hallux)/.test(name)?'foot'+side:
    /^(shin|patella)/.test(name)?'knee'+side:/^(forearm|radius)/.test(name)?'elbow'+side:
    /^(hand|index|little|thumb|ring|middle)/.test(name)?'hand'+side:
    /^(pelvis|thigh)/.test(name)?'pelvis':/^(head|jaw)/.test(name)?'head':'trunk'
}
type Point={x:number,z:number,part:string}
const turn=(a:Point,b:Point,x:number,z:number)=>(b.x-a.x)*(z-a.z)-(b.z-a.z)*(x-a.x)
export function hull(points:Point[]){
  points.sort((a,b)=>a.x-b.x||a.z-b.z)
  const ring:Point[]=[]
  for(let direction=0;direction<2;direction++){
    const begin=ring.length
    for(const p of points){
      while(ring.length>begin+1&&turn(ring.at(-2)!,ring.at(-1)!,p.x,p.z)<=0)ring.pop()
      ring.push(p)
    }
    ring.pop()
    points.reverse()
  }
  return ring
}

// Mean-value coordinates on the convex support polygon. They reproduce
// the projected mass centre and sum to one, without choosing an arbitrary
// diagonal between the hands and the feet. Outside it, the closest edge
// takes the load. The remaining tipping moment is recorded as instability.
export class Pressure{
  readonly load:Record<string,number>=Object.create(null)
  readonly center:Record<string,Vector3>=Object.create(null)
  margin=Infinity
  private points:Point[]=[]
  private m=new Matrix4()
  private pos=v()
  private heights?:SkinHeights
  constructor(){
    for(const part of Object.values(region)){
      this.load[part]=0;this.center[part]=v()
    }
  }
  solve(r:Rig,com:Vector3,skin?:BufferGeometry){
    const {points,load,center,pos,m}=this
    points.length=0
    for(const k in load){load[k]=0;center[k].setScalar(0)}
    if(skin){
      const {position,skinIndex}=skin.attributes
      const sample=(i:number)=>{
        pos.fromBufferAttribute(position,i).applyMatrix4(atSkinVertex(skin,i,r,m))
        if(pos.y<.008)points.push({x:pos.x,z:pos.z,part:region[bones[skinIndex.getX(i)].name]})
      }
      // Incisions append vertices but keep original indices. Fall back to
      // evenly spaced probes for a different revision of the skin.
      if(this.heights?.g!==skin){
        const index=sensors.count&&position.count>=sensors.count?sensors.index:
          Array.from({length:Math.ceil(position.count/45)},(_,i)=>45*i)
        this.heights=new SkinHeights(skin,index)
      }
      const y=this.heights.sample(r)
      for(let i=0;i<y.length;i++)if(y[i]<.0080001)sample(this.heights.index[i])
    }
    if(points.length<3){
      for(const name of ['pelvis','T7','head','hand_R','hand_L','forearm_R','forearm_L','foot_R','foot_L','shin_R','shin_L']){
        const p=r.pos[name]
        const pad=name==='pelvis'||name==='T7'?.148:name==='head'?.119:name.startsWith('hand')?.036:.092
        if(p.y>pad)continue
        for(const s of [-1,1])points.push({x:p.x+s*.022,z:p.z,part:region[name]})
      }
    }
    const h=hull(points),n=h.length,x=com.x,z=com.z
    this.margin=-Infinity
    if(n<2)return
    let nearest=Infinity,edge=0,fraction=0
    this.margin=Infinity
    const tan:number[]=[]
    for(let i=0;i<n;i++){
      const a=h[i],b=h[(i+1)%n],dx=b.x-a.x,dz=b.z-a.z
      const d=dx*dx+dz*dz||1e-14
      const t=clamp(((x-a.x)*dx+(z-a.z)*dz)/d)
      const distance=(a.x+t*dx-x)**2+(a.z+t*dz-z)**2
      if(distance<nearest){nearest=distance;edge=i;fraction=t}
      const cross=turn(a,b,x,z)
      this.margin=Math.min(this.margin,cross/Math.sqrt(d))
      const den=Math.hypot(a.x-x,a.z-z)*Math.hypot(b.x-x,b.z-z)+(a.x-x)*(b.x-x)+(a.z-z)*(b.z-z)
      tan.push(cross/Math.max(1e-12,den))
    }
    let total=0
    for(let i=0;i<n;i++){
      const a=h[i],k=a.part
      const w=this.margin<=1e-6?(i===edge?1-fraction:i===(edge+1)%n?fraction:0):
        (tan[(i+n-1)%n]+tan[i])/Math.max(1e-7,Math.hypot(a.x-x,a.z-z))
      load[k]+=w
      center[k].x+=w*a.x;center[k].z+=w*a.z;total+=w
    }
    for(const k in load)if(load[k]){
      center[k].divideScalar(load[k])
      load[k]/=total
    }
  }
}
