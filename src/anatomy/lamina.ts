import { Matrix4, Quaternion, Vector3 } from 'three/webgpu';
import type { BufferAttribute, BufferGeometry } from 'three/webgpu';

interface Shoulder {
  arm: number;
  scapula: number;
  origin: number[];
  axis: number[];
}
interface Options {
  intervals: [number,number][];
  sides: Shoulder[];
}
interface Layer {
  id: number;
  map: Uint32Array;
}
export interface Attachments {
  controls: Options;
  packed: Float32Array;
  sets: Layer[];
}
interface Targets {
  position: BufferAttribute;
  pairs: Uint32Array;
  original: Float32Array;
}

/** The armpit has two closely opposed skin surfaces. At full elevation
 * the torsion applied to the skin can pull either one away from a four-
 * influence linear blend. Transfer the skin anchor displacement to the
 * whole column of fat and fascia, retaining its depth and original rig.
 * All values are expressed in the body's local frame, in metres. */
const ease=(a:number,b:number,x:number)=>{
  const t=Math.min(1,Math.max(0,(x-a)/(b-a)));
  return t*t*(3-2*t);
};
const degrees=180/Math.PI;
class Arm {
  private q=new Quaternion();
  private r=new Quaternion();
  private m=new Matrix4();
  private temp=new Vector3();
  readonly axis:Vector3;
  readonly length:number;
  readonly origin:Vector3;
  readonly lifts=[0,0,0];
  angle=0;
  gain=0;
  constructor(readonly spec:Shoulder){
    this.axis=new Vector3().fromArray(spec.axis);
    this.length=this.axis.length();
    this.axis.normalize();
    this.origin=new Vector3().fromArray(spec.origin);
  }
  evaluate(m:Float32Array,intervals:Options['intervals']){
    const {arm,scapula}=this.spec;
    if(!m[arm*16+15]||!m[scapula*16+15]){this.gain=0;return;}
    this.q.setFromRotationMatrix(this.m.fromArray(m,scapula*16)).invert();
    this.r.setFromRotationMatrix(this.m.fromArray(m,arm*16));
    const q=this.q.multiply(this.r).normalize(),v=this.axis;
    const turn=2*Math.atan2(q.x*v.x+q.y*v.y+q.z*v.z,q.w);
    this.angle=turn>Math.PI?turn-2*Math.PI:turn< -Math.PI?turn+2*Math.PI:turn;
    this.gain=ease(33,66,2*Math.acos(Math.min(1,Math.abs(q.w)))*degrees);
    if(!this.gain)return;
    const elevation=Math.acos(Math.min(1,Math.max(-1,this.temp.copy(v).applyQuaternion(q).dot(v))))*degrees;
    for(let i=0;i<3;i++)this.lifts[i]=ease(intervals[i][0],intervals[i][1],elevation);
  }
}

export class Lamina {
  private targets:Targets[]=[];
  private arms:Arm[]=[];
  private options?:Options;
  private records?:Float32Array;
  private bones?:Uint8Array;
  private weights?:Float32Array;
  private previous?:Float32Array;
  private moved=false;
  private dirty=false;

