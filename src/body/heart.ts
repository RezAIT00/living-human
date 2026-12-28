import {Prepared} from './prepare'
import {BufferGeometry,Vector3} from 'three/webgpu'
import type {Services} from '../core/contracts'
import type {ModelState} from '../physio/fields'
import {clamp,smooth,v} from './rig'

type Heart=ModelState['heart']
type Volume='vLV'|'vRV'|'vLA'|'vRA'
type Valve=keyof Heart['valves']
const pools:Record<Volume,string>={
  vLV:'left_ventricular_blood_pool',vRV:'right_ventricular_blood_pool',
  vLA:'left_atrial_blood_pool',vRA:'right_atrial_blood_pool'
}
const walls:Record<Volume,string>={
  vLV:'left_ventricle',vRV:'right_ventricle',vLA:'left_atrium',vRA:'right_atrium'
}
type Chamber={root?:Float32Array,vol:Volume,center:Vector3,density:Float32Array,normal:Float32Array,vertices:number[],septum:boolean}
type Leaflet={valve:Valve,vertices:number[],motion:Float32Array,previous:number}
const leaflets:Record<Valve,RegExp>={
  aortic:/coronary_leaflet$/,pulmonary:/leaflet_of_pulmonary_valve$/,
  tricuspid:/leaflet_of_right_atrioventricular_valve$/,mitral:/leaflet_of_left_atrioventricular_valve$/
}
// Chamber filling ranges from .28 to 1.32. Linear interpolation at
// 1/2048 resolution has sub-micrometre error on a 100 mm radius.
const radii=Float32Array.from({length:3073},(_,i)=>Math.cbrt(i/2048))

