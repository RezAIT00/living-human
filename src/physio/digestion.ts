import type { Announcement } from './engine';
import type { Input } from './inputs';
import { foods,nutrients,type Food } from './foods';
import { clamp,relax } from './state';
import type {Bolus,ModelState,Stage,Wave} from './fields';

const phases:Stage[]=['mouth','pharynx','oesophagus','stomach','duodenum','jejunum','ileum','colon','rectum'];
// The food in a serving occupies many pools, but uses a single downstream tracer once mixed.
// Canonical nutrient order: available carbohydrate, protein, lipid, water, fibre, in grams.
const sum=(a:number[])=>a[0]+a[1]+a[2]+a[3]+a[4];
const blank=()=>[0,0,0,0,0];
interface Portion {
  marker:Bolus; food:Food; fluid:boolean; wait:number; issued:number; count:number;
  age:number; index:number; initial:number; tracer:number; bite:number[];
  // Gastric reservoir and antrum, duodenum, jejunum, ileum, colon.
  pools:number[][];
}
interface Transit { serving:Portion;marker:Bolus;age:number }
const uptake=[
  [1/16,1/80,1/110,1/10,0],
  [1/15,1/32,1/45,1/17,0],
  [1/24,1/36,1/35,1/30,0],
  [0,0,0,1/260,0],
];
const transit=[6,83,126,1200];
// Nominal slow-wave cycles per minute. Coherent propagation is a visual approximation:
// a short packet of contraction moves toward the distal end along each atlas line.
const cpm=[0,0,0,3,12,10,8.5,1.4,.7];

export class Digestion {
  private id=1;
  private portions:Portion[]=[];
  private travelling:Transit[]=[];
  private absorbed=blank();
  readonly excreted=blank();
  private rest=0;
  glucose=0; water=0; protein=0; fat=0;
  activeSwallow=false;

  command(c:Input,events:Announcement[]) {
    if(c.type==='motion'&&c.mode==='eat') c={type:'eat',food:'apple',amount:20};
    if(c.type==='bite') {
      const p=this.portions.find(p=>p.issued<p.count);
      if(p && p.food.id===c.food.toLowerCase()) p.wait=0;
      return;
    }
    if(c.type!=='eat' && c.type!=='drink') return;
    const id=(c.type==='eat'?c.food:c.fluid).toLowerCase().trim().replace(/[ -]/g,'_');
    const food=foods.find(f=>f.id===id || f.label.toLowerCase().replace(/ /g,'_')===id);
    if(!food) {events.push(['toast',{text:'Food unavailable. Choose a portion in Nutrition.'}]);return;}
    const amount=clamp((c.type==='eat'?c.amount:c.ml)??food.portion,0,2000);
    if(!amount) return;
    const initial=nutrients(food,amount);
    const fluid=!!food.fluid||id==='glucose';
    const count=Math.max(1,Math.ceil((id==='glucose'?sum(initial):amount)/(fluid?20:16)));
    const bite=initial.map(m=>m/count);
    const marker:Bolus={id:this.id,serving:this.id++,food:food.id,stage:'mouth',s:0,volumeMl:sum(bite),digested:0,portion:1,count};
    this.portions.push({marker,food,fluid,wait:1.65,issued:0,count,bite,
      age:0,index:0,tracer:0,initial:0,pools:[blank(),blank(),blank(),blank(),blank(),blank()]});
    this.activeSwallow=true;
  }

