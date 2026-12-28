import type {Services} from '../core/contracts';
export type Point=[number,number,number];
type Line=NonNullable<ReturnType<Services['anatomy']['centerline']>>;
// Distances are measured from the first centreline vertex, independent of vertex density.
export class Path {
  private readonly d:Float64Array;
  readonly length:number;
  constructor(readonly line:Line){
    const p=line.points,n=line.radii.length;
    this.d=new Float64Array(n);
    for(let i=1;i<n;i++){
      const j=3*i;
      this.d[i]=this.d[i-1]+Math.hypot(p[j]-p[j-3],p[j+1]-p[j-2],p[j+2]-p[j-1]);
    }
    this.length=this.d[n-1]??0;
  }
  private segment(s:number) {
    const m=Math.max(0,Math.min(1,s))*this.length;
    let a=0,b=this.d.length-1;
    while(b>a+1){const mid=(a+b)>>1;if(m>this.d[mid])a=mid;else b=mid}
    const t=(m-this.d[a])/Math.max(1e-12,this.d[b]-this.d[a]);
    return {a,t};
  }
  radius(s:number) {
    const {a,t}=this.segment(s),r=this.line.radii;
    return r[a]+t*(r[a+1]-r[a]);
  }
  point(s:number):Point {
    const {a,t}=this.segment(s),p=this.line.points,j=3*a;
    return [p[j]+t*(p[j+3]-p[j]),p[j+1]+t*(p[j+4]-p[j+1]),p[j+2]+t*(p[j+5]-p[j+2])];
  }
  nearest(at:Point){
    const p=this.line.points;
    let best=Infinity,index=0;
    for(let i=0;i<this.d.length;i++){
      const n=3*i,d=(p[n]-at[0])**2+(p[n+1]-at[1])**2+(p[n+2]-at[2])**2;
      if(d<best){best=d;index=i}
    }
    return this.d[index]/Math.max(1e-9,this.length);
  }
}
