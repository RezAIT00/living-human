import {Vector3} from 'three/webgpu';
import type {Command,Ctx} from '../core/contracts';
import {Path,type Point} from '../physio/path';
import type {Bolus,Stage} from '../physio/fields';
import {bodyView,pose} from './locomotion';
import {preset,type navigation} from './navigation';

// A standing serving starts on the table. Show the reach first, then move
// with the food as the hand lifts it. The body owns the timing of both.
export function followPickup(ctx:Ctx,nav:ReturnType<typeof navigation>,signal:AbortSignal){
  let pending=false,showing=false;
  function begin(){pending=true}
  function cancel(){pending=showing=false}
  ctx.onCmd('eat',begin);
  ctx.onCmd('drink',begin);
  ctx.onCmd('motion',c=>c.mode==='eat'?begin():cancel());
  for(const type of ['camera','preset','reset','push','section','dive','focus','joint','procedure'] as const)
    ctx.onCmd(type,cancel);
  for(const event of ['pointerdown','wheel'])ctx.canvas.addEventListener(event,cancel,{signal,passive:true});
  return (blocked:boolean)=>{
    if(!pending&&!showing)return;
    if(blocked){cancel();return}
    const table=!!ctx.scene.userData.mealTable;
    if(pending&&table&&!showing){
      nav.go(bodyView(preset('pickup',410)!,pose(ctx)));
      showing=true;
    }else if(showing&&!table){
      nav.go(bodyView(preset('bite',540)!,pose(ctx)));
      showing=false;
    }
    pending=false;
  };
}

export const stages:Record<Stage,string>={
  mouth:'Mouth',pharynx:'Throat · Pharynx',oesophagus:'Food pipe · Oesophagus',stomach:'Stomach',
  duodenum:'Small bowel · Duodenum',jejunum:'Small bowel · Jejunum',ileum:'Small bowel · Ileum',
  colon:'Large bowel · Colon',rectum:'Rectum',
};
const tract=/^(tongue|oropharynx|laryngopharynx|oesophagus|stomach|duodenum|jejunum|ileum|caecum|rectum|\w+_colon)$/;
export function trackMeal(ctx:Ctx,root:HTMLElement,snapshot:()=>Command[],restore:(c:Command[])=>void){
  const mark=document.createElement('div');
  mark.id='meal-mark';mark.hidden=true;mark.innerHTML='<i></i><span></span>';root.append(mark);
  const label=mark.querySelector('span')!;
  const lines=new Map<Stage,Path>();
  const at=new Vector3(),pivot=new Vector3(),offset=new Vector3(),position=new Vector3(),eye=new Vector3();
  let prior:Command[]|null=null,started=false,serving=0;
  const {cmd}=ctx;
  function stop(revert=true){
    const view=prior;prior=null;mark.hidden=true;started=false;
    if(view&&revert)restore(view);
  }
  function start(){
    const a=ctx.services.anatomy;
    if(!a)return false;
    const ids=a.atlas.structures.filter(r=>tract.test(r.key)).map(r=>r.id);
    if(!ids.length)return false;
    serving=0;prior=snapshot();
    cmd({type:'select',id:null});cmd({type:'section',plane:null});
    cmd({type:'hide',ids,hidden:false});cmd({type:'isolate',ids});
    return true;
  }
  function update(dt:number){
    if(!prior)return;
    const a=ctx.services.anatomy,gut=ctx.services.physio?.state.gut;
    if(!a||!gut)return;
    const boluses:Bolus[]=gut.boluses;
    // Keep following the same serving as subsequent bites enter the mouth.
    const b=serving?boluses.find(b=>b.id===serving):boluses.find(b=>b.stage==='mouth')??boluses.at(-1);
    if(!b){if(serving)stop();return}
    serving=b.serving??b.id;
    let line=lines.get(b.stage);
    if(!line){
      const raw=a.centerline(b.stage);if(!raw){mark.hidden=true;return}
      line=new Path(raw);lines.set(b.stage,line);
    }
    const p=line.point(b.s),key=b.stage==='mouth'?'tongue':b.stage==='pharynx'?'laryngopharynx':b.stage;
    const world:Point=ctx.services.body?.restToWorld(p,a.byKey(key)?.id)??p;
    at.fromArray(world);
    // A damped offset changes the view from a profile at the throat to a frontal
    // view of the abdomen. Keep the marker on the bolus during fast transfers.
    const turn=Math.min(1,Math.max(0,(1.45-at.y)/.25));
    eye.set(.45-.31*turn,.04,.295+.36*turn);
    const gain=started?1-Math.exp(-dt*6):1;
    pivot.lerp(at,gain);offset.lerp(eye,gain);
    cmd({type:'camera',position:position.copy(pivot).add(offset).toArray(),target:pivot.toArray(),fov:31,ms:0});
    started=true;
    ctx.camera.updateMatrixWorld();
    at.project(ctx.camera);
    mark.hidden=Math.abs(at.z)>1||Math.abs(at.x)>1||Math.abs(at.y)>1;
    mark.style.transform='translate('+((1+at.x)*ctx.canvas.clientWidth*.5)+'px,'+((1-at.y)*ctx.canvas.clientHeight*.5)+'px)';
    const text=stages[b.stage];
    if(label.textContent!==text)label.textContent=text;
  }
  return {start,stop,update,get active(){return !!prior}};
}
