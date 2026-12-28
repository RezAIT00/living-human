import type { PhysioState } from '../core/contracts';
import { clamp } from './state';
import { Conduction } from './conduction';

export const DT = .005; // 200 Hz
// One-way valve. Include the change in driving pressure over the step (backward Euler).
function valve(upstream: number, downstream: number, r: number, e: number) {
  return Math.max(0, (upstream - downstream) * DT / (r + DT * e));
}

// The aortic root and the downstream arterial tree have separate compliances (mL/mmHg).
// Effective parameters, adult teaching model. See notes/astra-physio.md for calibration.
const rootC=.16, distalC=2.25;
// Nine compartments in series. Volumes (mL), pressures (mmHg), resistance (mmHg s/mL).
// Unstressed vessel volumes don't affect the pressure until recruited by venoconstriction.
export class Circulation {
  readonly conduction=new Conduction();
  systemicResistance = .93;
  contractility = 1;
  tone = 0;
  musclePump = 0;
  cvp = 4;
  systemicVenousMl = 0;
  private systemicArtery = 525 + 86 * distalC;
  private aorta = 100 + 86 * rootC;
  private flow = 75;
  private cusp = 0;
  private pulmonaryArtery = 100 + 13 * 4;
  private pulmonaryVein = 180 + 10 * 14;
  private high = 0;
  private low = 200;
  private integral = 0;
  private count = 0;
  private stroke = 0;
  private edv = 0;

  step({heart:h, lungs:l, blood:b}: PhysioState) {
    const p = h.phase + DT * h.bpm / 60;
    if (p >= 1 && this.count) {
      h.systolic = this.high;
      h.diastolic = this.low;
      h.map = this.integral / this.count;
      h.strokeVolumeMl = this.stroke;
      h.outputLpm = this.stroke * h.bpm * .001;
      h.ejectionFraction = this.stroke / Math.max(1,this.edv);
      this.high = this.integral = this.stroke = this.count = this.edv = 0;
      this.low = 250;
    }
    h.phase = p >= 1 ? p - 1 : p;
    const drive=this.conduction;
    drive.step(h,p>=1,DT);
    const chest = .36 - .0014*(l.volumeMl-2400);
    const elv = .058 + this.contractility*2.5*drive.lv;
    const erv = .025 + this.contractility*.52*drive.rv;
    const ela = .153 + .22*drive.la;
    const era = .087 + .14*drive.ra;
    h.pLV = elv*(h.vLV-7)+chest;
    h.pRV = erv*(h.vRV-9)+chest;
    h.pLA = ela*(h.vLA-9)+chest;
    h.pRA = era*(h.vRA-8)+chest;
    this.cvp = h.pRA;
    // Valve motion displaces a small root volume. A fast drop during cusp coaptation,
    // with inertial outflow still present, yields the incisura without losing blood.
    const displacement=Math.min(1.1,.023*h.strokeVolumeMl);
    this.cusp+=h.valves.aortic>0?(displacement-this.cusp)*.10:-this.cusp*.48;
    h.pAorta = (this.aorta - 100+this.cusp) / rootC;
    h.pPulm = (this.pulmonaryArtery - 100) / 4 + chest;
    const pv = (this.pulmonaryVein - 180)/14 + chest;
    // Use conservation for the last reservoir. External fluid fluxes enter here once.
    const sv = this.systemicVenousMl = b.volumeMl - (h.vLA+h.vLV+h.vRA+h.vRV+this.aorta+this.systemicArtery+this.pulmonaryArtery+this.pulmonaryVein);
    const stressed = sv - 2680 + this.tone + this.musclePump;
    const peripheral = stressed > 0 ? stressed/100 : Math.max(-2,stressed/300);

    const mitral = valve(h.pLA, h.pLV, .007, ela+elv);
    const pulmonary = valve(h.pRV, h.pPulm, .009, erv+.25);
    const tricuspid = valve(h.pRA, h.pRV, .005, era+erv);
    const distal = (this.systemicArtery-525)/distalC;
    const systemic = DT * (distal - peripheral)/this.systemicResistance;
    // Solve root outflow and the one-way LV valve together (backward Euler).
    // Outflow = free + w * ejected volume / rootC. Including this term in
    // the valve equation avoids an artificial pressure drop of DT*flow/rootC.
    const inertance = 0.00062, resistance = 0.065;
    const w = 1/(inertance/DT+resistance+DT*(1/rootC+1/distalC));
    const free = (this.flow*inertance/DT+h.pAorta-distal+systemic/distalC)*w;
    const aorta = valve(h.pLV,h.pAorta-DT*free/rootC,0.006,elv+(1-w*DT/rootC)/rootC);
    this.flow = free+w*aorta/rootC;
    const venaCava = valve(peripheral, h.pRA,.047, era+.01);
    const lung = DT * (h.pPulm - pv)/(.083/(1+this.musclePump*.001));
    const returnFlow = DT * (pv - h.pLA)/.023;
    h.valves.aortic = clamp(aorta*3);
    h.valves.mitral = clamp(mitral*4);
    h.valves.pulmonary = clamp(pulmonary*3);
    h.valves.tricuspid = clamp(tricuspid*4);
    h.vLA += returnFlow - mitral;
    h.vLV += mitral - aorta;
    this.aorta += aorta - DT*this.flow;
    h.pAorta=(this.aorta-100+this.cusp)/rootC;
    h.pLV=elv*(h.vLV-7)+chest;
    this.systemicArtery += DT*this.flow - systemic;
    h.vRA += venaCava - tricuspid;
    h.vRV += tricuspid - pulmonary;
    this.pulmonaryArtery += pulmonary - lung;
    this.pulmonaryVein += lung - returnFlow;
    this.edv = Math.max(h.vLV,this.edv);
    this.stroke += aorta;
    this.high = Math.max(this.high,h.pAorta);
    this.low = Math.min(this.low,h.pAorta);
    this.integral += h.pAorta; this.count++;
  }
}
