import type {PhysioState,GutBolus} from '../core/contracts';

export const sites=['sa','ra','la','av','his','rightBundle','leftBundle','purkinje','septum','apex','rv','lv','base'] as const;
export type HeartSites=Record<typeof sites[number],number>;
export type Tension=Pick<HeartSites,'ra'|'la'|'rv'|'lv'|'septum'|'apex'|'base'>;
export type Stage=GutBolus['stage'];
export type Bolus=GutBolus & {serving?:number;portion?:number;count?:number};
export interface Wave {stage:Stage;s:number;widthM:number;strength:number;bolus:number}
export interface Impulse {id:number;s:number;direction:1|-1;speedMps:number;strength:number;at:[number,number,number]}
export interface Territory {
  perfusion:number;o2:number;function:number;
  flowMlMin?:number;deliveryMlMin?:number;uptakeMlMin?:number;saturation?:number;
}
export type ModelState=PhysioState & {
  heart:PhysioState['heart'] & {activation?:HeartSites;tension?:Tension};
  gut:PhysioState['gut'] & {boluses:Bolus[];fillMl?:Partial<Record<Stage,number>>;waves?:Wave[]};
  organs:Record<string,Territory>;
  neuro:PhysioState['neuro'] & {impulses?:Impulse[]};
};
