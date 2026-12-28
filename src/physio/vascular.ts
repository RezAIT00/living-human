import type {StructureRecord} from '../core/contracts';
import type {ModelState,Territory} from './fields';
import type {Inputs} from './inputs';
import {clamp,relax} from './state';

type Group='heart'|'brain'|'kidney'|'gut'|'liver'|'muscle'|'skin'|'other';
type Branch={key:string;group:Group;baseline:number;restO2:number;feeds:string[];conductance:number;open:number};
const groups:Group[]=['heart','brain','kidney','gut','liver','muscle','skin','other'];
const artery=(v:string)=>v+'_artery';
const normal=():Territory=>({perfusion:1,o2:1,function:1,flowMlMin:0,deliveryMlMin:0,uptakeMlMin:0,saturation:.74});
export function territory(r:StructureRecord) {
  const k=r.key,side=r.side==='L'?'left_':r.side==='R'?'right_':'';
  const foot=r.region.startsWith('foot_')||(r.centroid?.[1]??1)<.43;
  if(r.tissue==='artery'&&side){
    // A proximal vessel's centroid can lie in a different region from the bed it supplies.
    if(/(common_iliac|external_iliac|femoral)_artery$/.test(k))return side+'thigh';
    if(/(subclavian|axillary|brachial)_artery$/.test(k))return side+'arm';
  }
  if(/pulmonary_(artery|vein|trunk)/.test(k))return 'lung';
  if(r.tissue==='artery'&&/coronary|interventricular|circumflex_artery_of_heart/.test(k))
    return /^right/.test(k)?'rca':/circumflex/.test(k)?'lcx':'lad';
  if(r.tissue==='artery'&&/mesenteric_artery|coeliac_trunk/.test(k))
    return k.includes('superior')?'midgut':k.includes('inferior')?'hindgut':'foregut';
  if(/brain|meninges|csf/.test(r.tissue)||/carotid_artery|cerebral_artery|vertebral_artery/.test(k))return side+'brain';
  if(/myocardium|valve/.test(r.tissue)||k.endsWith('blood_pool'))
    return /right_(ventricle|atrium)/.test(k)?'rca':/septum|left_ventricle/.test(k)?'lad':/left_atrium/.test(k)?'lcx':'heart';
  if(r.tissue.startsWith('kidney')||/renal_(interlobar|artery)/.test(k)&&!k.includes('suprarenal'))return side+'kidney';
  if(r.system==='respiratory')return 'lung';
  if(r.system==='integumentary'){
    if(side&&/arm_|hand_/.test(r.region))return side+'cutaneous_'+(r.region.startsWith('hand_')?'hand':'arm');
    if(side&&/leg_|foot_/.test(r.region))return side+'cutaneous_'+(foot?'calf':'thigh');
    return 'skin';
  }
  if(r.tissue==='liver')return 'liver';
  if(r.tissue==='small_bowel')return 'midgut';
  if(r.tissue==='large_bowel')return /descending|sigmoid|rectum/.test(k)?'hindgut':'midgut';
  if(r.system==='digestive')return /stomach|pancreas|oesophagus|gallbladder/.test(r.tissue)?'foregut':'gut';
  if(side&&/arm_|hand_/.test(r.region))return side+(/hand_/.test(r.region)||/radial|ulnar|digitorum|carpi|pollicis/.test(k)?'hand':'arm');
  if(side&&/leg_|foot_/.test(r.region))return side+(foot||/tibial|fibular|popliteal|gastrocnemius|soleus/.test(k)?'calf':'thigh');
  if(r.tissue==='muscle')return 'trunk_muscle';
  return;
}

