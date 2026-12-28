import {clamp} from './state';
import type {HeartSites,ModelState} from './fields';

type Heart=ModelState['heart'];
function empty():HeartSites {
  return {sa:0,ra:0,la:0,av:0,his:0,rightBundle:0,leftBundle:0,purkinje:0,septum:0,apex:0,rv:0,lv:0,base:0};
}
// Local upstroke current of one distributed myocardial region.
function front(dt:number, width:number) {
  const u=dt/width;
  if(u<=-1||u>=1)return 0;
  const x=1-u*u;
  return x*x*x;
}
function atrial(t:number,duration:number){
  if(t<=0||t>=duration)return 0;
  const y=t/duration;
  return 16*y*y*(1-y)*(1-y);
}
// Double-Hill elastance, using integer powers for the 200 Hz circulation loop.
function tension(t:number,duration:number) {
  if(t<=0||t>=1.6*duration)return 0;
  const z=t/duration,x=z*z,x4=x*x,x8=x4*x4;
  return 1.30*x/(x+.45*.45)/(1+x8*x8*x8);
}

/** A beat starts at the sinus node. Delays along each edge are in seconds.
 * Branches converge in the septal and apical myocardium. The same arrival
 * times control chamber tension, texture activation, ECG and heartbeat events.
 * Effective regional transit times, without bidomain electrophysiology. */
export class Conduction {
  private readonly time=empty();
  private elapsed=0;
  private period=60/70;
  private atrialWidth=.165;
  private duration=.395;
  private recovery=.275;
  private rPeak=0;
  private lvTime=0;
  private rvTime=0;
  fired=false;
  ra=0;la=0;rv=0;lv=0;
  constructor(){this.start(70)}
  private start(bpm:number) {
    const t=this.time;
    this.period=60/bpm;
    const k=Math.sqrt(70/bpm);
    t.sa=0;
    t.ra=t.sa+.014;
    t.la=t.ra+.027;
    t.av=t.ra+.028;
    t.his=t.av+clamp(.059*k-.00018*(bpm-70),.024,.093);
    t.leftBundle=t.his+.008;
    t.rightBundle=t.his+.011;
    t.purkinje=Math.min(t.leftBundle,t.rightBundle)+.012;
    t.septum=t.purkinje+.008;
    t.apex=t.septum+.017;
    t.rv=t.rightBundle+.041;
    t.lv=t.leftBundle+.051;
    t.base=Math.max(t.lv,t.rv)+.025;
    this.rPeak=.24*t.apex+.28*t.rv+.48*t.lv;
    this.atrialWidth=clamp(.164*k,.080,.216);
    this.lvTime=.15*t.septum+.25*t.apex+.45*t.lv+.15*t.base+.012;
    this.rvTime=.20*t.septum+.22*t.apex+.46*t.rv+.12*t.base+.012;
    this.duration=Math.min(.395*k,.94*(this.period-this.lvTime));
    this.recovery=Math.min(.267*k,(this.period-this.rPeak)*.72);
  }
  step(h:Heart,wrapped:boolean,dt:number){
    if(wrapped){this.start(h.bpm);this.elapsed=h.phase*this.period}
    else {if(this.elapsed===0)this.start(h.bpm);this.elapsed+=dt}
    const now=this.elapsed,t=this.time;
    this.fired=now>=this.rPeak&&now-dt<this.rPeak;
    this.ra=atrial(now-t.ra-.006,this.atrialWidth);
    this.la=atrial(now-t.la-.006,this.atrialWidth);
    this.lv=tension(now-this.lvTime,this.duration);
    this.rv=tension(now-this.rvTime,this.duration);
  }
  sample(h:Heart){
    const t=this.time,now=this.elapsed;
    const e=h.activation??=empty();
    e.sa=front(now,.027);
    e.ra=front(now-t.ra,.034);
    e.la=front(now-t.la,.045);
    e.av=front(now-.5*(t.av+t.his),.5*(t.his-t.av)+.016);
    e.his=front(now-t.his,.013);
    e.rightBundle=front(now-t.rightBundle,.012);
    e.leftBundle=front(now-t.leftBundle,.012);
    e.purkinje=front(now-t.purkinje,.013);
    e.septum=front(now-t.septum,.017);
    e.apex=front(now-t.apex,.021);
    e.rv=front(now-t.rv,.022);
    e.lv=front(now-t.lv,.023);
    e.base=front(now-t.base,.022);
    const a=h.tension??={ra:0,la:0,lv:0,rv:0,septum:0,apex:0,base:0};
    a.ra=this.ra;a.la=this.la;a.lv=this.lv;a.rv=this.rv;
    a.septum=tension(now-t.septum-.012,this.duration);
    a.apex=tension(now-t.apex-.012,this.duration);
    a.base=tension(now-t.base-.012,this.duration);
    // Lead II projection. Septal and late basal currents have opposing polarity.
    // Repolarization in reverse order gives an upright T wave.
    const p=.095*e.ra+.108*e.la;
    const qrs=-.165*e.septum+.27*e.apex+.36*e.rv+.73*e.lv-.28*e.base;
    const d=now-this.recovery,w=this.recovery*.49;
    const repolarization=.16*front(d-t.apex,w)+.10*front(d-t.rv,w)+.08*front(d-t.base,w);
    h.ecgMv=p+qrs+repolarization;
  }
}
