import {attribute,mix,smoothstep,texture,vec3} from '../render/tsl'
import { CircleGeometry,DataTexture,RepeatWrapping,LinearFilter,LinearMipmapLinearFilter,BoxGeometry, Float32BufferAttribute, Mesh, DoubleSide, SphereGeometry, LatheGeometry, Vector2 } from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { ServingTable,forkful } from './serving'
import { forkTip } from './feeding'
import { BodyMaterial } from '../render/shared'
import { standIn, type Warm } from '../render/tissue/warm'
import type { Feeding } from './feeding'
import type { Ctx } from '../core/contracts'
import { rad, smooth, v, Y } from './rig'

// Cylindrical peel texture in linear colour. Thin streaks run from the
// stalk to the calyx. Pale lenticels punctuate the broader coloured ribs.
function peel(){
  const w=512,h=256,data=new Uint8Array(w*h*4)
  let seed=73241
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223|0)>>>0)/4294967296
  const tau=2*Math.PI,cos=Math.cos,sin=Math.sin
  for(let j=0,i=0;j<h;j++)for(let k=0;k<w;k++,i+=4){
    const t=(j+.5)/h,y=-cos(Math.PI*t),a=tau*(k+.5)/w
    const u=a+.012*sin(4*y+6*a)+.007*sin(12*y+16*a)+.004*sin(17*y-18*a)
    const long=.5+.5*sin(23*u+1.33*sin(9*u)+y)
    const fine=.5+.5*cos(93*u+3*sin(11*u)+2*y)
    const streak=.5+.5*sin(42*u+2.7*sin(15*u)+1.2*y)
    const gold=smooth(.11,.96,.48*cos(a)+.39*y+.17*sin(7*u)+.12*long)
    const blush=.33*long**3+.42*streak**4+.25*fine**3
    const glow=.32+.68*smooth(.002,.095,Math.min(t,1-t))
    const noise=random()-.5
    data[i]=(98+66*gold+55*blush+17*noise)*glow
    data[i+1]=(2.5+6*blush+gold**2*(18+43*blush)+3*noise)*glow
    data[i+2]=(4.7+4*blush+2.6*noise)*glow
    data[i+3]=255
  }
  for(let i=0;i<1460;i++){
    const t=Math.acos(1-2*random())/Math.PI
    const x=random()*w,y=t*h,r=.33+random()**2*.91
    const width=r/Math.max(.27,Math.sin(t*Math.PI))
    const opacity=.22+random()*.68
    for(let j=Math.floor(y-r);j<=y+r+1;j++)for(let k=Math.floor(x-width);k<=x+width+1;k++){
      if(j<0||j>=h)continue
      const weight=opacity*smooth(1.4,.18,Math.hypot((k-x)/width,(j-y)/r))
      const m=4*(j*w+(k+w)%w)
      for(let c=0;c<3;c++)data[m+c]+=([228,137,52][c]-data[m+c])*weight
    }
  }
  const map=new DataTexture(data,w,h)
  map.wrapS=RepeatWrapping;map.magFilter=LinearFilter;map.minFilter=LinearMipmapLinearFilter
  map.generateMipmaps=map.needsUpdate=true
  return map
}
function stalk(){
  const g=new LatheGeometry([[0,20],[2.3,21],[1.83,26],[1.51,38],[1.43,41],[1.81,43],[1.5,44],[0,44]]
    .map(([r,y])=>new Vector2(r*.001,y*.001)),17)
  const p=g.attributes.position,c=[]
  for(let i=0;i<p.count;i++){
    const y=p.getY(i),t=(y-.02)/.024,x=p.getX(i),z=p.getZ(i)
    const vein=.71+.23*Math.cos(7*Math.atan2(z,x))+.04*Math.sin(i*41)
    p.setXYZ(i,x+.002*t*t,y-.26*x,z-.008*t*t)
    c.push(...(y>.0439?[.25,.124,.042]:[.113*vein,.05*vein,.012*vein]))
  }
  g.setAttribute('color',new Float32BufferAttribute(c,3));g.computeVertexNormals()
  return g
}
// Place overlapping bite impressions along the incisor line. Their centres
// lie outside the peel, so each arc intersects the shell in a closed contour.
function apple(bites:number){
  const g=new SphereGeometry(1,184,116)
  const p=g.attributes.position,n=v(),colors:number[]=[],flesh:number[]=[]
  const hollows:[ReturnType<typeof v>,number][]=[]
  for(let k=0;k<bites;k++){
    const a=60*k*rad,y=k>=6?-.011:.011
    hollows.push([v(-.005,y,-.046).applyAxisAngle(Y,a),.028],[v(.008,y-.003,-.045).applyAxisAngle(Y,a),.024])
  }
  const pt=v(),axis=v()
  for(let i=0;i<p.count;i++){
    n.fromBufferAttribute(p,i).normalize()
    const angle=Math.atan2(n.z,n.x),f=Math.hypot(n.x,n.z)
    const rib=Math.cos(5*angle+.23*n.y)
    const h=.035*n.y-(n.y>0?.014:-.005)*Math.exp(-f*f/.065)+.0027*rib*f*n.y**3
    const r=.0358*(1+.067*n.y)*(1+.031*rib*f*(.33+.67*n.y*n.y))
    pt.set(r*n.x,h,r*n.z);axis.copy(pt).normalize()
    const outside=pt.length()
    let len=outside
    for(const [o,radius] of hollows){
      const a=axis.dot(o),t=a*a+radius*radius-o.lengthSq()
      if(t>0&&a>0)len=Math.min(len,a-Math.sqrt(t))
    }
    const depth=outside-len,wet=smooth(0,.0009,depth)
    const grain=Math.sin(9247*pt.x+4177*pt.y+1661*pt.z)*Math.sin(6027*pt.z-7341*pt.x)
    pt.copy(axis).multiplyScalar(len+.00015*wet*grain)
    p.setXYZ(i,pt.x,pt.y,pt.z)
    const f0=1+.08*grain*wet
    colors.push(f0,f0*(1-.18*wet),f0*(1-.51*wet))
    flesh.push(wet)
  }
  g.setAttribute('color',new Float32BufferAttribute(colors,3))
  g.setAttribute('flesh',new Float32BufferAttribute(flesh,1));g.computeVertexNormals()
  return g
}
function fork(){
  const body=new LatheGeometry([[0,-68],[4,-67.5],[5.6,-65],[6,-61],[6,26],[5.5,47],[3.1,56],[2.1,63],[2.2,75],[0,77]]
    .map(([r,y])=>new Vector2(r*.001,y*.001)),28)
  const neck=new BoxGeometry(.016,.019,.0028,8,9,1)
  const pos=neck.attributes.position
  for(let i=0;i<pos.count;i++){
    const u=pos.getY(i)/.019+.5
    pos.setXYZ(i,pos.getX(i)*(.29+u),.071+.019*u,pos.getZ(i)-.003*u*u)
  }
  neck.computeVertexNormals()
  const parts=[body,neck]
  for(let i=-1.5;i<2;i++){
    const tine=new BoxGeometry(.0029,.039,.0019,1,10,1)
    const p=tine.attributes.position
    for(let j=0;j<p.count;j++){
      const u=p.getY(j)/.039+.5
      const width=1-.77*smooth(.65,1,u)
      p.setXYZ(j,i*.0054+p.getX(j)*width,.089+.039*u,-.003+.005*u*u+p.getZ(j)*width)
    }
    tine.computeVertexNormals()
    parts.push(tine)
  }
  const geometry=mergeGeometries(parts)
  for(const p of parts)p.dispose()
  return geometry
}

