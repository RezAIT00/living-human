import type { BufferGeometry } from 'three/webgpu'
import type { Services } from '../core/contracts'

// Keep the canonical atlas index immutable. Several simultaneous operations
// can affect the same render chunk. Closing one restores only its own faces.
export class Exclusions{
  private masked=new Map<BufferGeometry,Map<object,Uint8Array>>()
  constructor(private anatomy:Services['anatomy']){}
  apply(key:object,g:BufferGeometry,mask:Uint8Array){
    let entries=this.masked.get(g)
    if(!entries)this.masked.set(g,entries=new Map())
    entries.set(key,mask)
    this.commit(g,entries)
  }
  release(key:object){
    for(const [g,entries] of this.masked){
      if(!entries.delete(key))continue
      this.commit(g,entries)
      if(!entries.size)this.masked.delete(g)
    }
  }
  private commit(g:BufferGeometry,entries:Map<object,Uint8Array>){
    let combined:Uint8Array|null=null
    for(const e of entries.values()){
      if(!combined)combined=entries.size>1?e.slice():e
      else for(let i=0;i<combined.length;i++)combined[i]|=e[i]
    }
    this.anatomy.excludeTriangles?.(g,combined)
  }
}
