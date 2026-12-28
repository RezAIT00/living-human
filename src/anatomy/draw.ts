import { BufferAttribute, BufferGeometry } from 'three/webgpu';
import type { Atlas, Ctx } from '../core/contracts';
import { Aperture, partition, type Bound } from './aperture';
import type { Visuals } from './state';

type Run = { id:number; start:number; end:number; on:boolean; cells?:ReturnType<typeof partition>; low?:boolean; free?:boolean };

// One contiguous run per structure in both index sets. Keep the canonical index
// intact for picking, incision and deformation, even on a fully hidden chunk.
function runs(src:Uint32Array, geometry:BufferGeometry) {
  const id=geometry.getAttribute('_structureid').array, rows:Run[]=[];
  for (let k=0;k<src.length;k+=3) {
    const value=id[src[k]], last=rows[rows.length-1];
    if (last && value===last.id) last.end+=3;
    else rows.push({id:value,start:k,end:k+3,on:false});
  }
  return rows;
}

// Project an AABB through every contributing joint. Any positive weighted
// combination is also inside that interval. The margin covers local soft
// deformation, ordinary pulsation and camera motion between simulation steps.
export class Slice {
  active=false;
  private x=0; private y=0; private z=0; private d=0;
  private skin:number;
  frustum?:Aperture;
  detached?:ReadonlySet<number>;
  throughSkin?:ReadonlySet<number>;
  private bounds:Bound[];
  private OFF: (()=>void)[];
  private joints: Set<number>[];
  constructor(private ctx:Ctx,private atlas:Atlas) {
    this.skin=atlas.structures.find(r=>r.key==='skin')!.id;
    this.joints=Array.from({length:atlas.count+1},()=>new Set<number>());
    this.bounds=atlas.structures.map(({bbox:b})=>({
      x:(b[0]+b[3])*.5,y:(b[1]+b[4])*.5,z:(b[2]+b[5])*.5,
      r:.5*Math.hypot(b[3]-b[0],b[4]-b[1],b[5]-b[2]),joints:[]
    }));
    this.OFF=[
      ctx.onCmd('section',c=>{
        this.active=!!c.plane;
        const n=c.plane==='coronal'?[0,0,1]:c.plane==='sagittal'?[1,0,0]:c.plane==='free'&&c.normal?c.normal:[0,1,0];
        const l=Math.hypot(...n)||1;
        this.x=n[0]/l; this.y=n[1]/l; this.z=n[2]/l;
        this.d=c.offset??(c.plane==='axial'?1.3:0);
      }),
      ctx.onCmd('reset',()=>{this.active=false;})
    ];
  }
  register(g:BufferGeometry) {
    const ids=g.getAttribute('_structureid').array;
    const joint=g.getAttribute('skinIndex').array,weight=g.getAttribute('skinWeight').array;
    for (let i=0;i<ids.length;i++) {
      const bones=this.joints[ids[i]];
      for(let k=i*4;k<i*4+4;k++) if(weight[k]>0&&!bones.has(joint[k])) {
        bones.add(joint[k]); this.bounds[ids[i]-1].joints.push(joint[k]);
      }
    }
  }
  show(id:number,state:Visuals) {
    if(this.detached?.has(id))return true;
    if(this.throughSkin && !this.throughSkin.has(id))return false;
    if(this.frustum&&!this.frustum.meets(this.bounds[id-1],.026))return false;
    if (!this.active || !this.ctx.services.render)return true;
    const r=this.atlas.structures[id-1],b=r.bbox,m=this.ctx.services.body?.state.boneMatrices;
    // Tissue carries the commanded plane with the rig. Project in that same
    // world space, so the throat and nasal passages stay in the cut on a bite.
    const plane=this.ctx.scene?.userData.sectionPlane;
    const x=plane?.active?plane.n[0]:this.x, y=plane?.active?plane.n[1]:this.y;
    const z=plane?.active?plane.n[2]:this.z, d=plane?.active?plane.d:this.d;
    const cx=(b[0]+b[3])*.5,cy=(b[1]+b[4])*.5,cz=(b[2]+b[5])*.5;
    const rx=b[3]-cx,ry=b[4]-cy,rz=b[5]-cz;
    let lo=Infinity,hi=-Infinity;
    if (m) for (const j of this.joints[id]) {
      const k=j*16;
      const u=x*m[k]+y*m[k+1]+z*m[k+2],v=x*m[k+4]+y*m[k+5]+z*m[k+6],w=x*m[k+8]+y*m[k+9]+z*m[k+10];
      const a=u*cx+v*cy+w*cz+x*m[k+12]+y*m[k+13]+z*m[k+14]-d;
      const radius=Math.abs(u)*rx+Math.abs(v)*ry+Math.abs(w)*rz;
      lo=Math.min(lo,a-radius);hi=Math.max(hi,a+radius);
    }
    else {
      const a=x*cx+y*cy+z*cz-d,radius=Math.abs(x)*rx+Math.abs(y)*ry+Math.abs(z)*rz;
      lo=a-radius;hi=a+radius;
    }
    const margin=r.motion==='rigid' ? .003 : r.motion==='soft' ? .022 : r.tissue==='muscle' ? .019 : .009;
    const enclosed=state.opacity(this.skin)>.998&&!this.ctx.services.body?.wounds.length;
    return lo<=margin && (!enclosed || hi>=-margin);
  }
  dispose(){for(const fn of this.OFF)fn();}
}

