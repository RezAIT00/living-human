import type {Services,StructureRecord} from '../core/contracts';
import type {ModelState,Tension} from './fields';
import {Path} from './path';

type Region=keyof Tension;
function muscleSite(r:StructureRecord):Region|undefined{
  if(r.tissue!=='myocardium')return;
  if(r.key.includes('septum'))return 'septum';
  if(r.key.includes('papillary'))return 'apex';
  const left=r.key.includes('left');
  if(r.key.endsWith('atrium'))return left?'la':'ra';
  if(r.key.endsWith('ventricle'))return left?'lv':'rv';
  return 'base';
}

// Atlas owns the texture. Physiology supplies sparse updates for the non-skeletal channels.
export class Signals {
  private readonly myocardium=new Map<number,Region>();
  private readonly previous=new Set<number>();
  private readonly colon:{id:number;end:number}[]=[];
  private total=0;
  constructor(private readonly anatomy:Services['anatomy']) {
    for(const r of anatomy.atlas.structures){
      const site=muscleSite(r);if(site)this.myocardium.set(r.id,site);
    }
    for(const key of ['ascending_colon','transverse_colon','descending_colon','sigmoid_colon']){
      const r=anatomy.byKey(key),line=anatomy.centerline(key);
      if(!r||!line)continue;
      this.total+=new Path(line).length;
      this.colon.push({id:r.id,end:this.total});
    }
  }
  apply(s:ModelState){
    const tex=this.anatomy.state;
    const tension=s.heart.tension,activation=s.heart.activation;
    if(tension)for(const [id,site] of this.myocardium)
      tex.set(id,{activation:s.alive?Math.max(tension[site],activation?.[site]??0):0});
    for(const id of this.previous)tex.set(id,{activation:0});
    this.previous.clear();
    if(!s.alive)return;
    for(const signal of s.neuro.impulses??[]){
      tex.set(signal.id,{activation:signal.strength});this.previous.add(signal.id);
    }
    for(const wave of s.gut.waves??[]){
      const stage=wave.stage==='pharynx'?(wave.s<.37?'oropharynx':'laryngopharynx'):wave.stage;
      const id=stage==='colon'?this.colon.find(c=>c.end>=wave.s*this.total)?.id:this.anatomy.byKey(stage)?.id;
      if(!id||stage==='mouth')continue;
      tex.set(id,{activation:Math.max(tex.get(id).activation,wave.strength)});this.previous.add(id);
    }
  }
}
