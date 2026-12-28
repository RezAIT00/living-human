import type { Events } from '../core/contracts';
import { restingState, respiratoryWave } from './state';
import { Circulation, DT } from './circulation';
import { Regulation } from './regulation';
import { Digestion } from './digestion';
import { Inputs, type Input } from './inputs';

export type Announcement = { [K in keyof Events]: [K, Events[K]] }[keyof Events];
const slowSteps = 50;
export class Engine {
  state = restingState();
  paused = false;
  events: Announcement[] = [];
  samples: number[] = [];
  slowSamples: number[] = [];
  circulation = new Circulation();
  regulation = new Regulation();
  inputs = new Inputs();
  digestion = new Digestion();
  private ticks = 0;
  private remainder = 0;
  constructor() {
    // Start from a periodic solution, not an empty vascular tree.
    for(let i=0;i<20*200;i++) this.circulation.step(this.state);
    while(this.state.heart.phase>.006) this.circulation.step(this.state);
    this.circulation.conduction.sample(this.state.heart);
    this.regulation.vessels.step(this.state,this.inputs,0,0,0,250,.25);
    this.digestion.sample(this.state);
  }
  command(c: Input) {
    if (c.type === 'pause') this.paused = c.on;
    if (c.type === 'reset') { Object.assign(this,new Engine()); return; }
    this.inputs.set(c,this.state);
    this.digestion.command(c,this.events);
  }
  advance(dt: number, record=true) {
    if(this.paused || !Number.isFinite(dt) || dt<0) return;
    const s=this.state, h=s.heart, l=s.lungs;
    this.remainder += dt * s.timeScale * 200;
    const steps=Math.floor(this.remainder+1e-8);
    this.remainder-=steps;
    const publish = record && steps < 4000;
    for(let i=0;i<steps && s.alive;i++) {
      s.t = ++this.ticks / 200;
      const lp = l.phase;
      this.circulation.step(s);
      l.phase += l.ratePerMin/12000;
      if(l.phase>=1) l.phase-=1;
      respiratoryWave(s);
      if(publish) {
        if (l.phase < lp || (l.phase >= .4 && lp < .4)) this.events.push(['breath',{t:s.t, inhale:l.phase < lp}]);
        if (this.circulation.conduction.fired) this.events.push(['heartbeat',{t:s.t}]);
      }
      const sample=record&&i>=steps-12000;
      if(sample || i===steps-1) this.circulation.conduction.sample(h);
      if(sample) this.samples.push(s.t,h.ecgMv,h.pAorta,l.volumeMl,s.blood.spo2,l.airflowLps);
      if(this.inputs.wounds.size || s.blood.bleedingMlMin) this.inputs.bleed(s,DT);
      if(this.digestion.activeSwallow && this.ticks%5===0) this.digestion.swallow(s,5*DT,this.events);
      if(this.ticks%slowSteps===0) {
        const interval=DT*slowSteps;
        this.inputs.update(s,interval);
        this.digestion.step(s,interval);
        if(this.inputs.mode==='eat'&&!this.digestion.activeSwallow) this.inputs.mode='stand';
        this.regulation.step(s,this.circulation,this.inputs,this.digestion,interval);
        if(record && this.ticks%1000===0) this.slowSamples.push(s.t,s.blood.glucoseMgDl,...Object.values(s.hormones),h.bpm,h.map,l.vo2,s.blood.volumeMl);
      }
    }
    this.digestion.sample(s);
    if(!s.alive) {
      h.bpm=h.outputLpm=h.ecgMv=h.pAorta=h.systolic=h.diastolic=h.map=h.strokeVolumeMl=0;
      l.ratePerMin=l.airflowLps=l.vo2=l.vco2=0;
      s.consciousness=0;
    }
  }
}
