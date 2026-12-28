import { Matrix4 } from 'three/webgpu';
import type { BufferGeometry, SkinnedMesh } from 'three/webgpu';
import type { Ctx } from '../core/contracts';

// A ray to internal anatomy has to pass an open cut while the skin is opaque.
// Compute the four outer planes of that cone from the actual retracting lips.
// Work entirely in view space, so orbit and a moving torso use the same path.
export class Aperture {
  private cameraBones:Float32Array[]=[];
  private x0=0; private y0=0; private x1=0; private y1=0;
  private cam=new Matrix4();
  private combined=new Matrix4();
  private joint=new Matrix4();

  // General view culling uses the same conservative joint bound as the
  // smaller cone through an incision. Four projection limits include a
  // guard band for shadow casting and for inter-frame camera motion.
  view(ctx:Ctx) {
    const m=ctx.services.body?.state.boneMatrices;
    if(!m?.length||!this.transform(ctx,m))return false;
    const e=ctx.camera.projectionMatrix.elements;
    this.x0=(-1.05+e[8])/e[0]; this.x1=(1.05+e[8])/e[0];
    this.y0=(-1.05+e[9])/e[5]; this.y1=(1.05+e[9])/e[5];
    return true;
  }

  private transform(ctx:Ctx,matrices:ArrayLike<number>){
    ctx.camera.updateMatrixWorld();
    this.cam.copy(ctx.camera.matrixWorldInverse);
    for(let i=0;i<matrices.length/16;i++){
      const dst=this.cameraBones[i]??=new Float32Array(16);
      this.joint.fromArray(matrices,16*i);
      this.combined.multiplyMatrices(this.cam,this.joint).toArray(dst);
    }
    return true;
  }

  update(ctx:Ctx) {
    const body=ctx.services.body;
    if(!body?.wounds.length)return false;
    const walls=ctx.scene.children.filter(o=>o.userData.cavity && !o.userData.sutured && o.visible) as SkinnedMesh[];
    if(!walls.length||walls.length!==body.wounds.filter(w=>w.open>0).length)return false;
    this.transform(ctx,body.state.boneMatrices);
    this.x0=this.y0=Infinity;this.x1=this.y1=-Infinity;
    for(const m of walls){
      const {position:P,skinIndex:J,skinWeight:W,depth:D}=m.geometry.attributes;
      if(!P||!J||!W||!D)return false;
      for(let i=0;i<P.count;i++) {
        if(D.getX(i)>.001)continue;
        const x=P.getX(i),y=P.getY(i),z=P.getZ(i);
        let a=0,b=0,d=0;
        for(let k=0;k<4;k++){
          const w=W.getComponent(i,k);if(!w)continue;
          const t=this.cameraBones[J.getComponent(i,k)];if(!t)return false;
          a+=w*(x*t[0]+y*t[4]+z*t[8]+t[12]);
          b+=w*(x*t[1]+y*t[5]+z*t[9]+t[13]);
          d-=w*(x*t[2]+y*t[6]+z*t[10]+t[14]);
        }
        if(d<.075)return false;
        const pad=.008;
        this.x0=Math.min(this.x0,(a-pad)/d);this.x1=Math.max(this.x1,(a+pad)/d);
        this.y0=Math.min(this.y0,(b-pad)/d);this.y1=Math.max(this.y1,(b+pad)/d);
      }
    }
    return Number.isFinite(this.x0);
  }

  // If every contributing bone puts a cluster beyond one plane, every
  // positive blend does too. Allow extra room for tissue displacement.
  meets(p:Bound,pad:number) {
    const {x,y,z}=p;
    const r=(p.r+pad)*1.15;
    let planes=15;
    for(const bone of p.joints){
      const t=this.cameraBones[bone];if(!t)return true;
      const a=x*t[0]+y*t[4]+z*t[8]+t[12],b=x*t[1]+y*t[5]+z*t[9]+t[13];
      const d=-(x*t[2]+y*t[6]+z*t[10]+t[14]);
      const rx=r*(1+Math.max(Math.abs(this.x0),Math.abs(this.x1)));
      const ry=r*(1+Math.max(Math.abs(this.y0),Math.abs(this.y1)));
      if(a+rx>=this.x0*d)planes&=14;
      if(a-rx<=this.x1*d)planes&=13;
      if(b+ry>=this.y0*d)planes&=11;
      if(b-ry<=this.y1*d)planes&=7;
      if(!planes)return true;
    }
    return false;
  }
}
export interface Bound {x:number;y:number;z:number;r:number;joints:number[]}
interface Cluster extends Bound {start:number;end:number;on:boolean}
export function partition(g:BufferGeometry,ix:Uint32Array,start:number,end:number){
  const {position,skinWeight,skinIndex}=g.attributes;
  const pos=(g.attributes.restPosition??position).array,j=skinIndex.array,w=skinWeight.array;
  const out:Cluster[]=[];
  const seen=new Set<number>();
  for(let a=start;a<end;){
    let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity,z0=Infinity,z1=-Infinity;
    let b=a;
    seen.clear();
    for(;b<end&&b<a+96;b++){
      const i=ix[b],k=3*i;
      const x=pos[k],y=pos[k+1],z=pos[k+2];
      x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);z0=Math.min(z0,z);z1=Math.max(z1,z);
      for(let n=i*4;n<i*4+4;n++)if(w[n])seen.add(j[n]);
      if(b%3===2&&Math.max(x1-x0,y1-y0,z1-z0)>.038){b++;break;}
    }
    out.push({start:a,end:b,x:(x0+x1)*.5,y:(y0+y1)*.5,z:(z0+z1)*.5,r:.5*Math.hypot(x1-x0,y1-y0,z1-z0),joints:[...seen],on:false});
    a=b;
  }
  return out;
}