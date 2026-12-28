import {territory} from './vascular';
import type { Ctx, Module, Services, Wound } from '../core/contracts';
import { Signals } from './signals';
import { Reflexes } from './reflex';
import { restingState } from './state';
import { woundInput, type Input } from './inputs';

class Trace {
  private buffer: Float32Array;
  head=0;
  used=0;
  constructor(readonly keys:string[], readonly hz:number, seconds:number) {
    this.buffer=new Float32Array(keys.length*Math.round(seconds*hz));
  }
  push(series:Float32Array) {
    const size=this.buffer.length;
    if(series.length>=size) {
      this.buffer.set(series.subarray(series.length-size));this.used=size;this.head=0;return;
    }
    const first=Math.min(series.length,size-this.head);
    this.buffer.set(series.subarray(0,first),this.head);
    if(first<series.length)this.buffer.set(series.subarray(first));
    this.head=(this.head+series.length)%size;
    this.used=Math.min(this.buffer.length,this.used+series.length);
  }
  read(key:string,seconds:number) {
    const i=this.keys.findIndex(f=>f===key || f.endsWith('.'+key));
    if(i<0) return;
    const width=this.keys.length, size=this.buffer.length;
    const n=Math.min(this.used/width, Math.max(0,Math.ceil(seconds*this.hz)));
    const values=new Float32Array(n);
    for(let j=0;j<n;j++) values[j]=this.buffer[(size+this.head+i+(j-n)*width)%size];
    return values;
  }
}
let pump: (dt:number)=>void, worker:Worker|undefined;
const physio:Module = {
  id:'physio',
  async init(ctx:Ctx) {
    const waveform=new Trace(['t','heart.ecgMv','heart.pAorta','lungs.volumeMl','blood.spo2','lungs.airflowLps'],200,60);
    const state=restingState();
    const trends=new Trace(['time','blood.glucoseMgDl',...Object.keys(state.hormones).map(k=>'hormones.'+k),'heart.bpm','heart.map','lungs.vo2','blood.volumeMl'],.2,86400);
    const service:Services['physio']={state,history:(key,sec)=>waveform.read(key,sec)??trends.read(key,sec)??new Float32Array()};
    let generation=0,busy=false,elapsed=0,paused=false,speed=1;
    let walkingTo=false;
    let nerves:Reflexes|undefined;
    const commands:Input[]=[];
    for(const k of ['physio','pause','motion','condition','drug','stimulus','eat','drink','heal','clamp','suture','reset'] as const) {
      ctx.onCmd(k,c=>{
        if(c.type==='pause')paused=c.on;
        if(c.type==='motion')walkingTo=!!c.destination;
        if(c.type==='eat'||c.type==='drink'||c.type==='reset')walkingTo=false;
        if(c.type==='physio'&&c.set.timeScale!==undefined)speed=Math.min(3600,Math.max(0,c.set.timeScale));
        if(c.type==='stimulus'){
          const at=c.at&&ctx.services.body?.worldToRest?.(c.at);
          nerves?.stimulate(at?{...c,at}:c);
        }
        if(c.type==='reset') {
          paused=false;speed=1;nerves?.clear();
          generation++;
          waveform.head=waveform.used=trends.head=trends.used=0;
          commands.length=0; elapsed=0;
        }
        if(c.type==='clamp'){
          const record=ctx.services.anatomy?.byId(c.vessel);
          commands.push({...c,artery:record?.tissue==='artery'?record.key:undefined});
        }else commands.push(c);
      });
    }
    const injury=(w:Wound)=>commands.push({type:'injury',injury:woundInput(w,ctx.services.anatomy)});
    ctx.on('wound',w=>{
      injury(w);
      if(w.path.length)nerves?.stimulate({type:'stimulus',kind:'pain',intensity:.9,at:w.path[0]});
    });
    ctx.on('woundChanged',injury);
    ctx.on('healed',()=>commands.push({type:'heal'}));
    ctx.on('bite',({food})=>commands.push({type:'bite',food}));
    // Alias organ compartments once when the catalogue becomes available. No per-frame atlas traversal.
    const organs=state.organs;
    const initial:Record<string,string>={};
    let signals:Signals|undefined;
    void ctx.need('anatomy').then(a=>{
      const {atlas}=a;
      signals=new Signals(a);
      nerves=new Reflexes(a);
      signals.apply(state);
      for(const r of atlas.structures) {
        const k=territory(r);
        if(k) initial[r.key]=k;
      }
      for(const [key,id] of Object.entries(initial)) organs[key]=organs[id]??={perfusion:1,o2:1,function:1};
    });
    worker=new Worker(new URL('./worker.ts',import.meta.url),{type:'module'});
    worker.onerror=e=>ctx.emit('error',{module:'physio',message:e.message});
    worker.onmessage=({data})=>{
      busy=false;
      if(data.generation!==generation) return;
      for(const k in data.state.organs) Object.assign(organs[k]??={perfusion:1,o2:1,function:1},data.state.organs[k]);
      Object.assign(state,data.state,{organs});
      if(nerves)state.neuro.impulses=nerves.impulses;
      waveform.push(data.samples); trends.push(data.trends);
      for(const [k,e] of data.events) ctx.emit(k,e);
      for(const f of data.flows) ctx.emit('bleed',f);
    };
    pump=dt=>{
      const body=ctx.services.body?.state;
      if(walkingTo&&body?.mode==='stand'&&body.destination===null){
        // A destination ends locomotion inside the body module, without another user command.
        commands.push({type:'motion',mode:'stand'});walkingTo=false;
      }
      if(nerves){
        if(!state.alive)nerves.clear();
        state.neuro.impulses=nerves.step(paused?0:dt*speed);
        signals?.apply(state);
      }
      if(!commands.length&&(paused||!state.alive||!state.timeScale))return;
      elapsed+=dt;
      if(!busy && (elapsed>0||commands.length)) {
        worker?.postMessage({dt:elapsed,commands:commands.splice(0),generation});
        busy=true;elapsed=0;
      }
    };
    ctx.provide('physio',service);
  },
  update(dt) {pump(dt)},
  dispose() {worker?.terminate()}
};
export default physio;
