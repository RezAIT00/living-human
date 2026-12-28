/** Encode the fields of a micro mesh separately. A previous face on a
 * common edge predicts the fourth point by a parallelogram, falling back
 * to the nearest corner. The inverse visits vertices in exactly the same
 * order. No part id, winding or vertex correspondence is changed.
 */
function stencil(ix: Uint32Array,n: number) {
  const a=new Uint32Array(n),b=new Uint32Array(n),c=new Uint32Array(n);
  const mask=32767,cache=new Uint32Array((mask+1)*3).fill(0xffffffff);
  const edge=(x: number,y: number)=>((Math.imul(x+1,5039)^(y+1))&mask)*3;
  for(let v=1;v<n;v++)a[v]=v-1;
  for(let i=0;i<ix.length;i+=3){
    let x=ix[i],y=ix[i+1],z=ix[i+2];
    for(let k=0;k<3;k++){
      if(z>x&&z>y&&b[z]===c[z]){
        a[z]=Math.max(x,y);
        const pos=edge(y,x);
        if(cache[pos]===y&&cache[pos+1]===x&&cache[pos+2]<z){
          b[z]=Math.min(x,y);c[z]=cache[pos+2];
        }
      }
      const pos=edge(x,y);
      cache[pos]=x;cache[pos+1]=y;cache[pos+2]=z;
      const t=x;x=y;y=z;z=t;
    }
  }
  return {a,b,c};
}
const zig=(v: number)=>(v<<1)^(v>>31);
const zag=(v: number)=>(v>>>1)^-(v&1);
export const fields=[8,9,10,12,13,14,16,17,18];
// Encoding and decoding are paired so field layout stays in sync.
export function convert(ix: Uint32Array,v: Uint8Array,u: Uint8Array,decode=false) {
  const n=v.length/20;
  const {a,b,c}=stencil(ix,n);
  const pos=new Uint16Array(v.buffer,v.byteOffset,v.byteLength/2);
  for(let k=0;k<3;k++){
    const h=n*(k+3),l=n*k;
    for(let i=0;i<n;i++){
      const pred=i?(pos[10*a[i]+k])+(pos[10*b[i]+k])-(pos[10*c[i]+k]):0;
      if(decode)pos[i*10+k]=(pred+zag(u[l+i]+u[h+i]*256));
      else {
        const d=((pos[i*10+k])-pred)<<16>>16;
        const r=zig(d);
        u[h+i]=r>>8;u[l+i]=r;
      }
    }
  }
  for(let j=0;j<fields.length;j++){
    const k=fields[j],off=n*(6+j);
    for(let i=0;i<n;i++){
      const pred=i?(v[20*a[i]+k]):0;
      if(decode)v[20*i+k]=(pred+zag(u[off+i]));
      else u[off+i]=zig(((v[20*i+k])-pred)<<24>>24);
    }
  }
  if(decode)for(let i=0;i<n;i++){
    pos[10*i+3]=65535;
    v[20*i+15]=v[20*i+19]=255;
  }
}

// Release format 1. Quantize relative to a mesh's cube, retaining endpoints.
// The spare normal byte carries a sparse lossless correction for delicate
// facets. Its high bit marks a zero gradient on the original field.
export const format='lh1';
export function isPacked(bytes: Uint8Array){
  for(let i=0;i<format.length;i++)if(bytes[i]!==format.charCodeAt(i))return false;
  return true;
}
export function recover(v: Uint8Array,ix: Uint32Array,u: Uint8Array){
  if(u.length!==15*v.length/20)throw Error('The micro mesh is incomplete.');
  convert(ix,v,u,true);
  const n=v.length/20,pos=new Uint16Array(v.buffer,v.byteOffset,v.byteLength/2);
  for(let i=0;i<n;i++){
    const k=i*20;
    const flag=v[k+10];
    let x=v[k+8]/127.5-1,y=v[k+9]/127.5-1,z=1-Math.abs(x)-Math.abs(y);
    const t=Math.max(0,-z);
    x+=x<0?t:-t;y+=y<0?t:-t;
    const scale=(flag&128)?0:127/Math.sqrt(x*x+y*y+z*z);
    v[k+8]=Math.round(x*scale);v[k+9]=Math.round(y*scale);v[k+10]=Math.round(z*scale);
    for(let j=0;j<3;j++){
      const extra=flag&64?(flag>>(2*j))&3:0;
      pos[10*i+j]=Math.min(65535,pos[10*i+j]*4+extra);
      v[k+12+j]=Math.round(255*v[k+12+j]/63);
    }
  }
}