// The HRA cavities are registered to this atlas with a donor-specific scale.
// Drive their relative filling fraction from the live pressure-volume model.
// Outside the cavity use the radial incompressible approximation
// r_new^3 = r^3 + R^3 * (V_new/V_ref-1), with an effective radius per chamber.
export class CardiacMotion extends Prepared{
  readonly chambers:Chamber[]=[]
  readonly leaflets:Leaflet[]=[]
  private normals?:Float32Array
  constructor(readonly g:BufferGeometry,a:Services['anatomy'],defer=false){
    super()
    if(!g.attributes.restNormal&&g.attributes.normal)g.setAttribute('restNormal',g.attributes.normal.clone())
    this.initialize(this.build(g,a),defer)
  }
  private *build(g:BufferGeometry,a:Services['anatomy']){
    const pos=g.attributes.restPosition,I=g.attributes._structureid
    const groups=new Map<number,number[]>()
    for(let i=0;i<I.count;i++){
      if(!(i%8192))yield
      const id=I.getX(i)
      let group=groups.get(id)
      if(!group){group=[];groups.set(id,group)}
      group.push(i)
    }
    for(const vol of Object.keys(pools) as Volume[]){
      const record=a.byKey(pools[vol])
      if(!record)continue
      const center=v().fromArray(record.centroid)
      const radius=Math.cbrt(3*(record.volumeMl??65)*1e-6/(4*Math.PI))
      const p=v()
      for(const [id,vertices] of groups){
        yield
        const rec=a.byId(id),key=rec?.key
        const septum=key==='interventricular_septum'&&vol==='vLV'
        if(!septum&&key!==pools[vol]&&key!==walls[vol]&&(!rec?.parent||a.byId(rec.parent)?.key!==walls[vol]))continue
        // The semilunar annuli and the arterial roots live in the cardiac
        // frame. Preserve their attachment during longitudinal shortening,
        // then blend into free contraction toward the ventricular apices.
        const outlet=vol==='vRV'?'pulmonary_valve':vol==='vLV'?'aortic_valve':undefined
        const ring=outlet&&a.byKey(outlet)
        const axis=ring?v().fromArray(ring.centroid):undefined
        const root=axis?Float32Array.from(vertices,i=>smooth(.017,.034,p.fromBufferAttribute(pos,i).distanceTo(axis))):undefined
        const density=Float32Array.from(vertices,i=>{
          if(key===pools[vol])return 1
          const r=p.fromBufferAttribute(pos,i).distanceTo(center)
          return Math.min(.94,(radius/Math.max(.001,r))**3)
        })
        // Precompute the radial and torsional terms in the inverse
        // transpose of the wall deformation. A moving myocardial
        // surface should carry its highlights through systole.
        const normal=new Float32Array(vertices.length*5)
        const N=g.attributes.normal
        for(let j=0;j<vertices.length;j++){
          if(j%6144===0)yield
          const i=vertices[j],k=j*5
          const nx=N.getX(i),ny=N.getY(i),nz=N.getZ(i)
          p.fromBufferAttribute(pos,i).sub(center)
          normal[k]=nx;normal[k+1]=ny;normal[k+2]=nz
          // Outside the core, density is proportional to 1/r³.
          if(density[j]<.939999)normal[k+3]=density[j]*(p.x*nx+p.y*ny+p.z*nz)/Math.max(1e-12,p.lengthSq())
          if(Math.abs(p.y)<.038)normal[k+4]=(p.z*nx-p.x*nz)/.076
        }
        this.chambers.push({center,vertices,density,normal,vol,septum,root})
      }
    }
    const downstream:Record<Valve,string>={mitral:pools.vLV,tricuspid:pools.vRV,aortic:'ascending_aorta',pulmonary:'pulmonary_trunk'}
    for(const valve of Object.keys(downstream) as Valve[]){
      yield
      const rec=a.byKey(valve+'_valve'),target=a.byKey(downstream[valve])
      if(!rec||!target)continue
      // The HRA annulus and the individually labelled leaflets from the
      // second donor have different centres and diameters. Measuring one
      // radius over both made the pulmonary valve travel past the stump.
      const primary=groups.get(rec.id)??[]
      const individual=Array.from(groups.entries()).flatMap(([id,group])=>leaflets[valve].test(a.byId(id)?.key??'')?group:[])
      const outlet=valve==='pulmonary'||valve==='aortic'
      const upstream=a.byKey(valve==='pulmonary'?pools.vRV:pools.vLV)
      for(const vertices of [primary,individual]){
        if(!vertices.length)continue
        const center=v().fromArray(rec.centroid)
        const radial=v()
        if(vertices===individual){
          center.setScalar(0)
          for(const i of vertices)center.add(radial.fromBufferAttribute(pos,i))
          center.divideScalar(vertices.length)
        }
        const flow=v().fromArray(target.centroid).sub(center).normalize()
        if(outlet&&upstream){
          // The end of a cut vessel can be close to its valve. Infer the
          // outflow axis from the ventricle through the annulus itself.
          flow.copy(center).sub(radial.fromArray(upstream.centroid)).normalize()
        }
        const distances=vertices.map(i=>radial.fromBufferAttribute(pos,i).sub(center).projectOnPlane(flow).length())
        distances.sort((a,b)=>a-b)
        const radius=distances[Math.floor(.90*distances.length)]
        const motion=new Float32Array(vertices.length*3)
        for(let j=0;j<vertices.length;j++){
          radial.fromBufferAttribute(pos,vertices[j]).sub(center).projectOnPlane(flow)
          // The attached rim remains fixed. Semilunar cusps open radially
          // into the sinuses, AV leaflets swing farther downstream.
          const lever=Math.max(0,.84*radius-radial.length())
          radial.normalize().multiplyScalar((outlet?.76:.58)*lever).addScaledVector(flow,(outlet?.29:.66)*lever)
          radial.toArray(motion,3*j)
        }
        this.leaflets.push({valve,vertices,motion,previous:-1})
      }
    }
    if(this.leaflets.length&&g.index&&g.attributes.normal){
      // Each valve vertex is affine in its opening fraction. Triangle
      // cross products therefore form a quadratic polynomial. Accumulate
      // the coefficients once instead of traversing 32k faces every beat.
      const normals=this.normals=new Float32Array(pos.count*9),m=new Float32Array(pos.count*3)
      for(const {vertices,motion} of this.leaflets){
        for(let j=0;j<vertices.length;j++)m.set(motion.subarray(j*3,j*3+3),vertices[j]*3)
      }
      const A=v(),B=v(),dA=v(),dB=v(),tmp=v(),point=v(),delta=v()
      const c0=v(),c1=v(),c2=v(),indices=g.index.array
      for(let i=0;i<indices.length;i+=3){
        if(!(i%6144))yield
        const a=indices[i],b=indices[i+1],c=indices[i+2]
        point.fromBufferAttribute(pos,a);delta.fromArray(m,a*3)
        A.fromBufferAttribute(pos,b).sub(point);B.fromBufferAttribute(pos,c).sub(point)
        dA.fromArray(m,b*3).sub(delta);dB.fromArray(m,c*3).sub(delta)
        c0.crossVectors(A,B)
        c1.crossVectors(dA,B).add(tmp.crossVectors(A,dB))
        c2.crossVectors(dA,dB)
        for(let j=i;j<i+3;j++){
          let k=indices[j]*9
          for(const coef of [c0,c1,c2]){
            normals[k++]+=coef.x;normals[k++]+=coef.y;normals[k++]+=coef.z
          }
        }
      }
    }
  }
  drive(h:Heart){
    this.finish()
    const g=this.g,p=g.attributes.restPosition,out=g.attributes.position
    const edv=clamp(h.strokeVolumeMl/Math.max(.25,h.ejectionFraction),85,178)
    const dst=out.array,rest=p.array
    const N=g.attributes.normal.array
    for(const {vol,center:c,density,normal,vertices,septum,root} of this.chambers){
      const ratio=clamp(h[vol]/(vol==='vLA'||vol==='vRA'?55:edv),.28,1.32)
      const t=h.tension??h.activation,ventricle=vol==='vLV'||vol==='vRV'
      const impulse=t?clamp(t[septum?'septum':vol.slice(1).toLowerCase() as 'lv'|'rv'|'la'|'ra']):0
      // The worker supplies separate apex, base and free-wall tension.
      // Add differential twist and longitudinal strain at fixed volume.
      const stretch=1-(ventricle?.07:.04)*impulse,transverse=1/Math.sqrt(stretch)
      const apical=t&&ventricle?.11*t.apex:0,basal=t&&ventricle?-.055*t.base:0
      for(let j=0;j<vertices.length;j++){
        const i=vertices[j]*3,u=2048*(1+density[j]*(ratio-1)),k=u|0
        const f=radii[k]+(radii[k+1]-radii[k])*(u-k)
        const x=rest[i]-c.x,y=rest[i+1]-c.y,z=rest[i+2]-c.z
        const free=root?root[j]:1
        const angle=free*(basal+(apical-basal)*clamp(.5-y/.076))
        const a2=angle*angle
        const ca=1+a2*(-.5+a2/24),sa=angle*(1+a2*(-1/6+a2/120))
        const st=1+(transverse*f-1)*free,sy=1+(stretch*f-1)*free
        dst[i]=c.x+(ca*x+sa*z)*st
        dst[i+1]=c.y+y*sy
        dst[i+2]=c.z+(ca*z-sa*x)*st
        const at=5*j,radial=normal[at+3]*(ratio-1)*free
        const nx=normal[at]+x*radial,nz=normal[at+2]+z*radial
        const ny=(normal[at+1]+y*radial+normal[at+4]*(apical-basal)*free)*(st/sy)
        const inv=1/Math.sqrt(1e-30+nx*nx+ny*ny+nz*nz)
        N[i]=(ca*nx+sa*nz)*inv
        N[i+1]=ny*inv
        N[i+2]=(ca*nz-sa*nx)*inv
      }
    }
    let updated=false
    for(const sheet of this.leaflets){
      const {valve,vertices,motion}=sheet
      const f=clamp(h.valves[valve])
      if(Math.abs(sheet.previous-f)<.002)continue
      updated=true;sheet.previous=f
      for(let j=0;j<vertices.length;j++){
        const i=vertices[j]
        out.setXYZ(i,p.getX(i)+motion[j*3]*f,p.getY(i)+motion[j*3+1]*f,p.getZ(i)+motion[j*3+2]*f)
        const C=this.normals
        if(C){
          const k=9*i
          const x=C[k]+f*(C[k+3]+f*C[k+6]),y=C[k+1]+f*(C[k+4]+f*C[k+7]),z=C[k+2]+f*(C[k+5]+f*C[k+8])
          const s=1/Math.sqrt(x*x+y*y+z*z+1e-30)
          g.attributes.normal.setXYZ(i,x*s,y*s,z*s)
        }
      }
    }
    if(updated||this.chambers.length){
      out.needsUpdate=true
      if(updated&&!this.normals)g.computeVertexNormals()
      else g.attributes.normal.needsUpdate=true
    }
  }
}