// Parallel beds downstream of the arterial reservoir. Rest weights in mL/min.
// The hepatic arterial input is counted here. Portal blood is counted once,
// at its first (intestinal) capillary bed. Pulmonary flow is in series.
export class Vascular {
  private readonly branches:Branch[]=[];
  private readonly base:Record<string,number>={};
  private readonly totals:Record<string,number>={};
  private readonly needs:Record<string,number>={};
  private readonly wanted:Record<string,number>={};
  private readonly fraction:Record<string,number>={};
  private readonly share:Record<string,number>={};
  private readonly resting:Record<string,number>={};
  private fed=0;
  private volume=0;
  coronary=1;
  cerebral=1;
  renal=1;
  resistance=1;
  constructor(){
    const add=(key:string,g:Group,baseline:number,o2:number,...feeds:string[])=>{
      this.branches.push({key,group:g,baseline,restO2:o2,feeds,conductance:baseline,open:1});
      this.base[g]=(this.base[g]??0)+baseline;
      this.resting[g]=(this.resting[g]??0)+o2;
    };
    add('lad','heart',111,13,'left_coronary_artery','anterior_interventricular_artery');
    add('lcx','heart',64,8,'left_coronary_artery','circumflex_artery_of_heart');
    add('rca','heart',70,8,'right_coronary_artery');
    for(const side of ['left_','right_']){
      const branch=(name:string)=>artery(side+name);
      add(side+'brain','brain',365,24,branch('common_carotid'),branch('internal_carotid'));
      add(side+'kidney','kidney',520,10,branch('renal'),'abdominal_aorta');
      const arm=[branch('subclavian'),branch('axillary'),branch('brachial')];
      const leg=['abdominal_aorta',branch('common_iliac'),branch('external_iliac'),branch('femoral')];
      add(side+'arm','muscle',76,4,...arm);
      add(side+'hand','muscle',26,1.5,...arm);
      add(side+'thigh','muscle',200,13,...leg);
      add(side+'calf','muscle',112,7,...leg,branch('popliteal'));
      // Cutaneous and muscle beds share a proximal arterial supply but respond
      // independently to exercise and heat. These shares approximate surface area.
      const skin=(key:string,share:number,feeds:string[])=>add(side+'cutaneous_'+key,'skin',460*share,6*share,...feeds);
      skin('arm',.075,arm);skin('hand',.035,arm);
      skin('thigh',.105,leg);skin('calf',.08,[...leg,branch('popliteal')]);
    }
    add('trunk_muscle','muscle',252,17);
    add('foregut','gut',360,12,'coeliac_trunk','abdominal_aorta');
    add('midgut','gut',535,16,'superior_mesenteric_artery','abdominal_aorta');
    add('hindgut','gut',145,4,'inferior_mesenteric_artery','abdominal_aorta');
    add('hepatic','liver',280,30,'coeliac_trunk','common_hepatic_artery','proper_hepatic_artery','abdominal_aorta');
    add('cutaneous','skin',460*.41,6*.41);
    add('remaining','other',350,17);
  }
  private obstruction(b:Branch,blocked:Set<string>){
    if(!blocked.size)return 1;
    if(blocked.has('ascending_aorta')&&b.group!=='heart')return .015;
    if(blocked.has('thoracic_aorta')&&b.feeds.includes('abdominal_aorta'))return .02;
    for(const feed of b.feeds)if(blocked.has(feed))return b.group==='brain'?.24:.025;
    const side=b.key.startsWith('left')?'left_':'right_';
    // Reduced collateral supply through the paired vessels.
    const paired=(x:string,y:string)=>Number(blocked.has(side+x))+Number(blocked.has(side+y));
    if(b.key.endsWith('hand'))return [1,.34,.04][paired('radial_artery','ulnar_artery')];
    if(b.key.endsWith('calf'))return [1,.37,.06][paired('anterior_tibial_artery','posterior_tibial_artery')];
    if(b.key.endsWith('thigh')&&blocked.has(side+'deep_femoral_artery'))return .21;
    if(b.key.endsWith('kidney'))return [1,.46,.07][paired('anterior_branch_of_renal_artery','posterior_branch_of_renal_artery')];
    if(b.key.endsWith('brain')&&paired('middle_cerebral_artery_m1_segment','anterior_cerebral_artery'))return .52;
    return 1;
  }

