
import type { Module } from '../core/contracts';
import { start } from './application';
import './style.css';

let app:ReturnType<typeof start>|undefined;
const module:Module={
  id:'app',
  async init(ctx){
    try {app=start(ctx)}
    catch(e) {ctx.emit('error',{module:'app',message:String(e)});throw e}
  },
  update(dt){app?.update(dt)},
  dispose(){app?.dispose();app=undefined}
};
export default module;
