// Build lookups on the original atlas buffers. A section can become visible
// between any two batches. It can take over the same iterator in that case.
export abstract class Prepared{
  private pending?:Generator<void>
  protected initialize(steps:Generator<void>,defer:boolean){
    this.pending=steps
    if(!defer)this.finish()
  }
  *prepare():Generator<void>{
    while(this.pending){
      if(this.pending.next().done)this.pending=undefined
      else yield
    }
  }
  protected finish(){
    while(this.pending)if(this.pending.next().done)this.pending=undefined
  }
}


// The hot path can complete a partially prepared operation immediately.
// No promise barrier or extra event is introduced into the command API.
export function complete<T>(work:Generator<void,T>):T{
  for(;;){
    const next=work.next()
    if(next.done)return next.value
  }
}
