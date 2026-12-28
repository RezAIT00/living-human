import type { BufferGeometry } from 'three/webgpu';
import type { Ctx } from '../core/contracts';

export function profile(ctx:Ctx) {
  const start=performance.now();
  const p=ctx.scene.userData.atlasPerf={
    start,catalogue:0, ready:0, geometryStart:0, geometryEnd:0, firstFrame:0, firstGPU:0,
    chunks:0, decodedMs:0, batchedMs:0, transferBytes:0, fetchMs:0, firstFile:Infinity,lastFile:0,
    uploadedBytes:0, uploadMs:0, visibleTriangles:0
  };
  const tracked=new WeakSet<object>();
  const profiling=typeof location!=='undefined' && new URLSearchParams(location.search).has('atlasProfile');
  // Opt-in timer around Three's mapped-buffer writes. This measures CPU submission,
  // excluding shader compilation, subsequent frames and asynchronous GPU work.
  const restore:(()=>void)[]=[];
  if (profiling && ctx.renderer) {
    const b=(ctx.renderer as any).backend;
    for (const key of ['createAttribute','createIndexAttribute']) {
      const orig=b[key]; if(!orig)continue;
      b[key]=function(attr:any,...args:unknown[]) {
        if(!tracked.has(attr))return orig.call(this,attr,...args);
        const t=performance.now();
        try {return orig.call(this,attr,...args);}
        finally {p.uploadedBytes+=attr.array.byteLength; p.uploadMs+=performance.now()-t;}
      };
      restore.push(()=>{b[key]=orig;});
    }
  }
  return {p,track(g:BufferGeometry){
    if (!profiling) return;
    if(g.index)tracked.add(g.index);
    for (const a of Object.values(g.attributes))tracked.add(a);
  }, dispose(){for(const fn of restore)fn()}};
}