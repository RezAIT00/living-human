
import { SYSTEMS, type Command, type Ctx, type MicroSiteId, type SystemId } from '../core/contracts';
import { foods } from '../physio/foods';
import { navigation,procedureCamera,type Action,type Micro } from './navigation';
import {bodyView,destinationMarker,pose,type Hand,type Journey} from './locomotion';
import { catalogue } from './catalogue';
import { monitor,bench,readout } from './monitor';
import { sounds } from './sound';
import { channels,inspect } from './scope';
import { traceImpulse } from './impulse';
import { activatePath,cardiacPath } from './conduction';
import { followPickup,stages,trackMeal } from './meal-camera';
import { liftView } from './lift';
import { followFloor } from './floor-camera';
import { boneContext,outlineOpacity,systemView } from './system-view';
import { pelvicLabels } from './pelvis';
import { chestApproach,renderProgress,viewStatus } from './opening';
import type { Bolus } from '../physio/fields';
import { frame,button,row,panels,tiny,icon,title,esc,choices,type Panel } from './elements';
import { defaultSettings,opacity,panelContent,mealDescription,planes,tours,type Settings } from './controls';

const storeKey='living-human-views-1';
const benchMode=()=>document.body.hasAttribute('data-bench');
type Plane=keyof typeof planes;
type Vec=[number,number,number];
function normal(s:Settings):Vec {
  const a=s.azimuth*Math.PI/180,b=s.elevation*Math.PI/180;
  return [Math.sin(a)*Math.cos(b),Math.sin(b),Math.cos(a)*Math.cos(b)];
}
export function start(ctx:Ctx) {
  const abort=new AbortController(),{signal}=abort;
  const root=document.getElementById('ui')??document.body.appendChild(document.createElement('div'));
  root.id='ui';root.innerHTML=frame()+'<aside class="plate" id="micro-nav" hidden></aside>'+(benchMode()?bench():'');
  const el=<T extends HTMLElement=HTMLElement>(id:string)=>root.querySelector<T>('#'+id)!;
  const drawer=el('drawer'),guide=el('guide'),toast=el('toast');
  const preparing=el('view-status');
  const credit=document.createElement('small');
  credit.id='section-credit';credit.hidden=true;document.body.append(credit);
  const control=(id:string)=>root.querySelector<HTMLElement>('[data-act="'+id+'"]');
  const s=defaultSettings();
  const approach=chestApproach(ctx);
  const {cmd}=ctx;
  let panel:Panel|null=null,dirty=true,lastMotion=performance.now(),timeout=0,inRange=false;
  let photo=new URLSearchParams(location.search).get('ui')==='0';
  if(photo)root.classList.add('photo');
  try {s.views=JSON.parse(localStorage.getItem(storeKey)??'{}')??{}}catch{}
  const notice=(text:string)=>{
    toast.textContent=text;toast.hidden=false;
    clearTimeout(timeout);timeout=window.setTimeout(()=>toast.hidden=true,3000);
  };
  ctx.on('toast',m=>notice(m.text));
  ctx.on('error',e=>notice(title(e.module)+' · '+e.message));
  const catalog=catalogue(ctx,root,notice,signal);
  const markDestination=destinationMarker(root,ctx);
  const labelPelvis=pelvicLabels(root,ctx);
  let accessories:number[]|undefined;
  const nav=navigation(ctx,{send,choose:catalog.choose,notice,find:catalog.find,depth:()=>s.depth/1000,
    deepening:()=>s.deepen,remove:()=>s.remove,travel:()=>!s.treadmill,
    walkTo:destination=>{
      const request:Journey={type:'motion',mode:'walk',speed:s.walk,incline:s.incline,destination};
      send(request);
    },scope:id=>scope(catalog.find(id)?.key),probe:h=>{
    const r=catalog.find(h.id),p=ctx.services.physio?.state;
    const perf=ctx.services.anatomy?.state.get(h.id).perfusion;
    notice(s.tool==='stethoscope'&&p?`${Math.round(p.heart.bpm)} bpm · ${Math.round(p.lungs.ratePerMin)} breaths/min`:
      `${r?.name??'Point'} · ${h.point.map(x=>Math.round(x*1000)).join(', ')} mm${perf!==undefined?' · '+Math.round(perf*100)+'% perfusion':''}`);
  }},signal);
  const floor=followFloor(ctx,nav,signal,()=>drawer.hidden?72:drawer.getBoundingClientRect().right,
    ()=>el('vitals').getBoundingClientRect().left||ctx.canvas.clientWidth);
  const tick=monitor(ctx,root),audio=sounds(ctx),drawImpulse=traceImpulse(ctx,root);
  const micro=()=>ctx.services.micro as Micro|undefined;
  const narrow=window.matchMedia('(max-width:780px)');
  function setMonitor(open:boolean){
    el('vitals').classList.toggle('collapsed',!open);
    const button=control('minimize')!;
    button.innerHTML=icon(open?'minus':'plus');
    button.title=open?'Collapse monitor':'Expand monitor';
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-expanded',String(open));
  }
  setMonitor(!narrow.matches);
  narrow.addEventListener('change',()=>setMonitor(!narrow.matches),{signal});
  const undo:Command[][]=[];
  const meal=trackMeal(ctx,root,snapshot,restore);
  const pickup=followPickup(ctx,nav,signal);
  function stopFollowing(revert=true){
    if(!meal.active)return;
    meal.stop(revert);s.following=false;dirty=true;
  }
  // Allow orbit or zoom to take control at the current position.
  for(const event of ['pointerdown','wheel'])ctx.canvas.addEventListener(event,()=>stopFollowing(false),{signal});
  function snapshot():Command[] {
    return [{type:'peel',depth:s.peel},...Object.entries(s.layers).map(([system,opacity])=>({type:'system' as const,system:system as SystemId,opacity})),
      {type:'isolate',ids:s.isolated}, {type:'hide',ids:[...s.hidden],hidden:true}, s.section,
      {type:'xray',amount:s.xray},{type:'overlay',name:s.overlay,on:s.overlay!=='none'},
      {type:'preset',name:'look:'+s.look},{type:'environment',name:s.environment},{type:'quality',tier:s.quality},
      {type:'expression',name:'tan',amount:s.tan},{type:'select',id:catalog.id},nav.relative()];
  }
  function remember(stack:Command[]=snapshot()) {
    undo.push(stack);if(undo.length>48)undo.shift();
  }
  function restore(stack:Command[]) {
    if(stack.some(c=>c.type==='peel'))cmd({type:'hide',ids:[...s.hidden],hidden:false});
    for(const c of stack) {
      if(c.type==='expression'&&c.name==='tan'&&c.amount===s.tan)continue;
      if(c.type==='environment'&&c.name===s.environment||c.type==='quality'&&c.tier===s.quality)continue;
      cmd(c.type==='camera'?nav.world(c):c);
    }
  }
  let outer:Command[]=[];
  function withdraw() {
    if(!s.scoping)return;
    s.scoping=false;
    const saved=outer;outer=[];
    restore(saved);dirty=true;
  }
  function scope(key?:string) {
    const route=channels(ctx.services.anatomy).find(r=>r.key===key);
    const camera=route&&inspect(ctx,route,s.travel);
    if(!camera||!route){notice('Choose a mapped airway or digestive segment in Tools.');return}
    if(!s.scoping||s.route!==key){
      if(!s.scoping)outer=snapshot();
      open('tools');s.scoping=true;s.route=route.key;
      cmd({type:'select',id:null});
      cmd({type:'hide',ids:[route.id],hidden:false});
      cmd({type:'isolate',ids:[route.id]});cmd({type:'section',plane:null});
    }
    cmd(camera);
  }
  function send(c:Command) {
    if(c.type==='incise'&&c.wound==null){
      const next=ctx.on('wound',w=>{next();remember([{type:'suture',wound:w.id}])});
      window.setTimeout(next,2500);
    } else if(c.type==='grab'&&c.action){
      const opposite:Hand={...c,to:null,action:c.action==='detach'?'replace':'detach'};
      remember([opposite]);
    } else if(c.type==='clamp')remember([{...c,on:!c.on}]);
    else if(c.type==='retract')remember([{...c,open:ctx.services.body?.wounds.find(w=>w.id===c.wound)?.open??0}]);
    else if(c.type==='tool')remember([{type:'tool',tool:s.tool}]);
    else if(c.type==='motion')remember([movement(s.posture,true)]);
    else if(c.type==='condition')remember([{...c,severity:s.diseases[c.name]??0}]);
    else if(c.type==='procedure'){
      remember([{...c,progress:s.progress},nav.relative()]);
      frameProcedure(c.progress);
    }
    else if(['section','isolate','hide','select','camera','focus','preset','system','peel','overlay','environment','quality'].includes(c.type))remember();
    cmd(c);
  }

  function observe<T extends Command['type']>(type:T,fn:(c:Action<T>)=>void){
    ctx.onCmd(type,c=>{fn(c);dirty=true});
  }
  function log(label:string) {
    const t=ctx.services.physio?.state.t??0;
    const recent=s.entries.at(-1);
    if(recent?.label===label&&t-recent.t<1)return;
    s.entries.push({t,label});if(s.entries.length>80)s.entries.shift();
    if(panel==='timeline')dirty=true;
  }
  ctx.onCmd('motion',c=>log(title(c.mode)));
  ctx.onCmd('eat',c=>log(title(c.food)+(c.amount?' · '+c.amount+' g':'')));
  ctx.onCmd('drink',c=>log(title(c.fluid)+' · '+c.ml+' mL'));
  ctx.on('swallow',()=>log('Swallow'));
  ctx.on('wound',w=>log('Wound '+w.id+' opened'));
  ctx.onCmd('suture',c=>log('Wound '+c.wound+' closed'));
  ctx.onCmd('drug',c=>log(title(c.name)+' · '+c.doseMg+' mg'));
  ctx.onCmd('condition',c=>log(title(c.name)+' · '+Math.round(c.severity*100)+'%'));
  ctx.onCmd('stimulus',c=>log(title(c.kind)));
  ctx.onCmd('physio',c=>{
    if(c.set.hold_breath!==undefined)log(c.set.hold_breath?'Breath held':'Breathing resumed');
    if(c.set.timeScale!==undefined)log('Time scale · '+c.set.timeScale+'×');
  });
  observe('system',c=>s.layers[c.system]=c.opacity);
  let liftedOmentum:number|undefined;
  observe('peel',c=>{
    if(liftedOmentum!==undefined)cmd({type:'hide',ids:[liftedOmentum],hidden:false});
    liftedOmentum=undefined;s.peel=c.depth;s.layers={};s.isolated=null;
  });
  let autoScan=false;
  observe('section',c=>{s.section=c;autoScan=false});
  observe('isolate',c=>s.isolated=c.ids);
  observe('hide',c=>{
    const set=new Set(s.hidden);for(const id of c.ids) c.hidden?set.add(id):set.delete(id);
    s.hidden=[...set];
  });
  observe('xray',c=>s.xray=c.amount);
  observe('overlay',c=>s.overlay=c.on?c.name:'none');
  observe('preset',c=>{if(c.name.startsWith('look:'))s.look=c.name.slice(5)});
  observe('motion',c=>{
    s.posture=c.mode;
    s.destination=c.destination;
    if(c.mode==='walk'||c.mode==='run')s.treadmill=c.destination?false:c.treadmill??true;
    if(c.speed!==undefined&&(c.mode==='walk'||c.mode==='run'))s[c.mode]=c.speed;
    if(c.incline!==undefined)s.incline=c.incline;
  });
  observe('eat',c=>{s.posture='eat';s.destination=undefined;if(foods.some(f=>f.id===c.food)){s.food=c.food;s.amount=c.amount??foods.find(f=>f.id===c.food)!.portion}});
  observe('drink',c=>{s.posture='eat';s.destination=undefined;if(foods.some(f=>f.id===c.fluid)){s.food=c.fluid;s.amount=c.ml}});
  observe('tool',c=>{if(c.tool!=='endoscope')withdraw();s.tool=c.tool});
  observe('procedure',c=>{
    if(c.progress>0&&(!s.progress||c.name!==s.procedure))renderProgress(ctx)?.expect?.();
    s.procedure=c.name;s.progress=c.progress;
  });
  observe('heal',()=>{s.progress=0;s.deepen=false;s.remove=false});
  observe('suture',()=>s.deepen=false);
  ctx.on('wound',()=>dirty=true);
  ctx.on('healed',()=>{s.deepen=false;dirty=true});
  observe('physio',c=>Object.assign(s.physiology,c.set));
  observe('condition',c=>s.diseases[c.name]=c.severity);
  observe('environment',c=>s.environment=c.name);
  observe('quality',c=>s.quality=c.tier);
  // Jaw and cheek cues run at animation speed. Rebuilding the drawer for
  // every cue would clear the charts and interrupt a click or slider drag.
  ctx.onCmd('expression',c=>{
    if(c.name==='tan'&&s.tan!==c.amount){s.tan=c.amount;dirty=true}
  });
  observe('pause',c=>s.paused=c.on);
  observe('reset',()=>{
    stopFollowing(false);
    localView=false;liftedOmentum=undefined;
    Object.assign(s,defaultSettings(),{views:s.views});undo.length=0;
    outer=[];autoScan=false;arcTime=0;tour=-1;guide.hidden=true;panel=null;catalog.close();
  });
  let microMode='live', restoreAfterDive=false;
  let lifted:number|undefined,beforeLift:Action<'camera'>|undefined;
  ctx.onCmd('grab',c=>{
    if(c.action==='detach'&&s.remove&&!c.to)lifted=c.id;
  });
  for(const type of ['camera','focus','preset','reset','dive'] as const)ctx.onCmd(type,()=>{
    lifted=undefined;beforeLift=undefined;
  });
  observe('dive',()=>{renderProgress(ctx)?.expect?.();catalog.card.hidden=true;open(null)});
  observe('micro_view',c=>microMode=c.view);
  ctx.on('dive',e=>{
    dirty=true;
    if(!e.site) {
      microMode='live';
      if(catalog.id)catalog.show(catalog.id);
      if(restoreAfterDive){cmd({type:'preset',name:'front'});restoreAfterDive=false}
    }
  });
  ctx.on('ready',()=>{dirty=true});
  function open(name:Panel|null) {
    if(name!=='tools')withdraw();
    if(name&&tour>=0)guideStep(2);
    if(name!==panel)drawer.scrollTop=0;
    panel=name;dirty=true;
  }
  function sync() {
    dirty=false;
    const select=(id:string,value:string|number)=>{
      const field=root.querySelector<HTMLSelectElement>('[data-bind="'+id+'"]')!;
      if(![...field.options].some(o=>o.value===String(value)))field.add(new Option(title(String(value)),String(value)));
      field.value=String(value);
    };
    select('speed',s.physiology.timeScale);select('posture',s.posture);
    root.querySelector('.timeline [data-act="pause"]')!.innerHTML=icon(s.paused?'play':'pause');
    const m=micro(), strip=el('micro-nav');
    strip.hidden=!m?.site;
    root.classList.toggle('micro',!!m?.site);
    if(m?.site) {
      const name=m.sites?.find(site=>site.id===m.site)?.title??title(m.site);
      const stops=(m.stops??[]).map((stop,i)=>[String(i),stop.title] as [string,string]);
      strip.innerHTML='<div class="micro-controls">'+button('surface','Surface')+tiny('shallower','minus','Move out')+
        '<div><strong>'+esc(name)+'</strong>'+choices('micro-stop','',stops,Math.max(0,Math.round(m.depth??0)))+'</div>'+
        tiny('deeper','plus','Move closer')+choices('microscope','',['live',['histology','Tissue stain'],['electron','Electron scope']],microMode)+
        '</div><small id="micro-caption"></small><small id="micro-note"></small>';
    }
    control('undo')!.toggleAttribute('disabled',!undo.length);
    for(const k of ['orbit','select']) control('tool:'+k)?.classList.toggle('chosen',s.tool===k);
    root.querySelectorAll<HTMLButtonElement>('.rail button').forEach(b=>{
      const on=b.dataset.act==='panel:'+panel;b.classList.toggle('chosen',on);b.setAttribute('aria-expanded',String(on));
    });
    const scroll=drawer.querySelector('.scroll')?.scrollTop??0;
    drawer.hidden=!panel;
    if(panel) {
      const stay=drawer.dataset.current===panel;
      drawer.dataset.current=panel;
      drawer.innerHTML=`<header><h2>${panels[panel]}</h2>${tiny('close','close','Close panel')}</header><div class="scroll">${panelContent(panel,s,ctx)}</div>`;
      if(stay)drawer.querySelector('.scroll')!.scrollTop=scroll;
    }
  }
  function movement(mode:Settings['posture'],preserve=false):Journey {
    const request:Journey={type:'motion',mode,speed:mode==='walk'?s.walk:mode==='run'?s.run:0,incline:s.incline};
    if(mode==='walk'||mode==='run'){
      request.treadmill=s.treadmill;
      if(preserve&&s.destination)request.destination=s.destination;
    }
    return request;
  }
  let adjustedView=false;
  for(const event of ['pointerdown','wheel'])ctx.canvas.addEventListener(event,()=>{adjustedView=true},{signal});
  function frameProcedure(progress:number){
    if(s.progress===0)adjustedView=false;
    if(progress>0&&!adjustedView&&(s.progress===0||s.progress<=.7&&progress>.7)){
      cmd({type:'preset',name:procedureCamera(s.procedure,progress)});
    }
  }
  function quickStart(action:string){
    withdraw();
    if(tour>=0)guideStep(2);
    const before:Command[]=[...snapshot(),{type:'pause',on:s.paused},{type:'physio',set:{timeScale:s.physiology.timeScale}},
      {type:'tool',tool:s.tool},movement(s.posture==='eat'?'stand':s.posture)];
    if(action==='cut')before.push({type:'procedure',name:'sternotomy',progress:s.procedure==='sternotomy'?s.progress:0});
    remember(before);open(null);catalog.close();arcTime=0;
    cmd({type:'pause',on:false});cmd({type:'physio',set:{timeScale:1}});
    cmd({type:'tool',tool:'orbit'});
    if(action==='walk'){
      cmd({type:'motion',mode:'walk',speed:5/3.6,incline:0});
      cmd({type:'preset',name:'stride'});
    }else if(action==='eat'){
      cmd({type:'preset',name:'bite'});cmd({type:'eat',food:'apple',amount:182});
      open('food');
    }else{
      // The chest procedure needs a closed exterior. Walking and eating
      // keep the current layers, selection, section and overlays intact.
      cmd({type:'select',id:null});cmd({type:'peel',depth:0});
      cmd({type:'section',plane:null});cmd({type:'overlay',name:'none',on:false});
      cmd({type:'xray',amount:0});cmd({type:'preset',name:'look:none'});
      cmd({type:'motion',mode:'stand'});cmd({type:'preset',name:procedureCamera('sternotomy',1)});
      if(s.procedure!=='sternotomy'){s.procedure='sternotomy';s.progress=0}
      approach.begin();
      open('tools');
    }
  }
  function system(id:SystemId,value:number) {
    if(s.isolated)cmd({type:'isolate',ids:null});
    if(id!=='integumentary' && value && opacity(s,'integumentary')===1)cmd({type:'system',system:'integumentary',opacity:0});
    cmd({type:'system',system:id,opacity:value});
  }
  let localView=false;
  function solo(id:SystemId|'all') {
    remember();cmd({type:'peel',depth:0});
    const width=ctx.canvas.clientWidth,height=ctx.canvas.clientHeight;
    const camera=id!=='all'&&!s.section.plane&&systemView(id,ctx.services.anatomy?.atlas.structures??[],
      width,height,drawer.getBoundingClientRect().right,el('vitals').getBoundingClientRect().left||width);
    for(const k of SYSTEMS){
      const value=+(id==='all'?k!=='integumentary':k===id);
      const ghost=k==='skeletal'&&camera&&(id==='reproductive'||id==='articular');
      cmd({type:'system',system:k,opacity:ghost?boneContext:k==='integumentary'&&camera?outlineOpacity:value});
    }
    if(id==='digestive'){
      const apron=ctx.services.anatomy?.byKey('greater_omentum');
      if(apron&&!s.hidden.includes(apron.id)){
        liftedOmentum=apron.id;cmd({type:'hide',ids:[apron.id],hidden:true});
      }
    }
    if(camera)cmd(bodyView(camera,pose(ctx)));
    else if(localView)cmd({type:'preset',name:'front'});
    localView=!!camera;
  }
  function align() {
    const axis=s.section.plane,off=s.section.offset??0;
    const n:Vec=axis==='axial'?[0,1,0]:axis==='coronal'?[0,0,1]:axis==='sagittal'?[1,0,0]:s.section.normal??normal(s);
    const pivot:Vec=[0,axis==='axial'?off:.92,0],dist=axis==='axial'?(innerWidth<1500?1.46:1.22):3.8;
    if(axis==='free'&&Math.abs(n[1])>.2)pivot[1]=Math.min(1.62,Math.max(.1,off/n[1]));
    if(axis==='sagittal')pivot[0]=off;
    if(axis==='coronal')pivot[2]=off;
    const position=pivot.map((x,i)=>x+dist*n[i]) as Vec;
    if(axis==='axial')position[2]+=.0001;
    cmd({type:'camera',target:pivot,position,fov:30,ms:500});
  }

  function study(name:string){
    const scan=name==='ct'||name==='mri';
    // Only remove a plane the app supplied automatically. User-made cuts
    // remain useful for comparing the same tissue in two imaging modes.
    if(!scan&&autoScan){
      cmd({type:'section',plane:null});
      cmd({type:'preset',name:'front'});
    }
    if(name!=='none'&&s.xray)cmd({type:'xray',amount:0});
    if(scan){
      if(s.posture!=='stand')cmd({type:'motion',mode:'stand'});
      if(!s.section.plane||autoScan){
        const plane=name==='ct'?'axial':'sagittal';
        cmd({type:'section',plane,offset:planes[plane][2]});
        autoScan=true;
      }
      align();
    }
    cmd({type:'preset',name:'look:'+name});
  }

  let tour=-1,stage=0,prior:Command[]=[];
  let cardiacSignal:ReturnType<typeof activatePath>|undefined;
  let arcTime=0,returnSpeed=1;
  let kneeContext:{ids:number[],outline:number[],muscles:number[]}|undefined;
  const bodyCamera=(c:Action<'camera'>)=>cmd(bodyView(c,s.section.plane?undefined:pose(ctx)));
  function watchSignal(knee:boolean){
    const quads=['rectus_femoris_muscle','vastus_medialis_muscle','vastus_lateralis_muscle','vastus_intermedius_muscle'];
    const needed=knee?['femoral_nerve','femur','tibia','fibula','patella',...quads]:
      ['proper_palmar_digital_branches_of_median_nerve','common_palmar_digital_branches_of_median_nerve',
        'median_nerve','lateral_root_of_median_nerve','lateral_cord_of_brachial_plexus',
        'roots_of_brachial_plexus','anterior_division_of_middle_trunk_of_brachial_plexus',
       'middle_trunk_of_brachial_plexus','superior_trunk_of_brachial_plexus','anterior_division_of_superior_trunk_of_brachial_plexus',
       'musculocutaneous_nerve','humerus','radius','ulna'];
    const ids=catalog.rows().filter(r=>needed.some(k=>r.key==='left_'+k)).map(r=>r.id);
    if(!arcTime)returnSpeed=s.physiology.timeScale;
    if(tour<0)remember([...snapshot(),{type:'motion',mode:s.posture},{type:'physio',set:{timeScale:returnSpeed}}]);
    cmd({type:'motion',mode:'stand'});cmd({type:'section',plane:null});cmd({type:'pause',on:false});
    if(ids.length){
      const skin=ctx.services.anatomy?.byKey('skin');
      if(knee&&skin){
        ids.push(skin.id);
        kneeContext={ids,outline:[skin.id],muscles:catalog.rows().filter(r=>quads.some(k=>r.key==='left_'+k)).map(r=>r.id)};
      }
      cmd({type:'isolate',ids});
    }
    const y=knee?.728:1.09;
    bodyCamera({type:'camera',position:[.23,y,knee?1.86:1.87],target:[knee?.045:.15,y,0],fov:30,ms:0});
    // The moving impulse already labels the pathway. Keep the quadriceps
    // in their own tissue colour so they remain distinct from the femur.
    cmd({type:'overlay',name:knee?'none':'activation',on:!knee});
    cmd({type:'physio',set:{timeScale:knee?.005:.02}});
    const point:Vec=knee?[.1,.445,.06]:[.29,.70,.094];
    cmd({type:'stimulus',kind:knee?'knee_jerk':'pain',at:ctx.services.body?.restToWorld(point)??point,intensity:1});
    arcTime=knee?.028:.105;
  }
  function guideStep(step:number) {
    cardiacSignal=undefined;
    const [name,first,last]=tours[tour];
    stage=step;
    if(step===0) {
      prior=[...snapshot(),movement(s.posture),{type:'physio',set:{...s.physiology}},{type:'pause',on:s.paused}];
      open(null);cmd({type:'pause',on:false});cmd({type:'select',id:null});
      cmd({type:'physio',set:{timeScale:1,hold_breath:false}});
      cmd({type:'motion',mode:'stand'});cmd({type:'peel',depth:0});cmd({type:'section',plane:null});
      if(tour===0||tour===3){
        const ids=catalog.rows().filter(r=>tour===0?
          r.tissue==='myocardium'||r.tissue==='valve'&&r.source==='hra'||
            ['ascending_aorta','aortic_arch','pulmonary_trunk','left_pulmonary_artery','right_pulmonary_artery'].includes(r.key)||
            /_blood_pool$|coronary_artery|interventricular_artery|circumflex_artery_of_heart|cardiac_vein|coronary_sinus/.test(r.key):
          r.tissue==='lung'||r.tissue==='airway'&&!r.key.endsWith('pharynx')||r.key==='diaphragm').map(r=>r.id);
        if(ids.length)cmd({type:'isolate',ids});
        if(tour===0)bodyCamera({type:'camera',position:[.071,1.321,.524],target:[.026,1.301,.026],fov:30,ms:480});
        else cmd({type:'preset',name:'thorax'});
      } else if(tour===1) {
        cmd({type:'camera',position:[.75,1.5,.03],target:[0,1.5,.03],fov:24,ms:500});
        cmd({type:'section',plane:'sagittal',offset:.002});cmd({type:'eat',food:'apple',amount:16});
      } else if(tour===2){
        cmd({type:'preset',name:'left'});cmd(movement('walk'));
      } else if(tour===4) {
        bodyCamera({type:'camera',position:[.11,.45,.6],target:[.11,.45,0],ms:500});cmd({type:'tool',tool:'hammer'});
      } else {
        cmd({type:'preset',name:'abdomen'});cmd({type:'procedure',name:'laparotomy',progress:.45});
      }
    } else if(step===1) {
      if(tour===0){
        cmd({type:'physio',set:{timeScale:.25}});
        cmd({type:'section',plane:'axial',offset:planes.axial[2]});
        bodyCamera({type:'camera',position:[.025,1.715,.065],target:[.025,1.296,.028],fov:24,ms:480});
      }
      if(tour===1&&!meal.start()){cmd({type:'preset',name:'abdomen'});cmd({type:'section',plane:null});solo('digestive')}
      if(tour===2)cmd(movement('run'));
      if(tour===3)cmd({type:'physio',set:{timeScale:.5}});
      if(tour===4)watchSignal(true);
      if(tour===5)cmd({type:'physio',set:{timeScale:10}});
    } else {
      if(tour===5)cmd({type:'procedure',name:'laparotomy',progress:0});
      arcTime=0;restore(prior);cmd({type:'tool',tool:'orbit'});guide.hidden=true;tour=-1;return;
    }
    const measurements=[
      [readout('Left ventricle','lv','mmHg'),readout('Aorta','aortic','mmHg')],
      [readout('Stomach','stomach','mL'),readout('Glucose','sugar','mg/dL')],
      [readout('O₂ uptake','vo2','mL/min'),readout('Ventilation','ventilation','L/min')],
      [readout('Tidal volume','tidal','mL'),readout('Flow','airflow','L/s')],
      [readout('Sympathetic','sym','%'),readout('Awareness','aware','%')],
      [readout('Loss rate','bleed','mL/min'),readout('Volume','volume','mL')]
    ];
    guide.hidden=false;
    const signal=tour===0&&step===1;
    guide.innerHTML=`<header><h2>${name}</h2>${tiny('stopTour','close','Exit tour')}</header><p>${step?last:first}</p>${signal?cardiacPath:''}<div class="two">${measurements[tour].join('')}</div>${row(button('nextTour',step?'Finish':'Next','next',true))}`;
    if(signal)cardiacSignal=activatePath(guide);
  }
  function togglePhoto() {
    photo=!photo;root.classList.toggle('photo',photo);
    document.getElementById('micro-labels')?.toggleAttribute('hidden',photo);
  }

  function action(id:string) {
    wake();
    const [op,k]=id.split(':');
    const r=catalog.id;
    if(s.scoping&&!['inspect','withdraw','speed','pause','sound','minimize','photo','fullscreen','reset'].includes(op))withdraw();
    if(!['follow','speed','pause','sound','minimize','photo','fullscreen','feed','glucose','reset'].includes(op))stopFollowing();
    switch(op) {
      case 'quick':quickStart(k);break;
      case 'panel':catalog.close();open(panel===k?null:k as Panel);break;
      case 'close':open(null);break;
      case 'pause':cmd({type:'pause',on:!s.paused});break;
      case 'speed':cmd({type:'physio',set:{timeScale:+k}});break;
      case 'photo':togglePhoto();break;
      case 'fullscreen':void (document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen()).catch(()=>notice('Full screen is unavailable.'));break;
      case 'minimize':
        setMonitor(el('vitals').classList.contains('collapsed'));break;
      case 'sound':void audio.toggle().then(on=>{
        const button=control('sound')!;button.innerHTML=icon(on?'sound':'mute');
        button.title=on?'Mute body sounds':'Enable body sounds';button.setAttribute('aria-label',button.title);
      }).catch(()=>notice('Audio is unavailable.'));break;
      case 'reset':{
        if(micro()?.site){restoreAfterDive=true;cmd({type:'surface'})}
        cmd({type:'reset'});cmd({type:'pause',on:false});
        break;
      }
      case 'undo':{arcTime=0;const last=undo.pop();if(last)restore(last);dirty=true;break}
      case 'result':withdraw();if(tour>=0)guideStep(2);remember();catalog.result(+k);break;
      case 'deselect':catalog.choose(null);break;
      case 'focus':send({type:'focus',id:r??undefined});break;
      case 'isolate':
        if(r)send({type:'isolate',ids:s.isolated?.length===1&&s.isolated[0]===r?null:[r]});break;
      case 'hide':if(r){send({type:'hide',ids:[r],hidden:true});catalog.choose(null)}break;
      case 'unhide':send({type:'hide',ids:[...s.hidden],hidden:false});cmd({type:'isolate',ids:null});break;
      case 'toggle':remember();system(k as SystemId,+!opacity(s,k as SystemId));break;
      case 'solo':solo(k as SystemId);break;
      case 'omentum':{
        const apron=ctx.services.anatomy?.byKey('greater_omentum');
        if(apron){
          const hide=!s.hidden.includes(apron.id);
          liftedOmentum=hide?apron.id:undefined;
          send({type:'hide',ids:[apron.id],hidden:hide});
        }
        break;
      }
      case 'whole':
        send({type:'peel',depth:0});cmd({type:'section',plane:null});cmd({type:'xray',amount:0});
        if(localView){cmd({type:'preset',name:'front'});localView=false}
        break;
      case 'all':solo('all');break;
      case 'bones':solo('skeletal');break;
      case 'plane':
        if(k==='off'){
          remember();
          if(s.look==='ct'||s.look==='mri')cmd({type:'preset',name:'look:none'});
          cmd({type:'section',plane:null});cmd({type:'preset',name:'front'});break;
        }
        remember([...snapshot(),movement(s.posture,true)]);cmd({type:'peel',depth:0});
        if(!s.section.plane&&s.posture!=='stand')cmd({type:'motion',mode:'stand'});
        cmd({type:'section',plane:k as Plane,offset:planes[k as Plane][2],normal:normal(s),photo:!!s.section.photo});align();break;
      case 'align':remember();align();break;
      case 'sectionPhoto':send({...s.section,photo:!s.section.photo});break;
      case 'preset':send({type:'preset',name:k});break;
      case 'tool':send({type:'tool',tool:k as Settings['tool']});break;
      case 'inspect':scope(s.route);break;
      case 'withdraw':withdraw();break;
      case 'deepen':s.deepen=!s.deepen;dirty=true;break;
      case 'remove':s.remove=!s.remove;dirty=true;break;
      case 'replace':{
        const id=pose(ctx)?.detached?.at(-1);
        if(id!==undefined){
          const back:Hand={type:'grab',id,to:null,action:'replace'};
          send(back);
        }
        dirty=true;break;
      }
      case 'pace':
        s.treadmill=k==='stay';
        cmd({type:'tool',tool:'orbit'});
        if(s.posture==='walk'||s.posture==='run')cmd(movement(s.treadmill?s.posture:'stand'));
        cmd({type:'preset',name:s.treadmill?'front':'floor'});
        dirty=true;break;
      case 'open':send({type:'procedure',name:s.procedure,progress:1});break;
      case 'heal':cmd({type:'heal'});break;
      case 'motion':send(movement(k as Settings['posture']));break;
      case 'push':cmd({type:'push',at:[.16,1.39,0],impulse:[15,0,-43]});break;
      case 'feed':{
        const food=foods.find(f=>f.id===s.food)!;
        cmd(food.fluid?{type:'drink',fluid:food.id,ml:s.amount}:{type:'eat',food:food.id,amount:s.amount});break;
      }
      case 'follow':{
        if(meal.active){stopFollowing();break}
        if(!meal.start()){notice('The digestive tract is still loading.');break}
        if(!ctx.services.physio?.state.gut.boluses.length&&s.posture!=='eat')action('feed');
        s.following=true;dirty=true;break;
      }
      case 'glucose':cmd({type:'eat',food:'glucose',amount:75});break;
      case 'apply':case 'clear':send({type:'condition',name:s.condition,severity:op==='clear'?0:s.severity/100});break;
      case 'dose':cmd({type:'drug',name:s.drug,doseMg:s.dose});notice('Simulated '+s.drug+' · '+s.dose+' mg');break;
      case 'hold':cmd({type:'physio',set:{hold_breath:!s.physiology.hold_breath}});break;
      case 'sleep':cmd({type:'physio',set:{sleep:!s.physiology.sleep}});break;
      case 'stimulus':cmd({type:'stimulus',kind:k as Action<'stimulus'>['kind'],intensity:.85});break;
      case 'signal':watchSignal(k==='knee');break;
      case 'tour':tour=+k;guideStep(0);break;
      case 'nextTour':if(tour>=0)guideStep(stage+1);break;
      case 'stopTour':if(tour>=0)guideStep(2);break;
      case 'save':case 'delete':{
        if(op==='save'){
          const name=el<HTMLInputElement>('view-name').value.trim()||'View '+(Object.keys(s.views).length+1);
          s.views={...s.views,[name]:snapshot()};
        } else delete s.views[Object.keys(s.views)[+k]];
        try{localStorage.setItem(storeKey,JSON.stringify(s.views))}catch{notice('View stored in this session only.')}
        dirty=true;break;
      }
      case 'load':remember();restore(Object.values(s.views)[+k]);break;
      case 'dive':
        if(!micro()?.sites?.some(site=>site.id===k)){notice('This microscopic site is not available in this build.');break}
        cmd({type:'dive',site:k as MicroSiteId,from:panel==='micro'?undefined:r??undefined});break;
      case 'deeper':case 'shallower':if(micro()?.site)cmd({type:'micro_depth',depth:Math.round(micro()?.depth??0)+(op==='deeper'?1:-1),ms:450});break;
      case 'microView':if(k==='live'||k==='histology'||k==='electron'){microMode=k;cmd({type:'micro_view',view:k});dirty=true}break;
      case 'surface':cmd({type:'surface'});open(null);break;
    }
  }

  function input(id:string,raw:string) {
    wake();
    const [key,extra]=id.split(':'),v=Number(raw);
    switch(key) {
      case 'peel':cmd({type:'peel',depth:v/100});break;
      case 'opacity':system(extra as SystemId,v/100);break;
      case 'offset':cmd({...s.section,offset:v/1000});break;
      case 'azimuth':case 'elevation':s[key]=v;cmd({...s.section,normal:normal(s)});break;
      case 'xray':
        if(v>0&&s.look!=='none')study('none');
        cmd({type:'xray',amount:v/100});break;
      case 'overlay':send({type:'overlay',name:raw as Settings['overlay'],on:raw!=='none'});break;
      case 'look':remember();study(raw);break;
      case 'environment':send({type:'environment',name:raw});break;
      case 'quality':send({type:'quality',tier:raw as Settings['quality']});break;
      case 'tan':cmd({type:'expression',name:'tan',amount:v});break;
      case 'posture':action('motion:'+raw);break;
      case 'microscope':action('microView:'+raw);break;
      case 'micro-stop':cmd({type:'micro_depth',depth:v,ms:500});break;
      case 'walk':case 'run':case 'incline':s[key]=v;cmd(movement(key==='incline'?s.posture:key,true));break;
      case 'joint':s.joint=raw;s.angle=0;dirty=true;break;
      case 'angle':s.angle=v;cmd({type:'joint',joint:s.joint,angles:[v,0,0]});break;
      case 'food':s.food=raw;s.amount=foods.find(f=>f.id===raw)!.portion;dirty=true;break;
      case 'amount':s.amount=v;el('composition').innerHTML=mealDescription(s);break;
      case 'travel':s.travel=v;scope(s.route);break;
      case 'route':if(s.scoping)scope(raw);else s.route=raw;break;
      case 'speed':action('speed:'+raw);break;
      case 'depth':case 'severity':case 'dose':case 'window':s[key]=v;dirty=true;break;
      case 'progress':
        frameProcedure(v/100);
        cmd({type:'procedure',name:s.procedure,progress:v/100});break;
      case 'procedure':approach.cancel();s.procedure=raw as Settings['procedure'];s.progress=0;dirty=true;break;
      case 'condition':s.condition=raw;s.severity=Math.round((s.diseases[raw]??.35)*100);dirty=true;break;
      case 'hormone':case 'drug':s[key]=raw;dirty=true;break;
      case 'ambientC':case 'altitudeM':case 'fio2':case 'stress':
        cmd({type:'physio',set:{[key]:key==='stress'||key==='fio2'?v/100:v}});break;
    }
  }
  root.addEventListener('click',e=>{
    const b=(e.target as Element).closest<HTMLButtonElement>('button[data-act]');
    if(b&&!b.disabled)action(b.dataset.act!);
  },{signal});
  root.addEventListener('input',e=>{
    const target=e.target as HTMLInputElement;
    const id=target.dataset.bind;if(!id)return;
    if(target.type==='range'){
      if(!inRange){
        if(/^(peel|opacity|offset|azimuth|elevation|xray|tan)/.test(id))remember();
        if(id==='progress')remember([{type:'procedure',progress:s.progress,name:s.procedure},nav.relative()]);
      }
      inRange=true;
      const out=target.closest('label')?.querySelector('output');
      if(out)out.textContent=target.value+(out.dataset.unit??'');
      else target.title=target.value+'%';
    }
    input(id,target.value);
  },{signal});
  const release=()=>{if(inRange){inRange=false;dirty=true}};
  root.addEventListener('change',release,{signal});window.addEventListener('pointercancel',release,{signal});
  window.addEventListener('blur',release,{signal});
  const wake=()=>{lastMotion=performance.now();root.classList.remove('idle')};
  ctx.on('ready',wake);
  ctx.on('dive',wake);
  ctx.on('selected',wake);
  for(const evt of ['pointermove','pointerdown','keydown','wheel'])window.addEventListener(evt,wake,{signal,passive:true});
  window.addEventListener('keydown',e=>{
    const tag=(e.target as Element).tagName;
    if(e.key==='Escape'){
      if(photo)togglePhoto();
      else if(!el('results').hidden||document.activeElement===catalog.search)catalog.close();
      else if(meal.active)stopFollowing();
      else if(tour>=0)action('stopTour');
      else if(micro()?.site)action('surface');
      else if(panel)open(null);
      else if(catalog.id)catalog.choose(null);
      else if(s.tool!=='orbit')action('tool:orbit');
      else if(s.isolated)cmd({type:'isolate',ids:null});
      return;
    }
    if(tag==='INPUT'||tag==='SELECT'||e.altKey)return;
    if(e.ctrlKey||e.metaKey){if(e.key==='z'){e.preventDefault();action('undo')}return}
    if(e.key==='/'){e.preventDefault();catalog.search.focus();return}
    if(e.key===' '&&tag==='BUTTON'&&(document.activeElement as HTMLElement)?.matches(':focus-visible'))return;
    const map:Record<string,string>={' ':'pause','?':'panel:info',o:'tool:orbit',v:'tool:select',f:'focus',p:'photo',
      '1':'preset:front','2':'preset:back','3':'preset:left','[':'shallower',']':'deeper',h:'microView:histology',e:'microView:electron'};
    const a=map[e.key.toLowerCase()];
    if(a&&!e.repeat){e.preventDefault();action(a)}
  },{signal});
  const scale=el('scale'),scaleValue=scale.querySelector('span')!,line=scale.querySelector('i')!;
  const opening=document.getElementById('opening');
  let last=0,warmup=8,detached=0;
  function update(dt:number) {
    const picture=ctx.scene?.userData?.sections?.picture;
    credit.hidden=!s.section.photo||!s.section.plane||!!micro()?.site||!picture?.mesh?.visible;
    if(!credit.hidden){
      const line='Photograph · '+(picture.credit||'Visible Human Project, U.S. National Library of Medicine');
      if(line!==credit.textContent)credit.textContent=line;
    }
    meal.update(dt);
    if(s.following!==meal.active){s.following=meal.active;dirty=true}
    if(s.scoping) {
      const route=ctx.services.anatomy?.byKey(s.route);
      const camera=route&&inspect(ctx,route,s.travel);
      if(camera)nav.go(camera);
    }
    const internal=s.scoping||meal.active||!!s.section.plane||!!micro()?.site;
    // A peeled hand can still hold lunch, but it must not enter an internal view.
    ctx.scene.userData.hideMealProps=internal;
    pickup(internal||photo);
    floor(dt,internal||photo);
    nav.update(dt,s.scoping||meal.active);
    approach.update(dt);
    // Rim-only mode uses the true animated skin contour. Individual hair
    // meshes and nails would leave a second, stippled outline around it.
    const anatomy=ctx.services.anatomy;
    if(anatomy&&kneeContext&&s.isolated===kneeContext.ids){
      anatomy.state.setMany(kneeContext.outline,{opacity:outlineOpacity});
      anatomy.state.setMany(kneeContext.muscles,{opacity:.58});
    }
    if(anatomy&&s.layers.integumentary===outlineOpacity&&!s.isolated){
      accessories??=anatomy.atlas.structures
        .filter(r=>r.system==='integumentary'&&r.source==='mpfb'&&r.key!=='skin')
        .map(r=>r.id);
      anatomy.state.setMany(accessories,{opacity:0});
    }
    labelPelvis(s.layers.reproductive===1&&s.layers.skeletal===boneContext&&!s.section.plane&&
      !s.isolated&&!micro()?.site&&!s.scoping);
    const body=pose(ctx);
    if(s.destination&&body?.destination===null&&body.mode==='stand'){s.destination=undefined;s.posture='stand';dirty=true}
    const free=body?.detached??[];
    if(detached!==free.length){
      if(lifted!==undefined&&free.includes(lifted)){
        const rows=free.flatMap(id=>ctx.services.anatomy?.byId(id)??[]);
        const width=ctx.canvas.clientWidth,height=ctx.canvas.clientHeight;
        const view=liftView(rows,width,height,drawer.getBoundingClientRect().right,
          el('vitals').getBoundingClientRect().left||width);
        if(view){
          beforeLift??=nav.relative();
          nav.go(bodyView(view,body));
        }
      }else if(!free.length&&beforeLift){
        nav.go({...nav.world(beforeLift),ms:410});beforeLift=undefined;
      }
      detached=free.length;dirty=true;
    }
    lifted=undefined;
    markDestination(s.destination);
    if(arcTime>0&&!s.paused){
      arcTime-=dt*s.physiology.timeScale;
      if(arcTime<=0){arcTime=0;cmd({type:'physio',set:{timeScale:returnSpeed}})}
    }
    drawImpulse();
    if(tour===0)cardiacSignal?.(ctx.services.physio?.state);
    if(s.posture==='eat'&&ctx.services.body?.state.mode==='stand') {s.posture='stand';dirty=true}
    const redraw=dirty&&!inRange;
    if(redraw)sync();
    const now=performance.now();
    const pending=viewStatus(renderProgress(ctx)?.heldMs,!toast.hidden);
    if(preparing.hidden===pending)preparing.hidden=!pending;
    // The fallback renderer can spend tens of seconds drawing behind the
    // opening picture. Begin the idle countdown only after it is removed.
    if(opening?.isConnected||pending)lastMotion=now;
    else if(warmup>0){lastMotion=now;warmup--}
    root.classList.toggle('idle',!pending&&!panel&&guide.hidden&&catalog.card.hidden&&el('results').hidden&&
      now-lastMotion>9000&&!benchMode()&&document.activeElement!==catalog.search);
    tick(s.paused,redraw&&!!panel);
    if((!redraw&&now-last<90)||photo||root.classList.contains('idle'))return;last=now;
    const m=micro(),span=m?.site?m.scaleM:nav.scale();
    const ladder=root.querySelector<HTMLSelectElement>('[data-bind="micro-stop"]');
    if(m?.site&&ladder) {
      const i=Math.max(0,Math.round(m.depth??0)),stop=m.stops?.[i];
      if(ladder.selectedIndex!==i&&document.activeElement!==ladder)ladder.selectedIndex=i;
      const caption=el('micro-caption'),note=el('micro-note');
      if(caption.textContent!==(stop?.caption??''))caption.textContent=stop?.caption??'';
      if(note.textContent!==(m.viewNote??''))note.textContent=m.viewNote??'';
      el('micro-nav').classList.toggle('light',!!m.shown&&m.shown!=='live');
    }
    const max=span*75/ctx.canvas.clientHeight,bar=m?.site&&m.scaleBar?.();
    if(bar&&Number.isFinite(bar.px)){
      scaleValue.textContent=bar.label;line.style.width=Math.round(bar.px)+'px';
    }else if(max>0 && Number.isFinite(max)) {
      const base=10**Math.floor(Math.log10(max));
      const size=base*(max/base>=5?5:max/base>=2?2:1);
      const units=size>=1?['m',1] as const:size>=.01?['cm',100] as const:size>=.001?['mm',1000] as const:size>=1e-6?['µm',1e6] as const:['nm',1e9] as const;
      const label=Number((size*units[1]).toPrecision(2))+' '+units[0];
      if(scaleValue.textContent!==label)scaleValue.textContent=label;
      line.style.width=Math.round(size*ctx.canvas.clientHeight/span)+'px';
    }
    const phys=ctx.services.physio?.state;
    if(panel==='food'&&phys){
      const bolus=el('boluses');
      const content=phys.gut.boluses.map((b:Bolus)=>{
        const count=b.count&&b.count>1&&['mouth','pharynx','oesophagus'].includes(b.stage)?' '+b.portion+'/'+b.count:'';
        return `<div class="transit">${esc(title(b.food))}${count} · ${stages[b.stage]}<progress value="${Math.round(b.s*100)}" max="100"></progress></div>`;
      }).join('')||'<p>No food in transit.</p>';
      if(bolus.dataset.content!==content){bolus.innerHTML=content;bolus.dataset.content=content}
    }
    if(panel==='signals'&&phys)el('reflex').textContent=phys.neuro.reflexes.at(-1)?.name??'';
  }
  sync();
  return {update,dispose(){delete ctx.scene.userData.hideMealProps;abort.abort();audio.dispose();clearTimeout(timeout);credit.remove();root.replaceChildren()}};
}
