import type { Ctx, PhysioState } from '../core/contracts';
import type { ModelState,Territory } from '../physio/fields';
import {button,icon,tiny} from './elements';

const plots=[
  ['Heart rate','heart.ecgMv','bpm','hr'],
  ['Blood pressure','heart.pAorta','mmHg','bp'],
  ['Breathing','lungs.volumeMl','/min','rr']
] as const;
const beds={heart:'Heart muscle',brain:'Brain',kidney:'Kidneys',gut:'Gut',muscle:'Muscles',skin:'Skin'};
export const flowTable=()=>`<div class="flows">
  <span>Region</span><span>Blood</span><span>O₂ supply</span>
  ${Object.entries(beds).map(([id,label])=>`<span>${label}</span><span data-bed="${id}">—</span><span data-oxygen="${id}">—</span>`).join('')}
</div><p>Both columns show mL per minute.</p>`;
export const display=(id:string)=>`<b data-value="${id}">—</b>`;
export const readout=(label:string,id:string,unit:string)=>`<div class="measurement"><span>${label}</span><strong>${display(id)} <small>${unit}</small></strong></div>`;
export const chart=(field:string,seconds:number,cls='')=>`<canvas class="trace ${cls}" data-channel="${field}" data-window="${seconds}" aria-label="${field} over ${seconds} seconds"></canvas>`;
export function bedside() {
  return `<header>${icon('signals')}<span class="compact-rate" title="Heart rate in beats per minute">${display('hr')}</span><h2>Monitor</h2><span id="pulse-dot"></span><span id="runstate">Live</span>${tiny('minimize','minus','Collapse monitor')}</header>
    <div class="bed">
      ${plots.map(([label,field,unit,id],i)=>`<div class="vital">
      <div class="channel"><span>${label}</span>${chart(field,i===2?12:3.5)}</div>
      <div class="reading">${display(id)}<small>${unit}</small></div></div>`).join('')}
      <footer>${readout('Blood O₂','spo','%')}${readout('Temp.','temp','°C')}${readout('Blood sugar','sugar','mg/dL')}</footer>
    </div>`;
}
export function bench() {
  return `<div id="lab" class="plate"><header>${icon('signals')}<h2>Cardiorespiratory cycle</h2><small>200 Hz</small></header>
    <div class="lab-body">${plots.map(([label,field,unit,id],i)=>`<div class="lab-strip">
      <div>${i===0?'ECG · lead II':label}<small>${display(id)} ${unit}</small></div>${chart(field,i===2?15:6,'large')}</div>`).join('')}
      <div class="bench-legend">${readout('Stroke volume','sv','mL')}${readout('Cardiac output','co','L/min')}${readout('O₂ uptake','vo2','mL/min')}${readout('Arterial pH','ph','')}</div>
      <div class="row">${button('panel:signals','Study physiology','signals')}${button('panel:food','Give food','food')}</div>
    </div></div>`;
}
function metrics(s:PhysioState) {
  const h=s.heart,l=s.lungs,b=s.blood,k=s.kidneys,n=s.neuro,g=s.gut,m=s.metabolic;
  const round=Math.round;
  return {hr:round(h.bpm),bp:round(h.systolic)+'/'+round(h.diastolic),rr:round(l.ratePerMin),
    spo:round(b.spo2*100),temp:b.tempC.toFixed(1),sugar:round(b.glucoseMgDl),
    lv:round(h.pLV),aortic:round(h.pAorta),airflow:l.airflowLps.toFixed(2),
    sv:round(h.strokeVolumeMl),co:h.outputLpm.toFixed(1),map:round(h.map),gfr:round(k.gfrMlMin),
    urine:k.urineMlMin.toFixed(2),bladder:round(k.bladderMl),ph:b.ph.toFixed(2),vo2:round(l.vo2),
    co2:round(b.paco2),o2:round(b.pao2),tidal:round(l.tidalMl),bleed:b.bleedingMlMin.toFixed(1),
    volume:round(b.volumeMl),lactate:b.lactate.toFixed(1),stomach:round(g.stomachMl),
    acid:g.stomachPh.toFixed(1),hunger:round(g.hunger*100),thirst:round(g.thirst*100),
    pain:round(n.pain*100),sym:round(n.sympathetic*100),aware:round(s.consciousness*100),
    rate:m.kcalPerMin.toFixed(2),sweat:m.sweatMlMin.toFixed(1),met:(l.vo2/245).toFixed(1),
    ventilation:(l.tidalMl*l.ratePerMin/1000).toFixed(1),
    ...s.hormones};
}
function line(canvas:HTMLCanvasElement,values:Float32Array,count:number,lo:number,hi:number) {
  const ctx=canvas.getContext('2d');if(!ctx)return;
  const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
  const ratio=Math.min(2,window.devicePixelRatio||1);
  if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){
    canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
  }
  ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,w,h);
  if(h>54){
    ctx.beginPath();
    for(let x=w-.5;x>0;x-=w/12){ctx.moveTo(x,0);ctx.lineTo(x,h)}
    for(let y=.5;y<h;y+=h/4){ctx.moveTo(0,y);ctx.lineTo(w,y)}
    ctx.lineWidth=.8;ctx.strokeStyle='#30383b';ctx.stroke();
  }
  if(!values.length)return;
  ctx.beginPath();ctx.lineWidth=h>54?1.65:1.35;ctx.lineJoin='round';ctx.lineCap='round';
  ctx.strokeStyle=canvas.dataset.channel==='heart.ecgMv'?'#99e1c8':'#b6cec6';
  const step=(w-3)/Math.max(1,count-1);
  const height=(v:number)=>h-3-Math.max(0,Math.min(1,(v-lo)/(hi-lo)))*(h-6);
  for(let i=0;i<values.length;i++)ctx.lineTo(1+(count-values.length+i)*step,height(values[i]));
  ctx.stroke();
  ctx.beginPath();ctx.arc(w-2,height(values[values.length-1]),1.65,0,Math.PI*2);ctx.fillStyle='#b1e7d6';ctx.fill();
}
function write(el:Element|null, v:string) {if(el && el.textContent!==v) el.textContent=v}
export const timeText=(time:number)=>[Math.floor(time/3600),Math.floor(time/60)%60,Math.floor(time)%60].map(v=>String(v).padStart(2,'0')).join(':');
export function monitor(ctx:Ctx,root:HTMLElement) {
  const panel=root.querySelector<HTMLElement>('#vitals')!;
  panel.innerHTML=bedside();
  const elapsed=root.querySelector('time'),dot=root.querySelector<HTMLElement>('#pulse-dot')!;
  const status=root.querySelector('#runstate');
  let last=0;
  function tick(paused:boolean,redraw=false) {
    const physio=ctx.services.physio;
    panel.hidden=!physio;
    const now=performance.now();if(!physio||(!redraw&&now-last<44)||root.classList.contains('idle')||root.classList.contains('photo'))return;
    last=now;
    const s=physio.state;
    write(status,!s.alive?'Stopped':paused||!s.timeScale?'Paused':s.timeScale===1?'Live':s.timeScale+'×');
    dot.style.opacity=s.alive&&!paused&&s.heart.phase>=.18&&s.heart.phase<.37?'1':'.34';
    write(elapsed,timeText(s.t));
    const values=metrics(s);
    const organs:Record<string,Territory>=(s as ModelState).organs;
    root.querySelectorAll<HTMLElement>('[data-bed],[data-oxygen]').forEach(el=>{
      const bed=organs[el.dataset.bed??el.dataset.oxygen!];
      if(!bed||bed.flowMlMin===undefined)return;
      if(el.classList.contains('territory')){
        el.hidden=false;
        write(el,'Regional flow · '+(s.alive?Math.round(bed.flowMlMin):0)+' mL/min blood · '+
          (s.alive?Math.round(bed.deliveryMlMin??0):0)+' mL/min oxygen');
      }else{
        write(el,String(s.alive?Math.round((el.dataset.oxygen?bed.deliveryMlMin:bed.flowMlMin)??0):0));
      }
    });
    root.querySelectorAll<HTMLElement>('[data-value]').forEach(el=>{
      const k=el.dataset.value as keyof typeof values;
      const value=values[k];
      if(value!==undefined) write(el,typeof value==='number' && value%1?value.toFixed(1):String(value));
    });
    const cache=new Map<string,Float32Array>();
    root.querySelectorAll<HTMLCanvasElement>('canvas[data-channel]').forEach(canvas=>{
      if(!canvas.offsetWidth)return;
      const channel=canvas.dataset.channel!,seconds=Number(canvas.dataset.window);
      const id=channel+'/'+seconds;
      const data=cache.get(id)??physio.history(channel,seconds);cache.set(id,data);
      if(channel==='heart.ecgMv')line(canvas,data,200*seconds,-.36,1.26);
      else if(channel==='heart.pAorta')line(canvas,data,200*seconds,Math.max(0,s.heart.diastolic-15),Math.max(60,s.heart.systolic+12));
      else if(channel==='lungs.volumeMl')line(canvas,data,200*seconds,2340,2450+s.lungs.tidalMl);
      else {
        const v=channel==='blood.glucoseMgDl'?s.blood.glucoseMgDl:Number(values[channel.split('.').at(-1) as keyof typeof values]);
        const series=data.length?data:Float32Array.of(v);
        const min=Math.min(...series),max=Math.max(...series),pad=Math.max((max-min)*.15,v*.05,.5);
        line(canvas,series,Math.max(series.length,2),min-pad,max+pad);
        write(canvas.parentElement?.querySelector('small')??null,
          `${(min-pad).toFixed(1)} – ${(max+pad).toFixed(1)}  ·  ${timeText(series.length*5)}`);
      }
    });
  }
  return tick;
}
