import * as THREE from 'three/webgpu';
import type { Atlas, Ctx, Module, Services, StructureFacts, StructureRecord, TissueId } from '../core/contracts';
import { bodySkeleton, bindStateTexture, BodyMaterial } from '../render/shared';
import { profile } from './profile';
import { geometry, request } from './geometry';
import { Aperture } from './aperture';
import { Lamina } from './lamina';
import { DrawSet, Slice } from './draw';
import { controls, Visuals } from './state';

// A bench that boots anatomy alone has no tissue library.
const palette: Partial<Record<TissueId, number>> = {
  bone_cortical:0xe5d7ba, bone_cancellous:0xb48665, tooth:0xf6edd9, cartilage:0xb3c8ce, ligament:0xd3c4ad, tendon:0xdfd9ca,
  muscle:0x983832, fat:0xe1af59, fascia:0xd1b4a1, nerve:0xf3d899, brain_grey:0xc99b8f, brain_white:0xead9c3, csf:0x829cad,
  lymph:0x95935a, vein:0x584569, artery:0xc34036, myocardium:0x95302b, valve:0xe4bda8,
  liver:0x702a29, spleen:0x843949, lung:0xd29088, airway:0xb89692, stomach:0xb46654, pancreas:0xd69975,
  small_bowel:0xcd8f7a, large_bowel:0xae6656, kidney_cortex:0x793530, kidney_medulla:0xaa635e, gallbladder:0x58743a,
};
function normalize(s:string) {
  return s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,' ').trim()
    .replace(/\besophagus\b/g,'oesophagus').replace(/\bperoneal\b/g,'fibular');
}
function catalogue(atlas:Atlas) {
  const byKey=new Map(atlas.structures.map(r=>[r.key,r]));
  const rows=atlas.structures.map(r=>{
    const label=normalize(r.name);
    const searchable=normalize([r.name,r.latin,r.fma,r.ta2,r.system,r.tissue,...r.path].join(' '));
    return {r,label,searchable};
  });
  return {
    byId:(id:number)=>atlas.structures[id-1],
    byKey:(key:string)=>byKey.get(key),
    search(q:string,limit=50) {
      const query=normalize(q);
      if (!query) return atlas.structures.slice(0,Math.max(0,limit));
      const terms=query.split(' ');
      const matches:{score:number;r:StructureRecord}[]=[];
      for (const {label,r,searchable} of rows) {
        if (!terms.every(t=>searchable.includes(t))) continue;
        let score=label===query ? 0 : label.startsWith(query)?1:label.includes(query)?2:terms.every(t=>label.includes(t))?3:4;
        if (r.source==='mpfb' && label===query) score=-1;
        matches.push({score:score+label.length/1000,r});
      }
      return matches.sort((a,b)=>a.score-b.score).slice(0,Math.max(0,limit)).map(e=>e.r);
    }
  };
}
type Line={points:Float32Array;radii:Float32Array};
async function setup(ctx:Ctx) {
  const perf=profile(ctx),{p}=perf;
  performance.mark('anatomy:start');
  const report=(e:unknown)=>ctx.emit('error',{module:'anatomy',message:String(e)});
  const atlas:Atlas & { centerlines?: string }=await request('assets/anatomy/atlas.json').then(r=>r.json());
  performance.mark('anatomy:manifest');
  const state=new Visuals(atlas.count), commands=controls(ctx,atlas,state);
  const index=catalogue(atlas);
  p.catalogue=performance.now();
  const lines=new Map<string,Line>();
  let facts:Record<string,StructureFacts>={};
  const helpers=async()=>{
    if (atlas.centerlines) {
      const all:Record<string,number[][]>=await request(atlas.centerlines).then(r=>r.json());
      for (const [k,entries] of Object.entries(all)) {
        const points=new Float32Array(entries.length*3),radii=new Float32Array(entries.length);
        entries.forEach(([x,y,z,r],i)=>{points.set([x,y,z],i*3);radii[i]=r});
        lines.set(k,{points,radii});
      }
    }
  };
  const params=new URLSearchParams(typeof location!=='undefined'?location.search:'');
  const stream=!params.has('atlasEager') && (params.has('atlasStream') ||
    typeof document!=='undefined' && !!document.getElementById('opening'));
  const auxiliary=helpers().catch(report);
  const info=async()=>{try { facts=await request('assets/anatomy/facts.json').then(r=>r.json()); } catch(e){report(e);}};
  const factsReady=stream?info():null;
  const skeleton=await bodySkeleton(ctx);
  bindStateTexture(state);
  const chunks:Services['anatomy']['chunks']=[];
  const meshes:THREE.SkinnedMesh[]=[];
  ctx.scene.userData.sectionFollows=true;
  const lamina=new Lamina();
  const laminaNodes:THREE.SkinnedMesh[]=[];
  const draws:DrawSet[]=[], slice=new Slice(ctx,atlas);
  const fallback=new Map<TissueId,THREE.Material>();
  function material(t:TissueId) {
    if (ctx.services.render) return ctx.services.render.material(t,{skinned:true,doubleSided:true});
    let m=fallback.get(t);
    if (!m) {
      m=new BodyMaterial({color:palette[t]??0xb37867,roughness:.57,side:THREE.DoubleSide});
      fallback.set(t,m);
    }
    return m;
  }
  const files=atlas.chunks.filter(c=>c.lod===0);
  let changed=false,disposed=false;
  const byGeometry=new Map<THREE.BufferGeometry,DrawSet>();
  type Decoded=Awaited<ReturnType<typeof geometry>>;
  // A material must see every vertex attribute when the first pipeline is
  // created. Prepare the geometry before either motion or a draw can see it.
  const prepare=async(chunk:typeof files[number])=>{
    const decoded=await geometry(chunk,p);
    try { await ctx.scene.userData.prepareAnatomy?.(chunk.file,decoded.geometry); }
    catch(e) {report(e);}
    return decoded;
  };
  const attach=(chunk:typeof files[number],{geometry,overview,layers}:Decoded)=>{
    if(disposed){ geometry.dispose();return; }
    const begin=performance.now();
    const draw=new DrawSet(geometry,overview);
    slice.register(geometry);
    const mesh=new THREE.SkinnedMesh(draw.view,material(chunk.tissueClass));
    if(layers){lamina.attach(geometry,layers);laminaNodes.push(mesh);}
    mesh.name='anatomy/'+chunk.system+'/'+chunk.tissueClass;
    mesh.userData.chunk=chunk; mesh.frustumCulled=false;
    mesh.castShadow=mesh.receiveShadow=true;
    mesh.bind(skeleton,new THREE.Matrix4());
    mesh.visible=false;
    ctx.scene.add(mesh);
    meshes.push(mesh); chunks.push({chunk,geometry});
    draws.push(draw);byGeometry.set(geometry,draw);
    perf.track(draw.view);p.batchedMs+=performance.now()-begin;p.chunks++;
    changed=true;
  };
  const loadAll=async()=>{
    performance.mark('anatomy:chunks-start'); p.geometryStart=performance.now();
    if(!stream) {
      const loaded=await Promise.allSettled(files.map(prepare));
      loaded.forEach((item,i)=>{
        if (item.status==='rejected') report(item.reason);
        else attach(files[i],item.value);
      });
    } else {
      // A muscle can span multiple material files. Motion snapshots all of
      // these in one pass, so attach that group in a single turn.
      const bundle=files.filter(c=>c.tissueClass==='muscle'||c.tissueClass==='tendon');
      const pending=files.filter(c=>!bundle.includes(c));
      const groups=[bundle,...pending.map(c=>[c])].filter(g=>g.length);
      const priorities=['bone_cortical','muscle','myocardium','lung','artery','vein','nerve','liver',
        'large_bowel','small_bowel','stomach','airway','tooth','fascia','ligament','cartilage'];
      const rank=(group:typeof files)=>{
        if(group.some(c=>c.structures.some(id=>state.opacity(id)>.0001)))return -1;
        const k=priorities.indexOf(group[0].tissueClass);
        return k>=0?k:group[0].system==='integumentary'?100:50;
      };
      const yieldTask=()=>new Promise<void>(r=>setTimeout(r,0));
      const worker=async()=>{
        while(groups.length&&!disposed){
          let at=0,best=Infinity;
          for(let i=0;i<groups.length;i++){
            const score=rank(groups[i]); if(score<best){best=score;at=i;if(score<0)break;}
          }
          const group=groups.splice(at,1)[0];
          const ready:[typeof files[number],Decoded][]=[];
          for(const c of group) {
            if(disposed)break;
            try { ready.push([c,await prepare(c)]); } catch(e){ report(e); }
            if(group.length>1)await yieldTask();
          }
          for(const [c,d] of ready)attach(c,d);
          await yieldTask();
        }
      };
      await Promise.all(Array.from({length:5},worker));
    }
    performance.mark('anatomy:chunks');p.geometryEnd=performance.now();
    if(!disposed&&!chunks.length)throw new Error('No anatomy geometry decoded');
  };
  if(!stream)await loadAll();
  if (!ctx.services.render) void ctx.need('render').then(()=>{
    meshes.forEach((mesh,i)=>{mesh.material=material(chunks[i].chunk.tissueClass)});
  }).catch(report);
  await auxiliary;
  let startStream: (()=>void)|undefined;
  const svc:Services['anatomy'] & {loading:boolean; loaded:Promise<void>;excludeTriangles:(geometry:THREE.BufferGeometry,mask:Uint8Array|null)=>void}={
    loading:stream,loaded:Promise.resolve(),
    excludeTriangles(geometry,mask){
      const draw=byGeometry.get(geometry);
      if(!draw)throw new Error('Expected a canonical anatomy chunk');
      draw.exclude(mask);changed=true;
    },
    atlas, ...index, chunks, state, centerline:key=>lines.get(key), facts:key=>facts[key]
  };
  const cone=new Aperture(), eye=new THREE.Vector3(), point=new THREE.Vector3();
  const baseline=params.has('atlasFull');
  let wasSliced=false,wasOpen=false,lastScale=-1;
  const size=atlas.structures.map(({bbox:b})=>Math.max(b[3]-b[0],b[4]-b[1],b[5]-b[2]));
  const lod=(id:number,low?:boolean)=>{
    const r=atlas.structures[id-1];
    point.fromArray(r.centroid);
    const px=lastScale*size[id-1]/Math.max(.01,point.distanceTo(eye));
    return px<(low?160:122);
  };
  const skinId=index.byKey('skin')!.id;
  const casters=new Set<TissueId>(['muscle','bone_cortical','cartilage','lung','liver','brain_grey','stomach','large_bowel','small_bowel','myocardium','kidney_cortex','fascia','spleen','pancreas']);
  function update(dt:number){
    if(startStream){const go=startStream;startStream=undefined;setTimeout(go,0);}
    if(!p.firstFrame&&dt>0)p.firstFrame=performance.now();
    if(p.firstFrame&&!p.firstGPU&&dt>0&&performance.now()>p.firstFrame+1)p.firstGPU=performance.now();
    commands.tick(dt);
    slice.detached=commands.detached;
    const throughSkin=commands.throughSkin();
    if(slice.throughSkin!==throughSkin){
      slice.throughSkin=throughSkin;
      changed=true;
    }
    const body=ctx.services.body?.state;
    if (body) for (let i=1;i<body.muscleActivation.length && i<=atlas.count;i++) {
      const activation=body.muscleActivation[i];
      if ((activation || state.data[i*8+7]) && atlas.structures[i-1]?.tissue==='muscle') state.set(i,{activation});
    }
    const organs=ctx.services.physio?.state.organs;
    if (organs) for (const [key,entry] of Object.entries(organs)) {
      const r=index.byKey(key); if (r) state.set(r.id,{perfusion:entry.perfusion});
    }
    const open=!baseline&&!slice.active&&state.opacity(skinId)>.998&&!!ctx.services.body?.wounds.length&&cone.update(ctx);
    const scale=ctx.canvas.height*ctx.camera.zoom/(2*Math.tan(ctx.camera.fov*Math.PI/360));
    const zoom=!baseline&&(Math.abs(scale-lastScale)>.025*scale || eye.distanceToSquared(ctx.camera.position)>.0004);
    if(zoom){eye.copy(ctx.camera.position);lastScale=scale;}
    const lastView=!!slice.frustum;
    slice.frustum=!baseline&&!open&&state.opacity(skinId)<.998&&cone.view(ctx)?cone:undefined;
    if (state.flush() || changed || slice.active || wasSliced || wasOpen || open || zoom || lastView || slice.frustum) {
      wasOpen=open;
      changed=false;
      wasSliced=slice.active;
      let total=0;
      for (const draw of draws) total+=draw.count(state,slice);
      const cast=!slice.active && (state.opacity(skinId)<.998 || !!ctx.services.body?.wounds.length);
      const close=slice.frustum&&scale>ctx.canvas.height*1.35*Math.hypot(eye.x,eye.z);
      const clip=open||close?cone:undefined;
      p.visibleTriangles=0;
      for (let i=0;i<draws.length;i++) {
        const mesh=meshes[i];
        const tissue=chunks[i].chunk.tissueClass;
        const margin=tissue==='fascia'?.051:tissue==='bone_cortical'||tissue==='cartilage'?.032:.016;
        mesh.visible=draws[i].draw(total>2_800_000||open,clip,margin,baseline||slice.active?undefined:lod);
        if(mesh.visible)p.visibleTriangles+=mesh.geometry.drawRange.count/3;
        mesh.castShadow=cast && mesh.visible && casters.has(tissue) && (!open || !['fascia','cartilage','bone_cortical','muscle'].includes(tissue));
      }
    }
    if(laminaNodes.length)lamina.update(ctx.services.body?.state.boneMatrices,laminaNodes.some(m=>m.visible));
    const {camera,canvas}=ctx;
    const {x,y,z}=camera.position;
    const distance=Math.hypot(Math.max(0,Math.abs(x)-.17),Math.max(0,-y,y-1.71),z);
    const metresPerPixel=2*distance*Math.tan(camera.fov*Math.PI/360)/(camera.zoom*Math.max(1,canvas.height));
    // At about 1.3 pixels across, a subpixel nerve has continuous coverage
    // even on diagonals. Wounds and sections always use physical diameters.
    const width=slice.active || state.opacity(skinId)>.001 || ctx.services.body?.wounds.length
      ? 0 : Math.min(.0014,Math.round(.67*metresPerPixel*20000)/20000);
    for(let i=0;i<draws.length;i++) if(meshes[i].visible)draws[i].widen(width);
  }
  await (factsReady??info());
  p.ready=performance.now();update(0);
  if(stream)svc.loaded=new Promise<void>(resolve=>{
    startStream=()=>{void loadAll().catch(report).finally(()=>{svc.loading=false;resolve();});};
  });
  performance.mark('anatomy:ready');
  ctx.provide('anatomy',svc);
  return {update,dispose(){
    disposed=true;startStream?.();startStream=undefined;
    delete ctx.scene.userData.sectionFollows;
    perf.dispose(); commands.dispose();slice.dispose();
    for (const m of meshes) { ctx.scene.remove(m); m.geometry.dispose(); }
    for (const m of fallback.values()) m.dispose();
    state.texture.dispose();
  }};
}
let active:Awaited<ReturnType<typeof setup>>|undefined;
const anatomy:Module={
  id:'anatomy',
  async init(ctx){active=await setup(ctx);},
  update(dt){ active?.update(dt); },
  dispose(){active?.dispose();active=undefined;}
};
export default anatomy;