  // There is only one mouth, but separate swallows may be in flight in the oesophagus.
  // Bite events from motion start transfer. Timers backstop absent or accelerated motion.
  swallow(s:ModelState,dt:number,events:Announcement[]) {
    const gut=s.gut;
    const p=this.portions.find(p=>p.issued<p.count);
    if(p&&!this.travelling.some(b=>b.marker.stage!=='oesophagus')&&(p.wait-=dt)<=0){
      const marker:Bolus=++p.issued===1?p.marker:{
        id:this.id++,serving:p.marker.id,food:p.food.id,stage:'mouth',s:0,digested:0,volumeMl:sum(p.bite),
        portion:p.issued,count:p.count,
      };
      this.travelling.push({serving:p,marker,age:0});
      gut.boluses.push(marker);
      p.wait=p.fluid?.48:1.3;
    }
    for(let i=this.travelling.length-1;i>=0;i--){
      const item=this.travelling[i],{marker,serving}=item;
      const duration=marker.stage==='mouth'?(serving.fluid?.72:5.8):marker.stage==='pharynx'?.8:serving.fluid?3.2:7.6;
      item.age+=dt;
      marker.s=clamp(item.age/duration);
      if(item.age+1e-10<duration)continue;
      item.age=0;marker.s=0;
      if(marker.stage==='mouth'){
        marker.stage='pharynx';events.push(['swallow',{bolus:marker.id}]);
      }else if(marker.stage==='pharynx'){
        marker.stage='oesophagus';
      }else{
        marker.stage='stomach';serving.index=3;
        serving.initial+=sum(serving.bite);
        for(let j=0;j<5;j++)serving.pools[0][j]+=serving.bite[j];
        if(marker!==serving.marker)gut.boluses.splice(gut.boluses.indexOf(marker),1);
        this.travelling.splice(i,1);
      }
    }
    this.activeSwallow=!!(p||this.travelling.length);
  }

  // Sample only at worker publication time, so fast-forward can skip intermediate frames.
  sample(s:ModelState){
    const gut=s.gut;
    const fill=gut.fillMl??={};
    const waves:Wave[]=gut.waves??=[];
    waves.length=0;
    fill.mouth=fill.pharynx=fill.oesophagus=0;
    fill.stomach=gut.stomachMl;
    for(const {marker:b} of this.travelling){
      fill[b.stage]=(fill[b.stage]??0)+b.volumeMl;
      if(b.stage==='mouth')continue;
      waves.push({stage:b.stage,bolus:b.id,s:clamp(b.s-(b.stage==='pharynx'?.14:.059)),
        strength:clamp(b.s*12)*clamp((1-b.s)*10),widthM:b.stage==='pharynx'?.009:.017});
    }
    for(let i=3;i<phases.length;i++){
      const stage=phases[i],volume=(fill[stage]??0)-(i===3?35:0);
      if(volume<.02)continue;
      const phase=(s.t*cpm[i]/60)%1;
      const packets=i===5||i===6?4:i===7?2:1;
      const marker=gut.boluses.find(b=>b.stage===stage)??gut.boluses[0];
      for(let k=0;k<packets;k++){
        const pos=(phase+k)/packets;
        const drive=clamp(volume/(i===3?100:8),.12,1)*clamp(pos*12)*clamp((1-pos)*10);
        waves.push({stage,bolus:marker?.id??0,s:pos,widthM:i===3?.023:.015,strength:drive});
      }
    }
  }

