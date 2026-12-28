import type { ModelState } from './fields';
import type { PhysioState } from '../core/contracts';

export function restingState(): ModelState {
  return {
    t: 0, timeScale: 1, alive: true, consciousness: 1, exerciseW: 0,
    heart: { phase: 0, bpm: 70, strokeVolumeMl: 72, outputLpm: 5.04, ejectionFraction: .6,
      pLV: 6, pLA: 8, pRV: 3, pRA: 4, pAorta: 86, pPulm: 12, vLV: 110, vLA: 49, vRV: 110, vRA: 51,
      valves: { mitral: 1, aortic: 0, tricuspid: 1, pulmonary: 0 },
      ecgMv: 0, systolic: 119, diastolic: 78, map: 93 },
    blood: { volumeMl: 5000, spo2: .975, pao2: 96, paco2: 40, ph: 7.4, hb: 15,
      glucoseMgDl: 88, lactate: 1, na: 140, k: 4.2, ca: 1.22, tempC: 37, bleedingMlMin: 0 },
    lungs: { phase: 0, ratePerMin: 12, tidalMl: 510, volumeMl: 2400, airflowLps: 0, vo2: 250, vco2: 200 },
    hormones: { insulin_uUmL: 7, glucagon_pgmL: 80, cortisol_ugdL: 15, acth_pgmL: 32, adrenaline_pgmL: 40,
      noradrenaline_pgmL: 250, tsh_mUL: 2, t4_ugdL: 8, t3_ngdL: 120, gh_ngmL: .5, adh_pgmL: 2, renin_ngmLh: 1,
      aldosterone_ngdL: 8, angiotensin2_pgmL: 20, epo_mUmL: 10, pth_pgmL: 40, calcitonin_pgmL: 4, melatonin_pgmL: 6,
      testosterone_ngdL: 550, leptin_ngmL: 5, ghrelin_pgmL: 740, gastrin_pgmL: 35, cck_pmolL: 1, secretin_pgmL: 3 },
    kidneys: { gfrMlMin: 120, urineMlMin: 1.1, bladderMl: 85 },
    gut: { boluses: [], stomachMl: 35, stomachPh: 1.7, hunger: .45, thirst: .15, satiety: 0 },
    neuro: { sympathetic: .25, parasympathetic: .65, pain: 0, arousal: .55, circadianH: 8, reflexes: [] },
    metabolic: { kcalPerMin: 1.2, coreTempC: 37, skinTempC: 33, sweatMlMin: .1, glycogenG: 95, rq: .8 },
    organs: {}
  };
}

export const clamp = (x: number, min = 0, max = 1) => Math.max(min, Math.min(max, x));
export const relax = (value: number, target: number, dt: number, tau: number) => value + (target - value) * (-Math.expm1(-dt/tau));
export function respiratoryWave(s: PhysioState) {
  const l = s.lungs, p = l.phase, insp = p < .4, duration = insp ? .4 : .6;
  const a = Math.PI * ((p - (insp ? 0 : .4)) / duration);
  l.volumeMl = 2400 + .5 * l.tidalMl * (1 + (insp ? -1 : 1) * Math.cos(a));
  l.airflowLps = (insp ? 1 : -1) * .5 * l.tidalMl * Math.PI * Math.sin(a) * l.ratePerMin / (duration * 60000);
}
