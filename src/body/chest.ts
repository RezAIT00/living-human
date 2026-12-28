import { Prepared } from './prepare'
import type {BufferGeometry,Vector3} from 'three/webgpu'
import {bind,clamp,smooth,v} from './rig'

// The axis passes through the posterior rib articulations, outside the
// midline of the spine. The sternum follows the combined arc of the
// 3rd–6th ribs. Distance is the transverse travel of one retractor jaw.
export const thoraxReach=.095
export function chestAngle(half:number,stage:number){
  return smooth(.43,.75,stage)*Math.asin(clamp((half-.006)/.17))
}
export function hinge(side:number,level=5){
  const joint=bind['rib'+level+(side>0?'_L':'_R')]
  return v(joint.x+side*.017,joint.y,joint.z-.013)
}

// Lateral skin follows the mobile costal margin. Keep the arms and lower
// abdominal wall fixed. The displacement starts after the bone is split.
export class ChestEnvelope extends Prepared{
  private samples:{i:number,p:Vector3,dx:number,dz:number}[]=[]
  constructor(g:BufferGeometry,defer=false){
    super()
    this.initialize(this.build(g),defer)
  }
  private *build(g:BufferGeometry){
    const P=g.attributes.position
    for(let i=0;i<P.count;i++){
      if(!(i%8192))yield
      const x=P.getX(i),a=Math.abs(x),y=P.getY(i),z=P.getZ(i)
      const rise=smooth(1.091,1.172,y)*smooth(1.323,1.238,y)
      if(!rise||a<.057||z<-.117||a>.204)continue
      const radial=rise*smooth(.196,.163,a)*smooth(-.117,-.046,z)*smooth(.057,.132,a)
      const dx=.014*radial*Math.sign(x)
      const dz=.006*radial*smooth(.006,.083,z)
      if(dx||dz)this.samples.push({i,p:v(x,y,z),dx,dz})
    }
  }
  restore(g:BufferGeometry){
    for(const {i,p} of this.samples)g.attributes.position.setXYZ(i,p.x,p.y,p.z)
  }
  shape(g:BufferGeometry,half:number){
    const f=smooth(.009,.05,half),p=g.attributes.position
    for(const {i,dx,dz} of this.samples)p.setXYZ(i,p.getX(i)+dx*f,p.getY(i),p.getZ(i)+dz*f)
  }
}
