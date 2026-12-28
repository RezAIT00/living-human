import { MathUtils, Spherical, Vector3 } from 'three/webgpu';
import type { Command, Ctx, MicroSiteId, Services, StructureRecord } from '../core/contracts';
import {bodyView,floorPoint,origin,pose,type Hand,type Cut} from './locomotion';

export type Action<T extends Command['type']> = Extract<Command,{type:T}>;
type Point = [number,number,number];
type Camera = Action<'camera'>;
type Hit = NonNullable<Awaited<ReturnType<Services['render']['pick']>>>;
type CameraTuple = [Point,Point,number];
export type Micro = Services['micro'] & {
  active?:boolean; depth?:number; stops?:{title:string;caption:string;scale?:string}[];
  shown?:string;viewNote?:string;scaleBar?():{label:string;px:number};
  sites?:{id:MicroSiteId;title:string;blurb:string}[];
  siteFor?(r:StructureRecord):MicroSiteId|undefined;
}
// Centre the scalp-to-sole span, keeping the feet just above playback.
const full:CameraTuple=[[0,.905,3.73],[0,.846,0],30];
const moving:CameraTuple=[[0,.905,4.16],[0,.846,0],30];
const presets:Record<string,CameraTuple>={
  full,front:full,moving,back:[[0,.905,-3.73],[0,.846,0],30],
  left:[[3.73,.905,0],[0,.846,0],30],right:[[-3.73,.905,0],[0,.846,0],30],
  stride:[[3.36,.86,1.75],[0,.796,0],30],
  floor:[[2.16,2.58,4.32],[0,.56,0],34],
  pickup:[[-.84,1.52,1.46],[-.155,1.30,.15],38],
  bite:[[-.46,1.534,.819],[-.055,1.461,.075],33],
  chest:[[.055,1.312,.89],[0,1.302,.065],30],
  face:[[.015,1.59,.89],[0,1.567,.04],22.5],eye:[[.032,1.592,.144],[.0313,1.5912,.0734],29],
  hand:[[.32,.76,.49],[.296,.77,.01],29],thorax:[[0,1.28,1.02],[0,1.28,0],31],
  heart:[[.085,1.3,.47],[.028,1.285,.025],29],abdomen:[[0,1.03,.935],[0,1.03,0],32],
  head:[[0,1.586,.83],[0,1.559,.015],27],neck:[[0,1.48,.57],[0,1.46,0],27],
  arm:[[.24,1.11,1.42],[.23,1.11,0],33],leg:[[.1,.54,1.97],[.1,.54,0],32],
  pelvis:[[0,.88,.85],[0,.88,0],30],
  sidechest:[[.59,1.33,.64],[.079,1.266,.06],29],
  crown:[[.262,1.929,.25],[.022,1.633,-.004],32],
  openchest:[[.10,1.47,.62],[0,1.285,.07],28],
  // Keep the lower edges above the playback controls as the wall and flap turn.
  openabdomen:[[.18,1.275,.8],[0,1.065,.08],28],
  opencrown:[[.519,2.01,.135],[.05,1.636,-.03],24],
  calf:[[.335,.27,.789],[.105,.247,.001],29],
  trunk:[[0,1.17,1.28],[0,1.17,.125],30],
};

const procedurePresets:Record<Action<'procedure'>['name'],string>={
  sternotomy:'chest',laparotomy:'abdomen',thoracotomy:'sidechest',
  craniotomy:'crown',fasciotomy:'calf',y_incision:'trunk',
};
export function procedureCamera(name:Action<'procedure'>['name'],progress:number){
  const key=procedurePresets[name];
  return progress>.7&&presets['open'+key]?'open'+key:key;
}
export function preset(name:string,ms:number):Camera|undefined {
  const p=presets[name.toLowerCase()];
  if(p) return {type:'camera',position:p[0],target:p[1],fov:p[2],ms};
}

