import {Vector3} from 'three/webgpu';
import type {Ctx} from '../core/contracts';
import type {ModelState} from '../physio/fields';

export function traceImpulse(ctx:Ctx,root:HTMLElement){
  const mark=document.createElement('div');
  mark.id='signal-mark';mark.hidden=true;
  mark.innerHTML='<i></i><span></span>';
  const status=mark.querySelector('span')!;
  root.append(mark);
  const position=new Vector3();
  return ()=>{
    const ph=ctx.services.physio?.state as ModelState|undefined;
    const signal=ph?.neuro.impulses?.[0];
    if(!signal||ctx.services.micro?.active||!ph||ph.timeScale>.25){mark.hidden=true;return}
    const p=ctx.services.body?.restToWorld(signal.at,signal.id)??signal.at;
    ctx.camera.updateMatrixWorld();
    position.fromArray(p).project(ctx.camera);
    mark.hidden=Math.abs(position.z)>1||Math.abs(position.x)>1||Math.abs(position.y)>1;
    if(mark.hidden)return;
    const x=(1+position.x)*ctx.canvas.clientWidth*.5,y=(1-position.y)*ctx.canvas.clientHeight*.5;
    mark.style.transform='translate('+x+'px,'+y+'px)';
    const label=(signal.direction<0?'To spinal cord':'To muscle')+' · '+signal.speedMps+' m/s';
    if(label!==status.textContent)status.textContent=label;
  };
}
