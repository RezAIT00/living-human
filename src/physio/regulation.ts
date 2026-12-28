import { Vascular } from './vascular';
import type { ModelState } from './fields';
import type { Circulation } from './circulation';
import type { Digestion } from './digestion';
import type { Inputs } from './inputs';
import { clamp, relax } from './state';

const pos = (x:number)=>Math.max(0,x);
export const O2sat = (po2:number, ph:number, temp:number) => {
  // Hill curve with Bohr and temperature shifts.
  const p50 = 26.8 * Math.pow(10,.48*(7.4-ph)+.024*(temp-37));
  return 1/(1+(p50/Math.max(.01,po2))**2.7);
};

export class Regulation {
  readonly vessels=new Vascular();
  private met = 1;
  private autonomic = 0;
  private baro = 0;
  private insulinAction = 7;
  private bicarbonate = 24;
  private waterBalance = 0;
  private hypoxiaTime = 0;
  private gonadotropin = 1;
  private crh = 1;
  private trh = 1;
  private thermalLoss = 0;

  step(s:ModelState, c:Circulation, u:Inputs, meal:Digestion, dt:number) {
    const {blood:b,heart:h,lungs:l,metabolic:m,hormones:e,neuro:n,kidneys:k}=s;
    const D=u.disease, drug=u.effects;
    const min=dt/60;
    const debt=clamp(1-b.volumeMl/5000,0,.9);
    const hypox=clamp((.935-b.spo2)*4);
    n.circadianH=(8+s.t/3600)%24;
    const stimulus=clamp(u.stress+n.pain+u.alert+.45*hypox);
    this.autonomic=relax(this.autonomic,stimulus,dt,3);
    const work=clamp(u.demand(),.8,17);
    const shiver=clamp((36.75-m.coreTempC)*.65,0,2);
    const target = work + shiver + .12*(m.coreTempC-37) + .22*(e.t3_ngdL/120-1) + .2*this.autonomic + .09*meal.protein + .05*meal.glucose;
    this.met=relax(this.met,clamp(target,.65,18),dt,work>this.met?19:35);
    s.exerciseW=pos(work-1)*20;
    const load=pos(this.met-1);
    const exertion=load/(load+5);
    // Low-pressure volume receptors and arterial baroreceptors regulate venous capacitance,
    // resistance, chronotropy and inotropy on different time scales.
    const error=clamp((95+15*exertion-h.map)/68,-.24,.36);
    this.baro=relax(this.baro,clamp(2.25*debt+error,-.2,1.38),dt,2.7);
    const drive=this.baro+.55*this.autonomic;
    n.sympathetic=clamp(.25+.58*drive+.81*exertion+.37*drug.adrenaline-.1*Number(u.sleep));
    n.parasympathetic=clamp(.65-.45*drive-.64*exertion+.15*Number(u.sleep)-.68*drug.atropine);
    n.arousal=clamp(.4+.6*n.sympathetic-.52*Number(u.sleep))*s.consciousness;
    const beta=1-.72*drug.propranolol;
    const chronotropy = 78*drive/(1+.49*drive*drive) + 13.2*load/(1+.042*load) + 42*drug.adrenaline + 8*drug.salbutamol;
    const pulse = 70 + beta*chronotropy + 19*(.65-n.parasympathetic) - 20*drug.propranolol +
      10*(m.coreTempC-37)+10*drug.atropine + 1.6*Math.sin(2*Math.PI*l.phase) - 9*Number(u.sleep);
    h.bpm = relax(h.bpm,clamp(pulse,32,196),dt,1.45);
    c.contractility=clamp((1+beta*(.48*drive+1.3*exertion+.7*drug.adrenaline)-.24*drug.propranolol)
          * (.32+.68*this.vessels.coronary) * (1-.75*D.heart_failure)*(1-.35*hypox),.22,3);
    c.tone=relax(c.tone,clamp(debt*(3550-1750*debt)+115*error+80*this.autonomic,-60,1290),dt,4);
    c.musclePump=relax(c.musclePump,clamp(load*145/(1+.044*load),0,1300),dt,6);
    const angiotensin=clamp((e.angiotensin2_pgmL-20)/200,-.04,.12);
    const resistance = this.vessels.resistance*.93*(1+.55*drive+.43*D.hypertension+.42*drug.adrenaline+angiotensin-.08*this.thermalLoss)
      /(1+.215*load/(1+.028*load));
    c.systemicResistance=relax(c.systemicResistance,clamp(resistance,.24,2.6),dt,4);

    // Perfusion-limited oxygen uptake and tissue CO2 production. Fick delivery in mL/min.
    b.hb=15*(1-.6*D.anaemia)*clamp(1-this.waterBalance/42000,.8,1.2);
    const pressor=clamp((this.baro-.2)*1.5);
    const demand=250*this.met;
    l.vo2=this.vessels.step(s,u,load,pressor,this.thermalLoss,demand,dt);
    const shortfall=pos(demand-l.vo2)/demand;
    m.rq=relax(m.rq,clamp(.8+.17*exertion+.08*meal.glucose-.05*meal.fat,.7,1),dt,70);
    l.vco2=l.vo2*m.rq;
    m.kcalPerMin=(3.941*l.vo2+1.106*l.vco2)/1000;
    b.lactate=relax(b.lactate,clamp(1+14*shortfall+.6*pos(load-6)+6*pos(this.baro-.53),.6,17),dt,shortfall?52:155);
    const freq=12+1.95*load+23*pressor+5*hypox+3*this.autonomic;
    const airflow=clamp(1-.75*D.asthma*(1-drug.salbutamol),.18,1);
    const chem=clamp(1+.025*(b.paco2-40)+1.1*(7.4-b.ph)+.62*hypox,.65,2.5);
    const desired=clamp(freq*Math.sqrt(chem),8,58);
    if(!u.hold_breath) l.ratePerMin=relax(l.ratePerMin,desired,dt,3);
    else l.ratePerMin=0;
    const vA=863*l.vco2/40*chem*(1+.3*pressor);
    if(!u.hold_breath) l.tidalMl=relax(l.tidalMl,clamp(150+vA/desired,300,3000)*airflow,dt,4.5);
    const ventilation=pos(l.tidalMl-150)*l.ratePerMin;
    // CO2 reservoir (0.05 L/mmHg effective buffering capacity). At steady state PaCO2 = 863 VCO2/VA.
    b.paco2=clamp(b.paco2+min*(l.vco2-ventilation*b.paco2/863)/50,10,160);
    const pressure=760*(1-.0000225577*u.altitudeM)**5.25588;
    const alveolar=(pressure-47)*u.fio2-b.paco2/m.rq;
    b.pao2=u.hold_breath?pos(b.pao2-min*l.vo2*pressure/Math.max(2500,l.volumeMl+1000)):
      relax(b.pao2,pos(alveolar-5-15*D.asthma*(1-drug.salbutamol)),dt,6);
    this.bicarbonate=relax(this.bicarbonate,clamp(24+.31*(b.paco2-40),13,37),dt,36000*120/Math.max(2,k.gfrMlMin));
    const buffer=Math.max(4,this.bicarbonate+.075*(b.paco2-40)-.85*(b.lactate-1));
    b.ph=6.1+Math.log10(buffer/(.03*b.paco2));
    b.spo2=O2sat(b.pao2,b.ph,b.tempC);

    // Renal autoregulation, sympathetic redistribution, ADH water reabsorption and salt feedback.
    const renalPerf=this.vessels.renal*clamp((h.map-35)/48)*clamp(1-.39*pressor);
    k.gfrMlMin=relax(k.gfrMlMin,120*renalPerf*(1-.94*D.renal_failure),dt,12);
    b.na=140*42000/Math.max(32000,42000+this.waterBalance);
    const osm=clamp((b.na-140)*.45,-1.4,4);
    e.adh_pgmL=relax(e.adh_pgmL,2+osm+7*pressor+1.5*debt,dt,66);
    e.renin_ngmLh=relax(e.renin_ngmLh,(1+5*(1-renalPerf)+3*debt)*40/(20+e.angiotensin2_pgmL),dt,110);
    e.angiotensin2_pgmL=relax(e.angiotensin2_pgmL,20*e.renin_ngmLh,dt,55);
    e.aldosterone_ngdL=relax(e.aldosterone_ngdL,pos(8+.28*(e.angiotensin2_pgmL-20)+3*(b.k-4.2)),dt,860);
    b.k=relax(b.k,clamp(4.2+.58*D.renal_failure-.018*(e.aldosterone_ngdL-8)+1.2*(7.4-b.ph),3,6.5),dt,1200);
    const diuresis=1.1*(k.gfrMlMin/120)*Math.pow(2/Math.max(.4,e.adh_pgmL),.8)*
      (1+5*drug.furosemide)/(1+.026*(e.aldosterone_ngdL-8)) + pos(b.glucoseMgDl-180)*.01;
    k.urineMlMin=relax(k.urineMlMin,diuresis,dt,16);
    k.bladderMl+=k.urineMlMin*min;
    if(k.bladderMl>460) k.bladderMl=25;
    const flux=meal.water-k.urineMlMin-m.sweatMlMin-.25;
    this.waterBalance=clamp(this.waterBalance+min*flux,-8500,6000);
    b.volumeMl=clamp(b.volumeMl+.065*min*flux,400,6500);
    s.gut.thirst=clamp(.15+osm*.22+debt*1.8);

    // Heat balance in watts. Evaporation of 1 mL/min dissipates about 40 W.
    const setpoint=37+2.5*D.fever;
    const heat=m.coreTempC-setpoint;
    this.thermalLoss=clamp(heat*2.8+.7*exertion-.65*pressor,-1,1);
    m.skinTempC=relax(m.skinTempC,clamp(33+.26*(u.ambientC-23)+2*this.thermalLoss-3*pressor,18,m.coreTempC),dt,90);
    m.sweatMlMin=relax(m.sweatMlMin,clamp(.1+13*heat+load*.97+.12*(u.ambientC-23),0,28),dt,42);
    const dryLoss=8*(m.skinTempC-u.ambientC)*(1+.3*this.thermalLoss);
    const watts=69.73*m.kcalPerMin-s.exerciseW-dryLoss-40*m.sweatMlMin;
    m.coreTempC=clamp(m.coreTempC+watts*dt/245000,25,44);
    b.tempC=m.coreTempC;

    // Plasma glucose in mg/dL. A 14 L distribution pool gives 7.14 mg/dL per absorbed gram.
    const glucose=b.glucoseMgDl, excess=glucose-88;
    e.insulin_uUmL=relax(e.insulin_uUmL,(1-.86*D.diabetes)*Math.max(1,7+.78*excess+8*meal.glucose+2.5*meal.protein),dt,260);
    this.insulinAction=relax(this.insulinAction,e.insulin_uUmL,dt,560);
    e.glucagon_pgmL=relax(e.glucagon_pgmL,clamp(80-1.45*excess+4*load+27*this.autonomic+20*meal.protein,28,230),dt,240);
    const counter=.006*(e.glucagon_pgmL-80)+.55*drive+.012*(e.cortisol_ugdL-15);
    const utilization=.00088*(this.insulinAction-7)*glucose+.035*excess+.038*load;
    const influx=meal.glucose*.76;
    b.glucoseMgDl=clamp(glucose+min*(influx*1000/140+counter-utilization-.018*pos(glucose-180)),28,540);
    m.glycogenG=clamp(m.glycogenG+min*(.24*meal.glucose+.025*pos(utilization)-.065-.045*load),0,120);
    e.leptin_ngmL=relax(e.leptin_ngmL,4.3+.007*m.glycogenG+.009*(e.insulin_uUmL-7),dt,7200);

    // Reduced hypothalamic drives with negative pituitary and peripheral feedback.
    const day=(n.circadianH-8)*Math.PI/12, night=clamp(-Math.cos(day-1.57));
    this.crh=relax(this.crh,(1+.3*Math.cos(day)+1.6*drive)*25/(10+e.cortisol_ugdL),dt,240);
    e.acth_pgmL=relax(e.acth_pgmL,32*this.crh,dt,550);
    e.cortisol_ugdL=relax(e.cortisol_ugdL,15*e.acth_pgmL/32,dt,2400);
    this.trh=relax(this.trh,(1+.12*night)*16/(8+e.t4_ugdL),dt,1000);
    e.tsh_mUL=relax(e.tsh_mUL,2*this.trh*240/(120+e.t3_ngdL),dt,3300);
    e.t4_ugdL=relax(e.t4_ugdL,4*e.tsh_mUL*(1-.8*D.hypothyroidism),dt,220000);
    e.t3_ngdL=relax(e.t3_ngdL,15*e.t4_ugdL,dt,66000);
    this.gonadotropin=relax(this.gonadotropin,(1+.12*Math.cos(day))*1100/(550+e.testosterone_ngdL),dt,2700);
    e.testosterone_ngdL=relax(e.testosterone_ngdL,550*this.gonadotropin/(1+.1*drive),dt,5400);
    e.melatonin_pgmL=relax(e.melatonin_pgmL,5+65*night*night,dt,1600);
    e.gh_ngmL=relax(e.gh_ngmL,.4+exertion+Number(u.sleep)*6*pos(Math.sin(s.t*Math.PI/2700))**4,dt,650);
    e.pth_pgmL=relax(e.pth_pgmL,40*Math.exp(8*(1.22-b.ca)),dt,100);
    e.calcitonin_pgmL=relax(e.calcitonin_pgmL,4+pos(70*(b.ca-1.22)),dt,250);
    b.ca=relax(b.ca,1.22+.002*(e.pth_pgmL-40)-.003*(e.calcitonin_pgmL-4)-.45*(b.ph-7.4),dt,360);
    e.epo_mUmL=relax(e.epo_mUmL,10+80*clamp(1-b.hb*b.spo2/14.4),dt,5000);
    e.adrenaline_pgmL=relax(e.adrenaline_pgmL,Math.max(15,40+600*drive+160*exertion+1200*drug.adrenaline),dt,20);
    e.noradrenaline_pgmL=relax(e.noradrenaline_pgmL,Math.max(80,250+850*(n.sympathetic-.25)),dt,30);

    const flow=clamp(h.outputLpm/5);
    const cerebral=this.vessels.cerebral*clamp((h.map-30)/50)*clamp(.5+.58*flow)*clamp(b.spo2/.92);
    s.consciousness=relax(s.consciousness,clamp((cerebral-.2)/.8)*clamp((glucose-30)/39),dt,4);
    this.hypoxiaTime=clamp(this.hypoxiaTime+(cerebral<.16?1:-.5)*dt,0,180);
    s.alive=this.hypoxiaTime<180;
    s.organs.kidney.function*=clamp(k.gfrMlMin/120);
    s.organs.lung.function*=airflow;
  }
}