export class Portion{
  readonly bites=new Map(['rice','banana','chicken'].map(k=>[k,forkful(k)]))
  wedge=this.bites.get('rice')!
  apples=[apple(0)]
  foodMaterial=new BodyMaterial({vertexColors:true,roughness:.33,side:DoubleSide},{structures:false})
  appleMaterial=new BodyMaterial({vertexColors:true,roughness:.34,side:DoubleSide},{structures:false})
  peel=peel()
  stem=new Mesh(stalk(),new BodyMaterial({vertexColors:true,roughness:.74},{structures:false}))
  table=new ServingTable(this.stem.material)
  mesh=new Mesh(this.wedge,this.foodMaterial)
  utensil=new Mesh(fork(),new BodyMaterial({color:0xd1d6df,roughness:.27,metalness:.81},{structures:false}))
  cup=new Mesh(new LatheGeometry([[0,-47],[26,-47],[28,-46],[29,-44],[33,45.5],[32.7,46.6],[31.5,47],[30,46.5],[29.8,45.5],[26,-40],[24,-42],[0,-42]]
    .map(([r,h])=>new Vector2(r/1000,h/1000)),64),
    new BodyMaterial({color:0x648691,roughness:.26,side:DoubleSide},{structures:false}))
  private drink=new Mesh(new CircleGeometry(1,64).rotateX(-Math.PI/2),
    new BodyMaterial({color:0x548696,roughness:.15,side:DoubleSide},{structures:false}))
  // The free surface stays horizontal as the wrist rolls the cup.
  // At the lip, cap its highest edge to the inside of the rim.
  private fill(f:Feeding){
    const normal=v(0,1,0).applyQuaternion(f.propRotation.clone().invert())
    const slope=Math.hypot(normal.x,normal.z)/Math.max(.3,normal.y)
    const level=Math.min(.029-.038*(f.part-1)/f.count,.046-.030*slope)
    const P=this.drink.geometry.attributes.position
    P.setXYZ(0,0,level,0)
    for(let i=1;i<P.count;i++){
      const a=2*Math.PI*(i-1)/64,x=Math.cos(a),z=-Math.sin(a)
      const gradient=(x*normal.x+z*normal.z)/Math.max(.3,normal.y)
      const radius=(.02795+level*.044)/Math.max(.9,1+gradient*.044)
      P.setXYZ(i,x*radius,level-gradient*radius,z*radius)
    }
    P.needsUpdate=true
    this.drink.geometry.computeVertexNormals()
    this.drink.material.color.setHex(f.food==='milk'?0xfff7e2:f.food==='orange_juice'?0xffad12:0x549baa)
  }
  constructor(readonly ctx:Ctx){
    const wet=smoothstep(.19,.58,attribute('flesh','float'))
    this.appleMaterial.colorNode=mix(texture(this.peel).rgb,vec3(.924),wet)
    this.appleMaterial.roughnessNode=mix(.34,.202,wet)
    this.mesh.name='motion/portion';this.mesh.visible=false
    this.stem.name='motion/stem';this.stem.castShadow=this.stem.receiveShadow=true
    this.mesh.add(this.stem)
    this.mesh.castShadow=this.mesh.receiveShadow=true
    this.drink.name='motion/liquid'
    this.drink.receiveShadow=true
    this.cup.add(this.drink)
    this.cup.name='motion/cup';this.cup.visible=false
    this.cup.castShadow=this.cup.receiveShadow=true
    this.utensil.name='motion/fork';this.utensil.visible=false
    this.utensil.castShadow=this.utensil.receiveShadow=true
    ctx.scene.add(this.mesh,this.cup,this.utensil,this.table.base)
  }
  // Compile both render passes against the real apple materials before
  // the first grasp. A zero-area triangle has the same vertex layout
  // without putting the apple itself in front of the camera.
  prepare(warm:Warm){
    const piece=(name:string,g:Mesh['geometry'],m:BodyMaterial)=>{
      const small=standIn(g)
      const make=()=>{
        const part=new Mesh(small,m)
        part.castShadow=part.receiveShadow=true
        part.frustumCulled=false
        return part
      }
      warm.shade(make)
      return {name,make}
    }
    void warm.first(piece(this.mesh.name,this.apples[0],this.appleMaterial),
      piece(this.stem.name,this.stem.geometry,this.stem.material),
      piece(this.cup.name,this.cup.geometry,this.cup.material),
      piece(this.drink.name,this.drink.geometry,this.drink.material),
      piece(this.utensil.name,this.utensil.geometry,this.utensil.material),
      piece('motion/wedge',this.wedge,this.foodMaterial))
  }
  update(f:Feeding){
    const a=this.ctx.services.anatomy
    const skin=this.ctx.services.render&&a?.byKey('skin')
    const holding=f.propSize>.001||f.forkSize>.001
    // The user's layer selection can expose the hand as skeleton or
    // muscle. Interior camera paths suppress the external meal entirely.
    const exterior=holding&&!this.ctx.scene.userData.hideMealProps&&(!skin||a!.state.get(skin.id).opacity>.002||
      a!.chunks.some(({chunk:c})=>(c.system==='muscular'||c.system==='skeletal')&&
        c.structures.some(id=>a!.state.get(id).opacity>.002)))
    this.table.update(f,exterior)
    const visible=f.propSize>.001&&exterior
    this.utensil.visible=f.forkSize>.001&&exterior
    if(this.utensil.visible){
      this.utensil.position.copy(f.prop)
      this.utensil.quaternion.copy(f.propRotation)
      this.utensil.scale.setScalar(f.forkSize)
    }
    this.mesh.visible=visible&&!f.liquid
    this.cup.visible=visible&&f.liquid
    if(this.cup.visible){
      this.fill(f)
      this.cup.position.copy(f.prop)
      this.cup.quaternion.copy(f.propRotation)
      this.cup.scale.setScalar(f.propSize)
    }
    if(!this.mesh.visible)return
    this.stem.visible=f.food==='apple'
    this.mesh.material=this.stem.visible?this.appleMaterial:this.foodMaterial
    this.mesh.geometry=f.food==='apple'?(this.apples[f.bites]??=apple(f.bites)):(this.bites.get(f.food)??this.wedge)
    this.mesh.position.copy(f.prop)
    this.mesh.quaternion.copy(f.propRotation)
    if(this.utensil.visible)this.mesh.position.add(forkTip.clone().multiplyScalar(f.forkSize).applyQuaternion(f.propRotation))
    this.mesh.scale.setScalar(f.propSize)
  }
  dispose(){
    this.table.dispose()
    this.utensil.removeFromParent();this.utensil.geometry.dispose();this.utensil.material.dispose()
    this.mesh.removeFromParent();this.appleMaterial.dispose();this.foodMaterial.dispose()
    this.stem.geometry.dispose();this.stem.material.dispose();this.peel.dispose()
    for(const g of [...this.apples,...this.bites.values()])g?.dispose()
    this.drink.geometry.dispose();this.drink.material.dispose()
    this.cup.removeFromParent();this.cup.geometry.dispose();this.cup.material.dispose()
  }
}
