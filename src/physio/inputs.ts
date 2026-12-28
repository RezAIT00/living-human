import type { Command, PhysioState, Wound, Services } from '../core/contracts';
import { clamp, relax } from './state';

export const conditions = ['blood_loss','asthma','anaemia','heart_failure','diabetes','fever','hypertension','renal_failure','hypothyroidism'] as const;
export const drugs = ['propranolol','adrenaline','atropine','salbutamol','furosemide','heparin'] as const;
const halfLives = [4*3600, 160, 3*3600, 4*3600, 5400, 3600]; // effective one-compartment decay, s
const scales = [25,.35,.8,2,25,15]; // model saturation scales in mg, not dosing guidance
export type Injury = Pick<Wound,'id'|'vessels'|'open'> & { surface: number; arterial: number[]; venous: number[]; caliber?: Record<number,number>; arteryKeys?:string[]; cautery?:number };
export type Input = (Command & {artery?:string}) | {type:'injury'; injury:Injury} | {type:'bite'; food:string};
export function woundInput(w: Wound & {procedure?:string;stage?:number;cutFraction?:number}, atlas?: Services['anatomy']): Injury {
  let length = 0;
  for(let i=1;i<w.path.length;i++) {
    const [a,b,c]=w.path[i-1], [x,y,z]=w.path[i]; length += Math.hypot(x-a,y-b,z-c);
  }
  const arterial:number[]=[],venous:number[]=[];
  const arteryKeys:string[]=[];
  const caliber:Record<number,number>={};
  for(const id of w.vessels) {
    const r=atlas?.byId(id),line=r&&atlas?.centerline(r.key);
    (r?.tissue==='artery'?arterial:venous).push(id);
    if(r?.tissue==='artery')arteryKeys.push(r.key);
    if(!line)continue;
    // Match local vessel radius to the closest centreline sample. Material deformation,
    // tortuosity and downstream resistance are grouped into the discharge coefficient.
    let min=Infinity;
    const {points,radii}=line;
    for(let i=0;i<radii.length;i++)for(const [x,y,z] of w.path){
      const d=(x-points[3*i])**2+(y-points[3*i+1])**2+(z-points[3*i+2])**2;
      if(d<min){min=d;caliber[id]=clamp(radii[i]*1000,.18,6)}
    }
  }
  // Staged openings simulate sealing the body-wall vessels. Free incisions have no seal.
  const cautery=w.procedure?clamp(((w.stage??0)-.15)/.23):0;
  // A staged stroke keeps the full path. Only diffuse oozing depends on
  // exposed length. The body already filters vessels at the moving blade.
  const fraction=clamp(w.cutFraction??1);
  const surface=clamp(length*fraction*w.depthM*1e4,.08*fraction,60);
  return {id:w.id, vessels:w.vessels, open:w.open, arterial, venous, caliber, arteryKeys, cautery, surface};
}
interface Lesion { injury: Injury; clot: number; flow: number }

export class Inputs {
  mode = 'stand';
  speed = 0; incline = 0;
  ambientC = 23; fio2 = .21; altitudeM = 0;
  hold_breath = false; sleep = false; stress = 0;
  alert = 0;
  readonly disease = Object.fromEntries(conditions.map(k=>[k,0])) as Record<typeof conditions[number],number>;
  readonly effects = Object.fromEntries(drugs.map(k=>[k,0])) as Record<typeof drugs[number],number>;
  private exposure = new Float64Array(drugs.length);
  wounds = new Map<number,Lesion>();
  private sutured = new Set<number>();
  private clamped = new Set<number>();
  private ligated=new Map<number,string>();
  readonly blocked=new Set<string>();
  private removed = 0;
  private updateSupply(){
    this.blocked.clear();
    for(const key of this.ligated.values())this.blocked.add(key);
    for(const w of this.wounds.values())for(const key of w.injury.arteryKeys??[])this.blocked.add(key);
  }