  step(s:ModelState,u:Inputs,load:number,pressor:number,thermal:number,demand:number,dt:number) {
    const {blood:b,heart:h,gut:g}=s,organs:Record<string,Territory>=s.organs;
    const output=Math.max(0,h.outputLpm*1000);
    const ca=(1.34*b.hb*b.spo2+.003*b.pao2)/100; // mL oxygen per mL blood
    const activity=load/(load+4);
    const workload=clamp(h.bpm*h.systolic/8400,.65,3.8);
    const cerebralDilation=clamp(1+.021*(b.paco2-40),.62,1.65);
    const warm=clamp(thermal+(s.metabolic.skinTempC-33)*.15,-1,1);
    this.fed=relax(this.fed,clamp((g.stomachMl-35)/240+.015*(s.hormones.gastrin_pgmL-35)),dt,142);
    const f=this.fraction;
    f.brain=cerebralDilation*clamp((h.map-25)/40);
    f.heart=(.36+.64*workload)*clamp((h.diastolic-10)/47);
    f.kidney=(1-.45*activity)*(1-.57*pressor)*clamp((h.map-33)/48);
    f.gut=(1+.7*this.fed)*(1-.6*activity)*(1-.64*pressor);
    f.liver=(1+.23*this.fed)*(1-.48*activity)*(1-.45*pressor);
    f.muscle=(1+1.28*load)*(1-.60*pressor);
    f.skin=clamp(1+warm*(warm<0?.88:1.65)+.37*activity,.10,3.5)*(1-.87*pressor);
    f.other=(1-.39*activity)*(1-.45*pressor);
    const share=this.share,base=this.base;
    for(const k of groups){share[k]=0;this.totals[k]=0;this.needs[k]=0}
    // Recruitment follows demand, skin temperature and sympathetic constriction.
    let all=0,free=0;
    for(const branch of this.branches){
      const k=branch.group;
      const target=branch.baseline*f[k];
      branch.conductance=relax(branch.conductance,target,dt,k==='brain'||k==='heart'?1.1:4.2);
      branch.open=this.obstruction(branch,u.blocked);
      free+=branch.conductance;
      all+=branch.conductance*branch.open;
      share[k]+=branch.conductance;
    }
    this.resistance=clamp(free/Math.max(1,all),1,2);
    // Cerebral and coronary arterioles buffer upstream pressure changes.
    // Their reserve is finite when circulating volume or diastolic pressure is low.
    let priority=0;
    for(const b of this.branches)if(b.group==='brain'||b.group==='heart')priority+=b.conductance*b.open;
    const preserved=Math.min(.45*output,priority);
    const central=preserved/Math.max(1,priority);
    this.volume=(output-preserved)/Math.max(1,all-priority);
    const need=this.wanted;
    const extra=Math.max(0,demand-250);
    need.heart=29*clamp(.4+.60*workload,.72,2.7);
    need.brain=48;need.kidney=20*(1-.25*pressor);
    need.gut=32+this.fed*8;need.liver=30+this.fed*5;
    need.skin=6;need.other=17+extra*.016;
    const nonmuscle=need.heart+need.brain+need.kidney+need.gut+need.liver+need.skin+need.other;
    need.muscle=Math.max(35,demand-nonmuscle);
    const scale=demand/(nonmuscle+need.muscle);
    let used=0;
    for(const k of groups) {
      const o=organs[k]??=normal();
      o.flowMlMin=o.deliveryMlMin=o.uptakeMlMin=0;
    }
    for(const branch of this.branches){
      const k=branch.group;
      const entry=organs[branch.key]??=normal();
      const flow=branch.conductance*branch.open*(k==='brain'||k==='heart'?central:this.volume);
      const delivered=flow*ca;
      const requested=need[k]*scale*branch.restO2/this.resting[k];
      const uptake=Math.min(requested,delivered*(k==='muscle'?.93:k==='heart'?.88:.81));
      const reserve=clamp(delivered/Math.max(.01,requested)*.81);
      const perf=clamp(flow/branch.baseline);
      entry.flowMlMin=flow;entry.deliveryMlMin=delivered;entry.uptakeMlMin=uptake;
      entry.perfusion=perf;
      entry.o2=b.spo2*reserve*clamp(perf*1.35);
      entry.saturation=clamp(b.spo2*(1-uptake/Math.max(.001,delivered)));
      entry.function=clamp(entry.o2/.95);
      used+=uptake;
      const total=organs[k];
      total.flowMlMin!+=flow;total.deliveryMlMin!+=delivered;total.uptakeMlMin!+=uptake;
      this.totals[k]+=branch.conductance*branch.open;
      this.needs[k]+=requested;
    }
    for(const k of groups){
      const o=organs[k];
      o.perfusion=clamp(o.flowMlMin!/base[k]);
      o.saturation=clamp(b.spo2*(1-o.uptakeMlMin!/Math.max(.001,o.deliveryMlMin!)));
      o.o2=b.spo2*clamp(o.uptakeMlMin!/Math.max(.001,this.needs[k]))*clamp(o.perfusion*1.35);
      o.function=clamp(o.o2/.95);
    }
    this.renal=this.totals.kidney/Math.max(1,share.kidney);
    this.coronary=this.totals.heart/Math.max(1,share.heart);
    this.cerebral=this.totals.brain/Math.max(1,share.brain);
    const pulmonary=organs.lung??=normal();
    pulmonary.flowMlMin=output;pulmonary.deliveryMlMin=output*ca;pulmonary.uptakeMlMin=used;
    pulmonary.saturation=pulmonary.o2=b.spo2;pulmonary.perfusion=clamp(output/5100);
    pulmonary.function=clamp(pulmonary.o2/.95);
    return used;
  }
}
