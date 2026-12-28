import {Color,Float32BufferAttribute,LatheGeometry,Mesh,SphereGeometry,Vector2,type BufferGeometry} from 'three/webgpu'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import type {BodyMaterial} from '../render/shared'
import {smooth,v} from './rig'
import type {Feeding} from './feeding'

// Body-local coordinates, metres. All serving transforms use the same
// frame, including the first frame of a travelling subject at rest.
export const tableOrigin=v(-.285,1.06,.38)
export const tableRadius=.155
export const plateOrigin=v(.045,.0,.018)
export const fruitBase=.050
export const pickupLead=.28

type Ring=[radius:number,height:number,color?:number]

// Turned rim, centre stem and rubber foot in millimetres. Rings share
// normals only within a profile. All colours use the warmed stem shader.
function turned(profile:Ring[],x=0,z=0){
  const g=new LatheGeometry(profile.map(([r,h])=>new Vector2(r*.001,h*.001)),72)
  const colors:number[]=[],tint=new Color()
  for(let i=0;i<=72;i++)for(const [,,color] of profile){
    if(color!==undefined)tint.setHex(color)
    colors.push(tint.r,tint.g,tint.b)
  }
  g.setAttribute('color',new Float32BufferAttribute(colors,3))
  return g.translate(x,0,z)
}
function join(parts:BufferGeometry[]){
  const g=mergeGeometries(parts)
  for(const p of parts)p.dispose()
  return g
}

// A single forkful. Keep a common attribute layout across all three
// solids so selecting a different serving reuses the same programs.
export function forkful(kind:string){
  const rice=kind==='rice',banana=kind==='banana'
  const parts:BufferGeometry[]=[]
  const g=new SphereGeometry(1,24,14)
  const p=g.attributes.position,c=[]
  for(let i=0;i<p.count;i++){
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i)
    const grain=Math.sin(27*x+8*z)*Math.cos(15*y-5*z)
    if(rice){
      const r=1+.068*grain
      p.setXYZ(i,x*.014*r,y*.011*r,z*.013*r)
      c.push(.74+.1*grain,.70+.096*grain,.53+.1*grain)
    }else if(banana){
      const rib=Math.cos(3*Math.atan2(y,x))
      const cut=Math.abs(z)>.55,seed=cut&&Math.abs(rib)>.93&&Math.abs(z)>.85
      const r=(1+.046*rib)*.016
      p.setXYZ(i,r*x,r*y,.009*Math.tanh(z*4))
      c.push(...(seed?[.54,.34,.10]:cut?[.98,.825,.405]:[.785,.54,.136]))
    }else{
      // Light cut flesh and an irregular roasted edge.
      const r=1+.072*grain+.11*x*y
      p.setXYZ(i,.017*x*r,.011*y*r,.013*z*r)
      const browned=.6+.22*grain+.18*x,light=.91+.09*grain
      c.push(...(z+.35*y<-.40?[.67*browned,.255*browned,.056*browned]:[.73*light,.48*light,.24*light]))
    }
  }
  g.setAttribute('color',new Float32BufferAttribute(c,3));g.computeVertexNormals()
  parts.push(g)
  if(rice)for(let i=0;i<64;i++){
    const y=1-(i+.5)/32,a=i*2.399963,r=Math.sqrt(1-y*y)
    const grain=new SphereGeometry(.00135,7,4)
    grain.scale(1.85,1,.91).rotateY(a).rotateZ(Math.sin(i*53)*.72)
    grain.translate(.013*r*Math.cos(a),.0102*y,.012*r*Math.sin(a))
    const colors=[],n=.91+.072*Math.sin(51*i)
    for(let j=0;j<grain.attributes.position.count;j++)colors.push(n,n*.97,n*.81)
    grain.setAttribute('color',new Float32BufferAttribute(colors,3))
    parts.push(grain)
  }
  return join(parts)
}

function keptServing(kind:string){
  const seed=forkful(kind)
  const pieces:BufferGeometry[]=[]
  const banana=kind==='banana'
  for(const [i,xyz] of [[31,15,-12],[25,15,18],[2,15,36],[32,25,5]].entries()){
    if(i===3&&banana)continue
    const piece=seed.clone()
    piece.rotateX(Math.PI/2+.16*Math.sin(i)).rotateY(.46*i)
    piece.translate(plateOrigin.x+xyz[0]*.001,xyz[1]*.001,plateOrigin.z+xyz[2]*.001)
    pieces.push(piece)
  }
  seed.dispose()
  return join(pieces)
}

