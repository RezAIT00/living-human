import {BufferAttribute, Matrix4, type Vector3} from 'three/webgpu'
import type {Services} from '../core/contracts'
import {clamp, smooth, v} from './rig'

type Patch={attr:BufferAttribute,first:number,backup:Float32Array}
export interface Opening{
  center:Vector3
  halfWidth:number
  halfHeight:number
}

// A reduced contact model for a forceps pull and a guided extraction.
// Incoming points bear against the inside of the wall. During passage,
// the two lips compress the section crossing the wound, leaving the part
// already outside free to expand. All distances are in the resting trunk
// frame. The opening follows respiration through the organ's parent pose.
export class Passage{
  private chunks:Patch[]=[]
  private mapped=false
  private inverse=new Matrix4()
  private distance=new Float64Array(129)
  private center=v()
  constructor(a:Services['anatomy'],members:number[]){
    const group=new Set(members)
    for(const {chunk,geometry:g} of a.chunks){
      if(!chunk.structures.some(id=>group.has(id)))continue
      const ids=g.attributes._structureid,attr=g.attributes.position as BufferAttribute
      if(!ids||!attr)continue
      if(!g.attributes.restPosition)g.setAttribute('restPosition',attr.clone())
      let i=0
      while(i<ids.count){
        if(!group.has(ids.getX(i))){i++;continue}
        const first=i*3
        while(i<ids.count&&group.has(ids.getX(i)))i++
        this.chunks.push({attr,first,backup:new Float32Array(i*3-first)})
      }
    }
  }
  // A cut great vessel acquires a free, organ-bound side at detachment.
  // Its rim needs the same temporary compression as the ventricular wall.
  append(attr:BufferAttribute){
    const patch={attr,first:0,backup:new Float32Array(attr.array.length)}
    this.chunks.push(patch)
    return ()=>{const at=this.chunks.indexOf(patch);if(at>=0)this.chunks.splice(at,1)}
  }
  // Unwind before each new peristaltic or cardiac deformation. Store
  // only this organ's contiguous vertex ranges within the atlas buffers.
  restore(){
    if(!this.mapped)return
    for(const {attr,first,backup} of this.chunks){
      attr.array.set(backup,first)
      attr.needsUpdate=true
    }
    this.mapped=false
  }
  apply(affine:Matrix4,opening:Opening,through:boolean,strength:number,origin:Vector3,size:Vector3){
    if(strength<=0)return
    const A=affine.elements,B=this.inverse.copy(affine).invert().elements
    const {center:c,halfWidth:w,halfHeight:h}=opening
    const center=this.center.copy(origin).applyMatrix4(affine)
    const tx=center.x-c.x,ty=center.y-c.y,travel=center.z-origin.z
    // Compress two axes, but preserve volume by elongating the tissue
    // along the direction of passage. For scale factors sx and sy at
    // distance d from the wall the source coordinate is integral(sx*sy dd).
    // Tabulate this monotone function and invert it per vertex.
    const sX=clamp(1-.84*w/size.x,0,.81),sY=clamp(1-.87*h/size.y,0,.63)
    const zone=.083,core=.016,step=zone/128
    const map=this.distance
    if(through){
      strength*=smooth(size.z+.066,size.z+.006,Math.abs(center.z-c.z))
      if(strength<1e-5)return
      for(let i=1;i<=128;i++){
        const u=strength*smooth(zone,core,(i-.5)*step)
        map[i]=map[i-1]+step*(1-u*sX)*(1-u*sY)
      }
    }
    this.mapped=true
    for(const {attr,first,backup} of this.chunks){
      const P=attr.array
      backup.set(P.subarray(first,first+backup.length))
      for(let j=first,end=j+backup.length;j<end;j+=3){
        const x=P[j],y=P[j+1],z=P[j+2]
        const dx=A[0]*x+A[4]*y+A[8]*z+A[12]-c.x
        const dy=A[1]*x+A[5]*y+A[9]*z+A[13]-c.y
        let u=0,b=0,d=0
        if(through){
          const dz=A[2]*x+A[6]*y+A[10]*z+A[14]-c.z
          const input=Math.abs(dz)
          let depth=input+zone-map[128]
          if(input<map[128]){
            let lo=0,hi=128
            while(hi-lo>1){
              const m=(lo+hi)>>1
              if(input>map[m])lo=m
              else hi=m
            }
            depth=(lo+(input-map[lo])/(map[hi]-map[lo]))*step
          }
          const f=strength*smooth(zone,core,depth)
          // Shear the centreline onto the opening as the section narrows.
          u=-f*(tx+sX*(dx-tx))
          b=-f*(ty+sY*(dy-ty))
          d=Math.sign(dz)*(depth-input)
        }else{
          // Attached tissue slides beneath the anterior wall. This shear
          // is constant along each column and has unit Jacobian.
          const rho=dx*dx/(w*w)+dy*dy/(h*h)
          d=-travel*strength*smooth(.11,1.23,rho)
        }
        P[j]+=B[0]*u+B[4]*b+B[8]*d
        P[j+1]+=B[1]*u+B[5]*b+B[9]*d
        P[j+2]+=B[2]*u+B[6]*b+B[10]*d
      }
      attr.needsUpdate=true
    }
  }
}