export class DrawSet {
  readonly view=new BufferGeometry();
  private readonly batch:Run[];
  private readonly reduced:Run[];
  private readonly canonical:Uint32Array;
  private readonly index:BufferAttribute;
  private dirty=true;
  private source?:BufferGeometry;
  private display?:BufferAttribute;
  private radius=0;
  private copiedVersion=-1;
  private masked?:Uint8Array;
  private clipped=false;
  private activeList:Run[]=[];
  exclude(mask:Uint8Array|null){
    if(mask&&mask.length!==this.canonical.length/3)throw new Error('Exclusion mask has wrong triangle count');
    this.masked=mask??undefined;this.dirty=true;
  }
  constructor(geometry:BufferGeometry,private readonly overview:Uint32Array) {
    this.canonical=geometry.index!.array as Uint32Array;
    this.batch=runs(this.canonical,geometry);
    this.reduced=overview===this.canonical?this.batch:runs(overview,geometry);
    if(this.batch.length!==this.reduced.length || this.batch.some((r,i)=>r.id!==this.reduced[i].id)) {
      throw new Error('Anatomy detail levels disagree about structure ids');
    }
    // Shared attributes include the positions, normals and any later additions
    // made by the motion module. The draw list alone changes with visibility.
    // Use the default usage on WebGPU. DynamicDrawUsage resends even
    // unchanged attributes after Three has consumed their update ranges.
    this.view.attributes=geometry.attributes;
    if (geometry.hasAttribute('_radius')) {
      this.source=geometry;
      this.display=(geometry.attributes.position as BufferAttribute).clone();
      this.view.attributes={...geometry.attributes,position:this.display};
    }
    this.view.boundingBox=geometry.boundingBox;
    this.view.boundingSphere=geometry.boundingSphere;
    this.index=new BufferAttribute(new Uint32Array(this.canonical.length),1);
    this.view.setIndex(this.index);
    this.view.setDrawRange(0,0);
  }
  // Preserve subpixel tubes in a distant system view only. The source mesh
  // remains at true scale for picking, cuts, section caps and simulation.
  // Opposite signs on the two walls move them together and retain thickness.
  widen(radius:number) {
    if (!this.source || !this.display) return;
    const attrs=this.source.attributes, p=attrs.position as BufferAttribute;
    for (const key in attrs) if(key!=='position')this.view.attributes[key]=attrs[key];
    if(this.copiedVersion===p.version && this.radius===radius) return;
    const display=this.display, out=display.array, normal=attrs.normal.array, widths=attrs._radius.array;
    const copy=(start:number,end:number)=>{
      out.set(p.array.subarray(start*3,end*3),start*3);
      if(radius>0) for(let i=start;i<end;i++) {
        const r=widths[i];
        if(!r || Math.abs(r)>=radius)continue;
        const delta=r>0?radius-r:-radius-r, k=i*3;
        out[k]+=delta*normal[k];
        out[k+1]+=delta*normal[k+1];
        out[k+2]+=delta*normal[k+2];
      }
      display.addUpdateRange(3*start,3*(end-start));
    };
    // The tube display is a private copy. Three consumes and merges its
    // ranges, while the source position itself never reaches the renderer.
    // A hidden chunk may have missed writes or a change to the pixel width.
    if(radius===this.radius && this.copiedVersion+1===p.version && p.updateRanges.length){
      for(const r of p.updateRanges)copy(Math.floor(r.start/3),Math.ceil((r.start+r.count)/3));
    } else {
      display.clearUpdateRanges();
      copy(0,widths.length);
    }
    p.clearUpdateRanges();
    this.copiedVersion=p.version;this.radius=radius;
    display.needsUpdate=true;
  }
  count(state:Visuals,slice:Slice) {
    let count=0;
    for(const row of this.batch) {
      const on=state.opacity(row.id)>.0001 && slice.show(row.id,state);
      const free=!!slice.detached?.has(row.id);
      if(row.on!==on || row.free!==free){this.dirty=true;row.on=on;row.free=free;}
      if(on)count+=row.end-row.start;
    }
    return count/3;
  }
  draw(small:boolean,aperture?:Aperture,pad=.015,lod?:(id:number,last?:boolean)=>boolean) {
    if(this.clipped!==!!aperture){this.clipped=!!aperture;this.dirty=true;}
    this.activeList.length=0;
    for (let i=0;i<this.batch.length;i++) {
      const source=this.batch[i]; if(!source.on)continue;
      const low=!this.masked && !source.free && (small || !!lod?.(source.id,source.low));
      if(source.low!==low){source.low=low;this.dirty=true;}
      const row=low?this.reduced[i]:source;
      row.low=low;row.free=source.free;
      this.activeList.push(row);
      if(aperture&&!row.free) {
        const ix=low?this.overview:this.canonical;
        row.cells??=partition(this.view,ix,row.start,row.end);
        for(const p of row.cells) {
          const on=aperture.meets(p,pad);
          if(p.on!==on){this.dirty=true;p.on=on;}
        }
      }
    }
    if(!this.dirty)return this.view.drawRange.count>0;
    let n=0;
    const mask=this.masked;
    const dst=this.index.array;
    const copy=(ix:Uint32Array,start:number,end:number)=>{
      if(!mask){dst.set(ix.subarray(start,end),n);n+=end-start;return;}
      for(let k=start;k<end;k+=3)if(!mask[k/3]){
        dst[n++]=ix[k];dst[n++]=ix[k+1];dst[n++]=ix[k+2];
      }
    };
    for(const row of this.activeList){
      const ix=row.low?this.overview:this.canonical;
      if(aperture&&!row.free&&row.cells){
        for(const cell of row.cells)if(cell.on)copy(ix,cell.start,cell.end);
      }else copy(ix,row.start,row.end);
    }
    if(n){
      this.index.clearUpdateRanges();
      this.index.addUpdateRange(0,n);
      this.index.needsUpdate=true;
    }
    this.view.setDrawRange(0,n);
    this.dirty=false;
    return n>0;
  }
}