// A shallow fruit cup raises the apple far enough for the fingertips
// to close beneath the equator without passing through the tabletop.
function cradle(){
  return turned([[0,0,0x737368],[41,0],[45,.5],[56,5,0xd1cbba],[58,7],[57,8,0xebe6db],
    [49,7],[32,5],[27,5],[21,8],[19,16],[17,17.15,0xcbc5b6],[10,17.15,0xb7b0a0],[0,17]],.025,0)
}

function stand(){
  const dark=0x29363a,steel=0xa1adb0
  return join([
    turned([[0,-1060,dark],[121,-1060,0x11181a],[125,-1058],[125,-1055],[124,-1054],[0,-1054]]),
    turned([[0,-1055,dark],[123,-1055],[127,-1053],[127,-1049],[124,-1046],
      [115,-1044,0x39494d],[67,-1037],[40,-1031],[28,-1027],[21,-1019],[19,-1003],[19,-529],[18,-527],[0,-527]]),
    turned([[0,-529,steel],[18,-529],[20,-528],[20,-520],[19,-518],[16,-518],[16,-49],[0,-49]]),
    turned([[0,-59,dark],[18,-59],[21,-55],[23,-41],[28,-36],[73,-28],[95,-27],[103,-23],[103,-17],[0,-17]]),
    turned([[0,-18,dark],[143,-18],[150,-16],[154,-12],[155,-9],[155,-5,0x42545a],[154,-3],[152,-2],[0,-2]]),
    turned([[0,-5,0x809398],[153,-5],[155,-4],[155,-2],[153,-.4],[149,0,0xd7d9ce],[127,0],[0,0]])
  ])
}

function dish(){
  const x=plateOrigin.x,z=plateOrigin.z
  return join([
    turned([[0,0,0x909084],[51,0],[59,.55],[60,1.8],[62,2.6],[83,8,0xd0cfc0],[90,11.7],[94,13],
      [94,15.3,0xf3efe1],[92,16],[89,15.5],[81,12.4],[61,6.6],[49,5],[0,5]],x,z),
    // A low utensil rest supports the handle clear of the rim.
    turned([[0,4,0xb2b3a7],[10,4],[12,6],[10,10],[7,20],[7,28],[10,31],[10,34,0xefe9d8],[8,35],[0,35]],x-.046,z-.012)
  ])
}

// The object itself casts a moving shadow. The contact patch is part
// of the receiving surface and disappears as the object clears it.
function contact(radius:number){
  return turned([[radius,.28,0xd7d9ce],[radius*.88,.30,0xbfc2b6],[radius*.72,.31,0x9b9e92],
    [radius*.53,.32,0x85877e],[0,.32,0x676961]])
}

export class ServingTable{
  readonly base:Mesh<BufferGeometry,BodyMaterial>
  readonly dish:Mesh<BufferGeometry,BodyMaterial>
  readonly patch:Mesh<BufferGeometry,BodyMaterial>
  readonly fruitCup:Mesh<BufferGeometry,BodyMaterial>
  private portions=new Map<string,Mesh<BufferGeometry,BodyMaterial>>()
  constructor(material:BodyMaterial){
    const make=(g:BufferGeometry,name:string)=>{
      const part=new Mesh(g,material)
      part.name='motion/'+name
      part.castShadow=part.receiveShadow=true
      return part
    }
    this.base=make(stand(),'meal-table')
    this.dish=make(dish(),'plate')
    this.patch=make(contact(45),'meal-contact')
    this.fruitCup=make(cradle(),'fruit-cup')
    this.patch.castShadow=false
    this.base.visible=false
    this.base.add(this.dish,this.patch,this.fruitCup)
  }
  update(f:Feeding,visible:boolean){
    this.base.visible=visible&&f.tableLevel>0
    if(!this.base.visible)return
    this.base.position.copy(f.tableTop)
    this.base.position.y-=f.tableDrop
    this.base.quaternion.copy(f.tableFrame)
    this.dish.visible=f.food!=='apple'&&!f.liquid
    this.fruitCup.visible=f.food==='apple'
    if(this.dish.visible&&!this.portions.has(f.food)){
      const pieces=new Mesh(keptServing(f.food),this.base.material)
      pieces.castShadow=pieces.receiveShadow=true
      this.portions.set(f.food,pieces)
      this.dish.add(pieces)
    }
    for(const [name,group] of this.portions)group.visible=name===f.food
    this.patch.visible=f.liquid&&f.liftoff<.2
    if(this.patch.visible){
      this.patch.position.set(.025,0,0)
      this.patch.scale.setScalar(smooth(.2,0,f.liftoff))
    }
  }
  dispose(){
    this.base.removeFromParent()
    for(const part of [this.base,this.patch,this.dish,this.fruitCup,...this.portions.values()])part.geometry.dispose()
  }
}
