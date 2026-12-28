import { recover, format, isPacked } from './predict';
import { MeshoptDecoder } from 'meshoptimizer';
/** The arrays of one mesh: packed data in, what the graphics card takes out. Used by the worker, and on the page where there is no worker. */
export interface Unpacked { pos: Uint16Array<ArrayBuffer>; nor: Int8Array<ArrayBuffer>; surf: Uint8Array<ArrayBuffer>; mid: Uint8Array<ArrayBuffer>; index: Uint32Array<ArrayBuffer> }
export async function unpack(verts: number, indices: number, a: Uint8Array, b: Uint8Array): Promise<Unpacked> {
  await MeshoptDecoder.ready; const v = new Uint8Array(verts * 20), ix = new Uint8Array(indices * 4);
  MeshoptDecoder.decodeIndexBuffer(ix, indices, 4, b);
  if (isPacked(a)) recover(v, new Uint32Array(ix.buffer), a.subarray(format.length));
  else MeshoptDecoder.decodeVertexBuffer(v, verts, 20, a);
  const pos = new Uint16Array(verts * 4), nor = new Int8Array(verts * 4), surf = new Uint8Array(verts * 4), mid = new Uint8Array(verts * 4), v16 = new Uint16Array(v.buffer), v8 = new Int8Array(v.buffer);
  for (let i = 0; i < verts; i++) for (let q = 0; q < 4; q++) { pos[i * 4 + q] = v16[i * 10 + q]; nor[i * 4 + q] = v8[i * 20 + 8 + q]; surf[i * 4 + q] = v[i * 20 + 12 + q]; mid[i * 4 + q] = v[i * 20 + 16 + q]; }
  return { pos, nor, surf, mid, index: new Uint32Array(ix.buffer) };
}