  set(c:Input, s: PhysioState) {
    switch(c.type) {
      case 'eat': case 'drink': this.mode='eat';this.speed=0;break;
      case 'motion':
        this.mode = c.mode;
        this.speed = clamp(c.speed ?? (c.mode==='walk'?1.39:3.2),0,10);
        this.incline = clamp(Math.tan((c.incline??0)*Math.PI/180),-.2,.35);
        break;
      case 'physio': {
        const env=c.set;
        if(env.timeScale!==undefined) s.timeScale=clamp(env.timeScale,0,3600);
        if(env.hold_breath!==undefined) this.hold_breath=env.hold_breath;
        if(env.sleep!==undefined) this.sleep=env.sleep;
        if(env.ambientC!==undefined) this.ambientC=clamp(env.ambientC,-25,55);
        if(env.altitudeM!==undefined) this.altitudeM=clamp(env.altitudeM,-400,11000);
        if(env.fio2!==undefined) this.fio2=clamp(env.fio2,0,1);
        if(env.stress!==undefined) this.stress=clamp(env.stress);
        break;
      }
      case 'condition': {
        const key = c.name.toLowerCase().replace(/[ -]/g,'_').replace(/^(hemorrhage|haemorrhage|bleeding)$/,'blood_loss').replace('anemia','anaemia');
        if (!Object.hasOwn(this.disease,key)) break;
        this.disease[key as typeof conditions[number]] = clamp(c.severity);
        if(key==='blood_loss'){
          // Fraction of baseline volume removed once. Subsequent compensation is entirely endogenous.
          const removed=5000*clamp(c.severity,0,.85);
          s.blood.volumeMl=Math.max(400,s.blood.volumeMl+this.removed-removed);
          this.removed=removed;
        }
        break;
      }
      case 'drug': {
        const i=drugs.findIndex(k=>k===c.name.toLowerCase().replace('epinephrine','adrenaline'));
        if(i>=0) this.exposure[i] += clamp(c.doseMg,0,10000);
        break;
      }
      case 'stimulus': {
        const strength=clamp(c.intensity);
        const response = {touch:'Withdrawal',pain:'Nociceptive withdrawal',light:'Pupillary constriction',sound:'Acoustic startle',knee_jerk:'Patellar reflex',smell:'Salivation'}[c.kind];
        if(strength>.1) s.neuro.reflexes.push({name:response,t:s.t});
        if(c.kind==='pain') s.neuro.pain=clamp(s.neuro.pain+strength);
        this.alert = Math.max(this.alert,strength*(c.kind==='sound'||c.kind==='pain'?.8:.2));
        break;
      }
      case 'injury': {
        if(this.sutured.has(c.injury.id)) break;
        const w = this.wounds.get(c.injury.id);
        if(w) w.injury=c.injury;
        else {
          this.wounds.set(c.injury.id,{injury:c.injury,clot:0,flow:0});
          s.neuro.pain=clamp(s.neuro.pain+.3+c.injury.surface*.05);
          s.neuro.reflexes.push({name:'Nociceptive withdrawal',t:s.t});
        }
        break;
      }
      case 'clamp':
        if(c.on){this.clamped.add(c.vessel);if(c.artery)this.ligated.set(c.vessel,c.artery)}
        else {this.clamped.delete(c.vessel);this.ligated.delete(c.vessel)}
        break;
      case 'suture': this.sutured.add(c.wound);this.wounds.delete(c.wound); break;
      case 'heal': this.sutured.clear();this.wounds.clear(); this.clamped.clear();this.ligated.clear(); s.neuro.pain=0; break;
    }
    if(c.type==='clamp'||c.type==='heal'||c.type==='suture'||c.type==='injury')this.updateSupply();
  }
  update(s:PhysioState, dt:number) {
    for(let i=0;i<drugs.length;i++){
      const x=this.exposure[i];
      if(!x) continue;
      this.effects[drugs[i]]=x/(x+scales[i]);
      this.exposure[i]*=Math.exp(-.693147*dt/halfLives[i]);
    }
    this.alert *= Math.exp(-dt/4);
    while(s.neuro.reflexes.length && s.t-s.neuro.reflexes[0].t>4) s.neuro.reflexes.shift();
    let pain=0;
    for(const w of this.wounds.values()) {
      const size = Math.min(1,.1*w.injury.surface);
      w.clot=relax(w.clot,1,dt,(65+100*size+250*w.injury.arterial.length)*(1+8*this.effects.heparin));
      pain+= (.1+.28*size+.18*w.injury.open)*(1-.8*w.clot);
    }
    s.neuro.pain=relax(s.neuro.pain,clamp(pain),dt,8);
  }
  bleed(s:PhysioState,dt:number) {
    const a = Math.sqrt(Math.max(0,s.heart.pAorta/95)), v = Math.sqrt(Math.max(.02,s.heart.pRA/4));
    let total=0;
    for(const w of this.wounds.values()) {
      const {surface,arterial,venous,open,caliber} = w.injury;
      const seal=w.injury.cautery??0;
      let mlMin=0;
      for(const id of arterial) if(!this.clamped.has(id)) mlMin+=105*a*(caliber?.[id]??1)**2;
      for(const id of venous) if(!this.clamped.has(id)) mlMin+=24*v*(caliber?.[id]??1)**2;
      mlMin=mlMin*(1-.94*seal)+2.6*surface*a*(1-.88*seal);
      w.flow=mlMin * (1 + .6*open) * (1-w.clot)**2;
      total+=w.flow;
    }
    const limit=Math.min(s.heart.outputLpm*850,Math.max(0,s.blood.volumeMl-400)*60/dt);
    if(total>limit){
      for(const w of this.wounds.values())w.flow*=limit/total;
      total=limit;
    }
    s.blood.bleedingMlMin=total;
    s.blood.volumeMl=Math.max(400,s.blood.volumeMl - dt*total/60);
  }
  demand() {
    const v=this.speed,i=this.incline;
    // Level walking is calibrated at 5 km/h against activity code 17190.
    // Relative cost versus grade from Minetti et al., J Appl Physiol 93 (2002),
    // p.1041. Downhill braking costs energy even on the steepest allowed grades.
    if(this.mode==='walk'){
      const cost=((((280.5*i-58.7)*i-76.8)*i+51.9)*i+19.6)*i+2.5;
      return 1+v*(1+.72*v)*cost/2.5;
    }
    if(this.mode==='run'){
      const cost=((((155.4*i-30.4)*i-43.3)*i+46.3)*i+19.5)*i+3.6;
      return 1+v*3.1*cost/3.6;
    }
    return this.sleep?.89:this.mode==='eat'||this.mode==='reach'?1.3:1;
  }
}