  attach(g:BufferGeometry,data:Attachments){
    const {packed,sets,controls}=data,n=packed.length/20;
    const p=g.getAttribute('position') as BufferAttribute;
    if(!Number.isInteger(n)||!sets.length||sets.some(s=>s.map.length!==2*n))
      throw new Error('Invalid shoulder attachment count');
    if(!this.records){
      this.options=controls;
      this.arms=controls.sides.map(s=>new Arm(s));
      this.records=packed;
      const bones=this.bones=new Uint8Array(n*12);
      const weights=this.weights=new Float32Array(n*12);
      const index=g.getAttribute('skinIndex').array,source=g.getAttribute('skinWeight').array;
      for(let i=0;i<n;i++){
        const base=i*12,first=4*sets[0].map[i*2];
        let sum=0;
        for(let k=0;k<8;k++){
          const value=packed[20*i+8+k],id=Math.floor(value);
          bones[base+k]=id;
          weights[base+k]=value-id;
          sum+=value-id;
        }
        if(sum<.98||sum>1.01)throw new Error('Invalid shoulder weights');
        for(let k=0;k<8;k++)weights[base+k]/=sum;
        for(let k=0;k<4;k++){
          bones[base+8+k]=index[first+k];
          weights[base+8+k]=source[first+k];
        }
      }
    }
    if(packed.length!==this.records.length)throw new Error('Shoulder data mismatch');
    for(const {map} of sets){
      const original=new Float32Array(map.length*3);
      for(let i=0;i<map.length;i++){
        if(map[i]>=p.count)throw new Error('Shoulder index outside geometry');
        original.set(p.array.subarray(3*map[i],3*map[i]+3),3*i);
      }
      this.targets.push({position:p,pairs:map,original});
    }
    this.dirty=true;
  }
  update(m:Float32Array|undefined,visible:boolean){
    if(!this.records||!m)return;
    if(!visible&&!this.moved)return;
    if(visible&&!this.dirty&&this.previous){
      let i=0;
      while(i<m.length&&this.previous[i]===m[i])i++;
      if(i===m.length)return;
    }
    if(!this.previous)this.previous=new Float32Array(m.length);
    this.previous.set(m);
    this.dirty=false;
    let active=false;
    for(const arm of this.arms){
      arm.evaluate(m,this.options!.intervals);
      active ||= arm.gain>0;
    }
    active &&=visible;
    if(!active&&!this.moved)return;
    if(!active)this.dirty=true;
    const record=this.records,bones=this.bones!,weight=this.weights!;
    for(let i=0,o=0,b=0;o<record.length;i++,o+=20,b+=12){
      const px=record[o],py=record[o+1],pz=record[o+2],depth=record[o+3];
      const nx=record[o+4],ny=record[o+5],nz=record[o+6];
      const arm=this.arms[px>0?1:0];
      let dx=0,dy=0,dz=0;
      if(active&&arm.gain){
        const ax=arm.axis.x,ay=arm.axis.y,az=arm.axis.z;
        const x=px-arm.origin.x,y=py-arm.origin.y,z=pz-arm.origin.z;
        const h=x*ax+y*ay+z*az,n=nx*ax+ny*ay+nz*az;
        const angle=(ease(.1,.8,h/arm.length)-1)*arm.angle;
        const c=Math.cos(angle)-1,s=Math.sin(angle);
        const ox=(x-ax*h)*c+(ay*z-az*y)*s,oy=(y-ay*h)*c+(az*x-ax*z)*s,oz=(z-az*h)*c+(ax*y-ay*x)*s;
        const ux=(nx-ax*n)*c+(ay*nz-az*ny)*s,uy=(ny-ay*n)*c+(az*nx-ax*nz)*s,uz=(nz-az*n)*c+(ax*ny-ay*nx)*s;
        let tx=0,ty=0,tz=0,vx=0,vy=0,vz=0;
        for(let j=b;j<b+8;j++){
          const k=bones[j]*16,w=weight[j];
          if(!w)continue;
          const hum=bones[j]===arm.spec.arm;
          const X=hum?px+ox:px,Y=hum?py+oy:py,Z=hum?pz+oz:pz;
          const U=hum?nx+ux:nx,V=hum?ny+uy:ny,W=hum?nz+uz:nz;
          tx+=w*(m[k]*X+m[k+4]*Y+m[k+8]*Z+m[k+12]);
          ty+=w*(m[k+1]*X+m[k+5]*Y+m[k+9]*Z+m[k+13]);
          tz+=w*(m[k+2]*X+m[k+6]*Y+m[k+10]*Z+m[k+14]);
          vx+=w*(m[k]*U+m[k+4]*V+m[k+8]*W);
          vy+=w*(m[k+1]*U+m[k+5]*V+m[k+9]*W);
          vz+=w*(m[k+2]*U+m[k+6]*V+m[k+10]*W);
        }
        const lift=record[o+16]*arm.lifts[0]+record[o+17]*arm.lifts[1]+record[o+18]*arm.lifts[2];
        const u=(lift-depth)/Math.sqrt(Math.max(1e-9,vx*vx+vy*vy+vz*vz));
        tx+=u*vx;ty+=u*vy;tz+=u*vz;
        // Pull the correction back through the ordinary four-weight transform
        // so the renderer, ray casts and section planes use identical points.
        let A=0,B=0,C=0,D=0,E=0,F=0,G=0,H=0,I=0;
        for(let j=b+8;j<b+12;j++){
          const k=bones[j]*16,w=weight[j];
          A+=w*m[k];B+=w*m[k+4];C+=w*m[k+8];
          D+=w*m[k+1];E+=w*m[k+5];F+=w*m[k+9];
          G+=w*m[k+2];H+=w*m[k+6];I+=w*m[k+10];
          tx-=w*m[k+12];ty-=w*m[k+13];tz-=w*m[k+14];
        }
        const a=E*I-F*H,d=F*G-D*I,g=D*H-E*G,det=A*a+B*d+C*g;
        if(Math.abs(det)>.00025){
          const amount=arm.gain*record[o+7];
          dx=amount*((a*tx+(C*H-B*I)*ty+(B*F-C*E)*tz)/det-px+nx*depth);
          dy=amount*((d*tx+(A*I-C*G)*ty+(C*D-A*F)*tz)/det-py+ny*depth);
          dz=amount*((g*tx+(B*G-A*H)*ty+(A*E-B*D)*tz)/det-pz+nz*depth);
        }
      }
      for(let k=0;k<this.targets.length;k++){
        const {pairs,position,original}=this.targets[k],out=position.array;
        for(let r=i*2;r<i*2+2;r++){
          const t=3*pairs[r],s=3*r;
          out[t]=original[s]+dx;out[t+1]=original[s+1]+dy;out[t+2]=original[s+2]+dz;
        }
      }
    }
    for(const t of this.targets)t.position.needsUpdate=true;
    this.moved=active;
  }
}