  private move(p:Portion) {
    p.age=0;p.marker.s=0;p.marker.stage=phases[++p.index];
  }
  step(s:ModelState,dt:number) {
    const e=s.hormones, gut=s.gut, min=dt/60;
    const motility=clamp(.91+.2*s.neuro.parasympathetic-.16*s.neuro.sympathetic,.45,1.1);
    this.absorbed.fill(0);
    const fill=gut.fillMl??={};
    fill.duodenum=fill.jejunum=fill.ileum=fill.colon=fill.rectum=0;
    let volume=0, gastricProtein=0, distalFat=0, acidLoad=0, gastricWater=0, intestinalWater=0;
    for(let i=this.portions.length-1;i>=0;i--) {
      const p=this.portions[i];
      if(p.index<3) continue;
      p.age+=dt;
      const [reservoir,antrum,duodenum,jejunum]=p.pools;
      const water=p.food.id==='water';
      const rate=motility/(1+.09*Math.max(0,e.cck_pmolL-1)+.06*Math.max(0,e.secretin_pgmL-3));
      const grind=min*motility/(water?2:p.fluid?12:27);
      const empty=min*rate/(water?9:p.fluid?31:49);
      const fullness=sum(reservoir)+sum(antrum);
      // Follow ingested material independently of added gastric fluid.
      p.tracer+=sum(reservoir)*grind-p.tracer*empty;
      // Secretions redistribute body water. Count it again only after intestinal reabsorption.
      const juice=min*Math.min(1.7,fullness*.006)*e.gastrin_pgmL/35;
      antrum[3]+=juice; gastricWater+=juice;
      const bile=min*Math.min(1.1,sum(duodenum)*.023)*e.secretin_pgmL/3;
      duodenum[3]+=bile; intestinalWater+=bile;
      for(let j=0;j<5;j++) {
        const crush=reservoir[j]*grind;
        const efflux=antrum[j]*empty;
        reservoir[j]-=crush;antrum[j]+=crush-efflux;duodenum[j]+=efflux;
        if(j===3) acidLoad+=efflux/min;
        for(let k=0;k<4;k++) {
          const segment=p.pools[k+2];
          const absorbed=segment[j]*uptake[k][j]*min;
          this.absorbed[j]+=absorbed;
          segment[j]-=absorbed;
          if(k<3) {
            const pass=segment[j]*min/transit[k]*motility;
            segment[j]-=pass;p.pools[k+3][j]+=pass;
          }
        }
      }
      volume+=sum(reservoir)+sum(antrum);
      fill.duodenum+=sum(duodenum);
      fill.jejunum+=sum(jejunum);
      fill.ileum+=sum(p.pools[4]);
      if(p.index===8)fill.rectum+=sum(p.pools[5]);
      else fill.colon+=sum(p.pools[5]);
      gastricProtein+=reservoir[1]+antrum[1];
      distalFat+=duodenum[2]+jejunum[2]+.25*(duodenum[1]+jejunum[1]);
      let remaining=0;
      for(const pool of p.pools) remaining+=sum(pool);
      p.marker.volumeMl=remaining;
      p.marker.digested=clamp(1-remaining/p.initial);
      if(p.index===3) p.marker.s=clamp(2*(1-(sum(reservoir)+p.tracer)/p.initial));
      else {
        const minutes=p.index===8?34:transit[p.index-4];
        const wave=.04*Math.sin(2*Math.PI*p.age/(p.index===7?42:7));
        p.marker.s=clamp((p.age+wave)*motility/(60*minutes));
      }
      if(p.marker.s>=1) {
        if(p.index===8) {
          for(const pool of p.pools) for(let j=0;j<5;j++) this.excreted[j]+=pool[j];
          gut.boluses=gut.boluses.filter(b=>b.id!==p.marker.id);
          this.portions.splice(i,1);
        } else this.move(p);
      }
    }
    this.glucose=this.absorbed[0]/min;this.protein=this.absorbed[1]/min;
    this.fat=this.absorbed[2]/min;this.water=(this.absorbed[3]-gastricWater-intestinalWater)/min;
    gut.stomachMl=35+volume;
    gut.stomachPh=relax(gut.stomachPh,clamp(1.7+3.35*volume/(volume+180)-.012*(e.gastrin_pgmL-35),1.2,6),dt,110);
    e.gastrin_pgmL=relax(e.gastrin_pgmL,35+Math.min(68,volume*.055+gastricProtein*1.6),dt,200);
    e.cck_pmolL=relax(e.cck_pmolL,1+Math.min(9,distalFat*1.38),dt,300);
    e.secretin_pgmL=relax(e.secretin_pgmL,3+Math.min(6,acidLoad*.4),dt,220);
    gut.satiety=clamp(volume/660+.12*(e.cck_pmolL-1)+.19*this.glucose);
    this.rest=gut.satiety>.32?0:this.rest+dt;
    e.ghrelin_pgmL=relax(e.ghrelin_pgmL,clamp(730+this.rest*.015-630*gut.satiety,120,1100),dt,840);
    gut.hunger=clamp(e.ghrelin_pgmL/1100-.046*e.leptin_ngmL-.42*gut.satiety);
  }
}