interface Hooks {
  send:(c:Command)=>void;
  choose:(id:number|null)=>void;
  notice:(text:string)=>void;
  find:(id:number)=>StructureRecord|undefined;
  depth:()=>number;
  deepening:()=>boolean;
  remove:()=>boolean;
  travel:()=>boolean;
  walkTo:(p:Point)=>void;
  probe:(hit:Hit)=>void;
  scope:(id:number)=>void;
}
export function navigation(ctx:Ctx,hooks:Hooks,signal:AbortSignal) {
  const {camera,canvas}=ctx;
  const normalNear=camera.near;
  const pivot=new Vector3(...full[1]);
  const anchor=new Vector3(...origin(pose(ctx))),delta=new Vector3();
  let section=false;
  let tool:Action<'tool'>['tool']='orbit';
  let tween:((dt:number)=>boolean)|null=null;
  let hoverEpoch=0,hovering=false;
  function clearHover(){
    hoverEpoch++;
    if(hovering){ctx.emit('hover',{id:null});hovering=false}
  }
  for(const type of ['motion','dive','tool','peel','section','procedure','reset'] as const)ctx.onCmd(type,clearHover);
  const micro=()=>{const m=ctx.services.micro as Micro|undefined;return !!(m?.active??m?.site)};
  const scale=()=>2*camera.position.distanceTo(pivot)*Math.tan(MathUtils.degToRad(camera.fov*.5));
  const spherical=()=>new Spherical().setFromVector3(camera.position.clone().sub(pivot));
  const orient=(s:Spherical)=>{
    camera.position.setFromSpherical(s.makeSafe()).add(pivot);
    camera.lookAt(pivot);
  };
  const snap=():Camera=>({type:'camera',position:camera.position.toArray(),target:pivot.toArray(),fov:camera.fov,ms:0});
  const relative=():Camera=>({...snap(),target:pivot.clone().sub(anchor).toArray(),position:camera.position.clone().sub(anchor).toArray()});
  const world=(c:Camera):Camera=>({...c,position:new Vector3(...c.position).add(anchor).toArray(),
    target:new Vector3(...c.target).add(anchor).toArray()});
  function go(c:Camera) {
    if(micro())return;
    clearHover();
    const start=pivot.clone(),end=new Vector3(...c.target),offset=new Vector3(...c.position).sub(end);
    if(offset.lengthSq()<1e-14)return;
    const from=spherical(),to=new Spherical().setFromVector3(offset), f0=camera.fov, f1=c.fov??f0;
    const angle=MathUtils.euclideanModulo(to.theta-from.theta+Math.PI,2*Math.PI)-Math.PI;
    const base=anchor.clone();
    let t=0;
    tween=dt=>{
      t=c.ms?Math.min(1,t+1000*dt/c.ms):1;
      const a=t*t*(3-2*t);
      pivot.lerpVectors(start,end,a).add(anchor).sub(base);
      orient(new Spherical(from.radius*(to.radius/from.radius)**a,MathUtils.lerp(from.phi,to.phi,a),from.theta+angle*a));
      camera.fov=MathUtils.lerp(f0,f1,a);
      camera.near=Math.min(normalNear,Math.max(.0001,camera.position.distanceTo(pivot)*.025));
      camera.updateProjectionMatrix();
      if(t===1) {camera.position.copy(pivot).add(offset);camera.lookAt(pivot)}
      return t===1;
    };
    if(tween(0))tween=null;
  }
  go(preset('front',0)!);
  ctx.onCmd('camera',go);
  ctx.onCmd('preset',({name})=>{const c=preset(name,450);if(c)go(bodyView(c,section?undefined:pose(ctx)))});
  ctx.onCmd('section',({plane})=>{
    // The physical section and registered photographs have a fixed world frame.
    // The body moves into that frame while the cut camera holds its position.
    if(!section&&plane){
      pivot.sub(anchor);camera.position.sub(anchor);anchor.set(0,0,0);tween=null;
    }
    section=!!plane;
  });
  ctx.onCmd('reset',()=>{tool='orbit';canvas.style.cursor='grab';section=false;anchor.set(0,0,0);go(preset('front',300)!)});
  ctx.onCmd('focus',c=>{
    const r=c.id?hooks.find(c.id):undefined;
    if(!r) {const q=preset(c.region??'front',c.ms??500);if(q)go(bodyView(q,pose(ctx)));return;}
    if(r.key==='skin'){go(bodyView(preset('front',c.ms??500)!,pose(ctx)));return;}
    const b=r.bbox;
    const span=Math.max(b[3]-b[0],b[4]-b[1],b[5]-b[2],.025);
    const target=ctx.services.body?.restToWorld(r.centroid,r.id)??r.centroid;
    const pos=camera.position.clone().sub(pivot).setLength(span*2.6).add(new Vector3(...target));
    go({type:'camera',position:pos.toArray(),target,fov:30,ms:c.ms??500});
  });
  ctx.onCmd('tool',c=>{tool=c.tool;canvas.style.cursor=tool==='orbit'?'grab':tool==='select'?'default':'crosshair'});
  ctx.on('dive',()=>{tween=null});

  function pan(dx:number,dy:number) {
    const step=scale()/canvas.clientHeight;
    const delta=new Vector3(-dx*step,dy*step,0).applyQuaternion(camera.quaternion);
    pivot.add(delta);camera.position.add(delta);
  }
  function zoom(ratio:number) {
    clearHover();tween=null;
    const o=spherical();o.radius=MathUtils.clamp(o.radius*ratio,.016,18);orient(o);
  }
  async function pick(x:number,y:number) {
    try {
      const hit=await ctx.services.render?.pick(x,y)??null;
      // Studio furniture and food have no anatomical identity.
      return hit?.id ? hit : null;
    }
    catch {return null;}
  }
  const pointers=new Map<number, [number,number]>();
  let lastHover=0,hoverBusy=false, moved=false,dragging=false, start=[0,0], panMode=false;
  let path:Point[]=[],target:number|undefined,grab=0, lastPick=0, seq=Promise.resolve(), forceDistance=0;
  const rest=(h:Hit)=>{
    const body=ctx.services.body;
    return body?.worldToRest?.(h.point,h.id)??h.point;
  };
  function press(h:Hit|null,method:typeof tool) {
    const wound=ctx.services.body?.wounds.at(-1);
    if(!h&&method!=='retractor'&&method!=='suture'){if(method==='orbit'||method==='select')hooks.choose(null);return}
    switch(method) {
      case 'scalpel':case 'saw':
        if(h){
          const r=hooks.find(h.id);
          if(r&&r.tissue!=='skin'&&r.system!=='integumentary')target=h.id;
          path.push(rest(h));
        }
        break;
      case 'forceps':
        if(!h) break;
        if(hooks.remove()){
          const state=pose(ctx);
          if(!state?.movable?.includes(h.id)&&!state?.detached?.includes(h.id)){
            const record=hooks.find(h.id);
            hooks.notice(record?.region==='head'||record?.key==='brain'
              ?'Lift the cut skull flap. The brain stays in place.'
              :'Try the exposed heart, lung, liver, stomach or a piece of cut bone.');
            break;
          }
          const lift:Hand={type:'grab',id:h.id,to:null,at:h.point,
            action:state?.detached?.includes(h.id)?'replace':'detach'};
          hooks.send(lift);break;
        }
        grab=h.id;forceDistance=camera.position.distanceTo(new Vector3(...h.point));
        ctx.cmd({type:'grab',id:grab,to:h.point,at:h.point});
        break;
      case 'retractor':case 'suture':
        if(!wound) hooks.notice('Select an open wound first.');
        else hooks.send(method==='retractor'?{type:'retract',wound:wound.id,open:wound.open>.4?0:.9}:{type:'suture',wound:wound.id});
        break;
      case 'clamp': {
        const id=wound?.vessels.includes(h!.id)?h!.id:wound?.vessels[0]??h!.id;
        hooks.send({type:'clamp',vessel:id,on:true});break;
      }
      case 'hammer':hooks.send({type:'stimulus',kind:'knee_jerk',intensity:.95,at:h!.point});break;
      case 'probe':case 'stethoscope':hooks.probe(h!);break;
      case 'endoscope':hooks.scope(h!.id);break;
      default:hooks.choose(h!.id);
    }
  }
  function enqueue(task:()=>Promise<void>) {
    seq=seq.then(task).catch(e=>ctx.emit('error',{module:'app',message:String(e)}));
  }
  canvas.addEventListener('contextmenu',e=>e.preventDefault(),{signal});
  canvas.addEventListener('wheel',e=>{
    if(micro())return;e.preventDefault();zoom(Math.exp(MathUtils.clamp(e.deltaY*(e.deltaMode===1?.035:.0011),-.62,.62)));
  },{passive:false,signal});
  canvas.addEventListener('pointerdown',e=>{
    if(micro())return;
    clearHover();
    if(e.isTrusted)canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,[e.clientX,e.clientY]);
    if(pointers.size>1){moved=true;return}
    tween=null;start=[e.clientX,e.clientY];dragging=true;moved=false;
    panMode=e.button!==0||e.shiftKey;
    const method=tool;
    if(method!=='orbit' && method!=='select'&&!panMode) enqueue(async()=>{
      path=[];target=undefined;press(await pick(e.clientX,e.clientY),method);
    });
  },{signal});
  canvas.addEventListener('pointermove',e=>{
    if(micro())return;
    const x=e.clientX,y=e.clientY, now=performance.now();
    if(!dragging) {
      if(!hoverBusy&&!tween&&!hooks.travel()&&now-lastHover>105&&ctx.services.render){
        const token=hoverEpoch;
        lastHover=now;hoverBusy=true;
        void pick(x,y).then(h=>{
          hoverBusy=false;
          if(!dragging&&token===hoverEpoch){
            hovering=!!h;
            ctx.emit('hover',{id:h?.id??null,point:h?.point});
          }
        });
      }
      return;
    }
    const old=pointers.get(e.pointerId);if(!old)return;
    pointers.set(e.pointerId,[x,y]);
    if(pointers.size>1) {
      const [ox,oy]=[...pointers].find(([id])=>id!==e.pointerId)![1];
      zoom(Math.hypot(old[0]-ox,old[1]-oy)/Math.max(1,Math.hypot(x-ox,y-oy)));
      pan((x-old[0])*.5,(y-old[1])*.5);return;
    }
    const dx=x-old[0],dy=y-old[1];
    moved ||= Math.hypot(x-start[0],y-start[1])>3;
    if(!moved)return;
    if(panMode)pan(dx,dy);
    else if(tool==='orbit'||tool==='select'){
      const s=spherical();s.theta-=dx*.006;s.phi=MathUtils.clamp(s.phi-dy*.006,.001,Math.PI-.001);orient(s);
    } else if((tool==='scalpel'||tool==='saw')&&now-lastPick>28) {
      lastPick=now;enqueue(async()=>{const h=await pick(x,y);if(h)path.push(rest(h))});
    } else if(tool==='forceps'&&grab) {
      const to=new Vector3(2*x/canvas.clientWidth-1,1-2*y/canvas.clientHeight,.5).unproject(camera)
        .sub(camera.position).setLength(forceDistance).add(camera.position);
      ctx.cmd({type:'grab',id:grab,to:to.toArray()});
    }
  },{signal});
  const release=(e:PointerEvent)=>{
    if(!pointers.delete(e.pointerId)||pointers.size)return;
    dragging=false;
    const method=tool;
    if(panMode)return;
    const click=!moved, cancelled=e.type==='pointercancel';
    enqueue(async()=>{
      if(grab){ctx.cmd({type:'grab',id:grab,to:null});grab=0}
      if(cancelled)return;
      if(method==='scalpel'||method==='saw') {
        const h=await pick(e.clientX,e.clientY);if(h)path.push(rest(h));
        if(path.length>1&&path.some(p=>Math.hypot(...p.map((x,i)=>x-path[0][i]))>.001)){
          const cut:Cut={type:'incise',path,depthM:hooks.depth()};
          if(hooks.deepening())cut.wound=ctx.services.body?.wounds.at(-1)?.id;
          if(target!==undefined)cut.target=target;
          hooks.send(cut);
        }
        else hooks.notice('Drag across the surface to make a cut.');
        path=[];
      } else if(click&&method==='orbit'&&hooks.travel()){
        const box=canvas.getBoundingClientRect();
        const point=floorPoint(camera,(e.clientX-box.left)/box.width,(e.clientY-box.top)/box.height,origin(pose(ctx)));
        if(point)hooks.walkTo(point);
        else hooks.notice('Choose a place on the floor within 12 m of the feet.');
      } else if(click && (method==='orbit'||method==='select')) press(await pick(e.clientX,e.clientY),method);
    });
  };
  canvas.addEventListener('pointerup',release,{signal});
  canvas.addEventListener('pointercancel',release,{signal});
  canvas.addEventListener('pointerleave',clearHover,{signal});
  return {snap,relative,world,scale,zoom,go,update(dt:number,worldCamera=false){
    if(micro())return;
    if(hovering&&performance.now()-lastHover>1900)clearHover();
    const at=origin(section?undefined:pose(ctx));
    delta.fromArray(at).sub(anchor);
    if(delta.lengthSq()){
      if(!worldCamera){pivot.add(delta);camera.position.add(delta)}
      anchor.fromArray(at);
    }
    if(tween?.(dt))tween=null;
    // A foot moving towards the front camera can otherwise disappear behind
    // playback. Only adapt an untouched front view. Keep a user's orbit or zoom.
    if(!tween&&!section&&!worldCamera&&camera.fov===30){
      const mode=pose(ctx)?.mode,walking=mode==='walk'||mode==='run';
      const z=(walking?full:moving)[0][2];
      if(Math.abs(camera.position.z-anchor.z-z)<.0001&&Math.abs(camera.position.x-anchor.x)<.0001&&
        Math.abs(camera.position.y-anchor.y-full[0][1])<.0001&&Math.abs(pivot.y-anchor.y-full[1][1])<.0001)
        go(world(preset(walking?'moving':'front',320)!));
    }
  }};
}
