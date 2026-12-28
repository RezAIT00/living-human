import { type Vector3, Group, LatheGeometry, Mesh, Vector2 } from 'three/webgpu'
import { BodyMaterial } from '../render/shared'
import type { BodyState, Ctx } from '../core/contracts'
import type { Posture } from './posture'
import { clamp, rad, smooth } from './rig'

// A clinic stool gives the seated posture its support plane. Its top is
// matched to the underside of the seated skin and the cloth allowance.
export class Seat{
  readonly root=new Group()
  private parts:Mesh<LatheGeometry,BodyMaterial>[]=[]
  private visible=0
  constructor(ctx:Ctx){
    const part=(color:number,roughness:number,metalness:number,profile:number[][])=>{
      const g=new LatheGeometry(profile.map(([r,h])=>new Vector2(r/1000,h/1000)),72)
      const m=new Mesh(g,new BodyMaterial({color,roughness,metalness},{structures:false,clip:false}))
      m.castShadow=m.receiveShadow=true
      this.parts.push(m)
      this.root.add(m)
    }
    this.root.name='motion/seat'
    part(0x32383e,.61,.04,[[0,322],[157,322],[178,324],[187,327],[193,333],[195,342],[195,364],[194,371],[190,377],[183,380],[162,382],[75,384],[0,384]])
    part(0x20262b,.49,.09,[[0,305],[63,305],[94,312],[165,316],[170,320],[170,324],[0,324]])
    part(0x999fa4,.29,.76,[[0,140],[24,140],[24,311],[0,311]])
    part(0x43494d,.39,.67,[[0,11],[178,11],[181,14],[181,18],[179,20],[153,24],[76,30],[47,38],[35,47],[33,63],[33,191],[31,194],[0,194]])
    part(0x161b20,.78,.02,[[0,0],[169,0],[172,3],[172,12],[0,12]])
    this.root.visible=false
    ctx.scene.add(this.root)
  }
  update(pose:Posture,heading:number,mode:BodyState['mode'],dt:number,origin:Vector3){
    // Lock the footprint while it retracts, including when the next
    // command is a walking turn. A loaded seat always stays full height.
    const ready=mode==='sit'&&!pose.lie||pose.sit>.045
    if(ready){
      const angle=heading*rad
      this.root.position.set(-.335*Math.sin(angle),0,-.335*Math.cos(angle)).add(origin)
    }
    this.visible=mode==='ragdoll'?0:clamp(this.visible+dt*(ready?2.65:-1.85))
    this.root.visible=this.visible>0
    this.root.position.y=-.39*(1-smooth(0,1,this.visible))
  }
  dispose(){
    this.root.removeFromParent()
    for(const m of this.parts){m.geometry.dispose();m.material.dispose()}
  }
}
