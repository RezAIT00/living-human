import type {Command,Services} from '../core/contracts';
import type {Impulse} from './fields';
import {Path,type Point} from './path';
import {clamp} from './state';

type Stimulus=Extract<Command,{type:'stimulus'}>;
interface Segment {
  id:number; path:Path; start:number; end:number;
  from:number;to:number;speed:number;strength:number;
}
interface Arc {segments:Segment[];elapsed:number;end:number}

// Fast afferents and motor axons are much quicker than a frame. Evaluate
// their propagation analytically at render time, independently of 5 ms bins.
export class Reflexes {
  private arcs:Arc[]=[];
  private readonly routes=new Map<string,Path>();
  readonly impulses:Impulse[]=[];
  constructor(private readonly atlas:Services['anatomy']){}
  clear(){this.arcs.length=this.impulses.length=0}
  stimulate(c:Stimulus){
    if(!['knee_jerk','pain','touch'].includes(c.kind)||c.intensity<=.1)return;
    const knee=c.kind==='knee_jerk';
    const at=c.at??(knee?[-.1,.445,.06]:[.29,.706,.094]);
    const side=at[0]<0?'right_':'left_';
    const segments:Segment[]=[];
    let elapsed=knee?.002:.001;
    const strength=clamp(c.intensity);
    const add=(base:string,direction:1|-1,speed:number,nearest?:Point)=>{
      const key=side+base,r=this.atlas.byKey(key);
      if(!r||r.tissue!=='nerve')return;
      let path=this.routes.get(key);
      if(!path){
        const data=this.atlas.centerline(key);
        if(!data||data.radii.length<2)return;
        path=new Path(data);this.routes.set(key,path);
      }
      const from=nearest?path.nearest(nearest):direction<0?1:0,to=direction<0?0:1;
      const start=elapsed;
      elapsed+=Math.abs(to-from)*path.length/speed;
      if(elapsed>start)segments.push({id:r.id,path,from,to,start,end:elapsed,speed,strength});
    };
    const sensory=c.kind==='touch'?51:17; // A-beta touch or A-delta first pain
    if(knee){
      // Quadriceps spindle → femoral nerve → lumbar cord → same nerve.
      add('femoral_nerve',-1,96);
      elapsed+=.0022;
      add('femoral_nerve',1,63);
    }else if(Math.abs(at[0])>.15&&at[1]>.59){
      if(at[1]<.84){
        if(at[1]<.79)add('proper_palmar_digital_branches_of_median_nerve',-1,sensory,at);
        add('common_palmar_digital_branches_of_median_nerve',-1,sensory,at[1]>=.79?at:undefined);
      }
      add('median_nerve',-1,sensory,at[1]>=.84?at:undefined);
      add('lateral_root_of_median_nerve',-1,sensory);
      add('lateral_cord_of_brachial_plexus',-1,sensory);
      add('anterior_division_of_middle_trunk_of_brachial_plexus',-1,sensory);
      add('middle_trunk_of_brachial_plexus',-1,sensory);
      add('roots_of_brachial_plexus',-1,sensory);
      if(c.kind==='pain'){
        elapsed+=.013; // interneurons and recruitment in the withdrawal arc
        add('roots_of_brachial_plexus',1,61);
        add('superior_trunk_of_brachial_plexus',1,61);
        add('anterior_division_of_superior_trunk_of_brachial_plexus',1,61);
        if(this.atlas.centerline(side+'lateral_cord_of_brachial_plexus'))add('lateral_cord_of_brachial_plexus',1,61);
        else elapsed+=.0018;
        add('musculocutaneous_nerve',1,61);
      }
    }else if(at[1]<.96){
      if(at[1]<.54)add('tibial_nerve',-1,sensory,at);
      add('sciatic_nerve',-1,sensory,at[1]>=.54?at:undefined);
      if(c.kind==='pain'){elapsed+=.018;add('sciatic_nerve',1,61)}
    }
    if(segments.length){
      this.arcs.push({segments,elapsed:0,end:elapsed});
      if(this.arcs.length>12)this.arcs.shift();
    }
  }
  step(dt:number){
    this.impulses.length=0;
    for(let i=this.arcs.length-1;i>=0;i--){
      const arc=this.arcs[i],t=arc.elapsed;
      for(const seg of arc.segments) {
        if(t<seg.start||t>=seg.end)continue;
        const s=seg.from+(seg.to-seg.from)*(t-seg.start)/(seg.end-seg.start);
        this.impulses.push({id:seg.id,s,at:seg.path.point(s),speedMps:seg.speed,
          direction:seg.to>seg.from?1:-1,strength:seg.strength});
      }
      arc.elapsed+=dt;
      if(t>=arc.end)this.arcs.splice(i,1);
    }
    return this.impulses;
  }
}
