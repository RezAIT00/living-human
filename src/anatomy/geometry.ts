import { fetchAsset } from '@/core/assets';
import { BufferAttribute, BufferGeometry } from 'three/webgpu';
import { MeshoptDecoder } from 'meshoptimizer/decoder';
import type { Attachments } from './lamina';
import type { AnatomyChunk } from '../core/contracts';

export const asset = (path: string) => import.meta.env.BASE_URL + path.replace(/^\//, '');
export async function request(path: string) {
  const res = await fetchAsset(asset(path));
  if (!res.ok) throw new Error(`${path} (${res.status})`);
  return res;
}

// The exporter guarantees one indexed primitive and one buffer view per attribute.
// Reading the GLB directly avoids constructing a new Three.js bone tree for each draw.
export async function geometry(chunk: AnatomyChunk, timing?:{decodedMs:number;transferBytes:number;fetchMs:number;firstFile:number;lastFile:number}) {
  const t=performance.now();
  const [file] = await Promise.all([request(chunk.file).then(r => r.arrayBuffer()), MeshoptDecoder.ready]);
  const start=performance.now();
  if (timing) {timing.firstFile=Math.min(timing.firstFile,t);timing.lastFile=Math.max(timing.lastFile,start);timing.fetchMs+=start-t;timing.transferBytes+=file.byteLength;}
  const head = new DataView(file);
  if (head.getUint32(0,true) !== 0x46546c67) throw new Error(`Invalid GLB: ${chunk.file}`);
  const size = head.getUint32(12,true);
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(file,20,size)));
  const primitive = doc.meshes[0].primitives[0];
  function read(index: number) {
    const accessor = doc.accessors[index];
    const view = doc.bufferViews[accessor.bufferView];
    const ext = view.extensions.EXT_meshopt_compression;
    const buffer = new Uint8Array(view.byteLength);
    const compressed = new Uint8Array(file, 28+size+ext.byteOffset, ext.byteLength);
    MeshoptDecoder.decodeGltfBuffer(buffer,ext.count,ext.byteStride,compressed,ext.mode,ext.filter);
    return buffer.buffer;
  }
  const attrs = primitive.attributes;
  const result = new BufferGeometry();
  const xyz = new Float32Array(read(attrs.POSITION));
  const count = xyz.length/3;
  result.setAttribute('position', new BufferAttribute(xyz,3));
  for (const [name,k] of [['normal',3],['tangent',4]] as const) {
    const packed = new Int16Array(read(attrs[name.toUpperCase()]));
    const unorm = new Float32Array(count*k);
    for (let i=0; i<count; i++) for (let j=0; j<k; j++) unorm[i*k+j] = packed[4*i+j] / 32767;
    result.setAttribute(name,new BufferAttribute(unorm,k));
  }
  // Use float ids for the shared TSL materials. All uint16 ids are exact as floats.
  const ids = new Float32Array(new Uint32Array(read(attrs._STRUCTUREID)));
  result.setAttribute('_structureid',new BufferAttribute(ids,1));
  result.setAttribute('skinIndex',new BufferAttribute(new Uint16Array(new Uint8Array(read(attrs.JOINTS_0))),4));
  if (attrs._RADIUS!==undefined)
    result.setAttribute('_radius',new BufferAttribute(new Float32Array(read(attrs._RADIUS)),1));
  if (attrs._CLEARANCE!==undefined)
    result.setAttribute('_clearance',new BufferAttribute(new Float32Array(read(attrs._CLEARANCE)),1));
  const weights = new Float32Array(new Uint8Array(read(attrs.WEIGHTS_0)));
  for (let j=0; j<weights.length; j++) weights[j] /= 255;
  result.setAttribute('skinWeight',new BufferAttribute(weights,4));
  const index = new Uint32Array(read(primitive.indices));
  if (index.length !== chunk.triangles*3) throw new Error(`Mismatched geometry: ${chunk.file}`);
  result.setIndex(new BufferAttribute(index,1));
  result.computeBoundingBox(); result.computeBoundingSphere();
  const extra=doc.meshes[0].extras?.overviewIndices;
  const overview=Number.isInteger(extra)&&extra!==primitive.indices ? new Uint32Array(read(extra)) : index;
  if(timing)timing.decodedMs+=performance.now()-start;
  const link=doc.meshes[0].extras?.layers;
  const layers:Attachments|undefined=link&&{
    controls:link.controls,
    packed:new Float32Array(read(link.packed)),
    sets:link.sets.map(({id,map}:{id:number;map:number})=>({id,map:new Uint32Array(read(map))}))
  };
  return {geometry:result, overview, layers};
}