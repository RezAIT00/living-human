import {MathUtils,Matrix4,Vector3} from 'three/webgpu';
import type {BodyState,Command,Ctx} from '../core/contracts';
import type {navigation} from './navigation';

type Camera=Extract<Command,{type:'camera'}>;
type Navigation=ReturnType<typeof navigation>;
type Sample=[string,number,number,number,number];
const landmarks:Sample[]=[['head',0,1.605,0,.13],['pelvis',0,.85,0,.2],['T6',0,1.27,0,.23]];
for(const [suffix,side] of [['L',1],['R',-1]] as const){
  landmarks.push(['upperarm_'+suffix,.196*side,1.33,0,.085],['forearm_'+suffix,.24*side,1.09,0,.082],
    ['hand_'+suffix,.29*side,.732,.01,.108],['shin_'+suffix,.105*side,.45,0,.094],
    ['foot_'+suffix,.107*side,.073,-.037,.083],['toes_'+suffix,.112*side,.033,.149,.077]);
}

// Use the moving skeleton for both falls and voluntary changes in posture.
// Fit landmark spheres into the free part of the window. Keep depth in the
// projection so a bent knee or an arm reaching towards the viewer still fits.
export function groundFrame(body:BodyState,bones:string[],width:number,height:number,left:number,right=width):Camera|undefined{
  if(!width||!height||!bones?.length)return;
  const a=MathUtils.degToRad(body.heading??0);
  const normal=new Vector3(1,.59,.16).normalize().applyAxisAngle(new Vector3(0,1,0),a);
  const across=new Vector3(normal.z,0,-normal.x).normalize();
  const up=new Vector3().crossVectors(normal,across);
  const points:{x:number;y:number;z:number;r:number;head:boolean}[]=[];
  const p=new Vector3(),m=new Matrix4();
  for(const [bone,x,y,z,r] of landmarks){
    const index=bones.indexOf(bone);
    if(index<0||body.boneMatrices.length<16*(index+1))continue;
    m.fromArray(body.boneMatrices,16*index);
    if(!m.elements[15])continue;
    p.set(x,y,z).applyMatrix4(m);
    points.push({x:p.dot(across),y:p.dot(up),z:p.dot(normal),r,head:bone==='head'});
  }
  if(points.length<3)return;
  const aspect=width/height,fov=30,tan=Math.tan(MathUtils.degToRad(fov/2));
  const boundary=Math.min(left+18,width*.54);
  const l=(2*boundary/width-1)*aspect*tan,r=(1-2*24/width)*aspect*tan;
  // The head will rise past the monitor on the way to standing. Reserve
  // clearance throughout recovery so the camera never has to jump aside.
  // A resting figure, arms and feet can still extend below the monitor.
  const clear=Math.max(width*.72,Math.min(width-24,right-30));
  const headRight=body.mode==='lie'?r:(2*clear/width-1)*aspect*tan;
  const top=.50*tan,bottom=-.72*tan;
  // Every pair of points imposes a minimum distance along the viewing axis.
  // A one-dimensional bisection also covers windows too narrow for a fixed zoom.
  let lo=Math.max(...points.map(q=>q.z+q.r))+.35,hi=lo+24;
  let x1=0,x2=0,y1=0,y2=0;
  function fit(z:number){
    x1=y1=-Infinity;x2=y2=Infinity;
    for(const q of points){
      const d=z-q.z;
      x1=Math.max(x1,q.x+q.r-(q.head?headRight:r)*d);x2=Math.min(x2,q.x-q.r-l*d);
      y1=Math.max(y1,q.y+q.r-top*d);y2=Math.min(y2,q.y-q.r-bottom*d);
    }
    return x1<=x2&&y1<=y2;
  }
  for(let i=0;i<15;i++){const z=(lo+hi)/2;if(fit(z))hi=z;else lo=z}
  fit(hi+.12);
  const mid=points.reduce((sum,v)=>sum+v.z,0)/points.length;
  const target=across.multiplyScalar((x1+x2)/2).addScaledVector(up,(y1+y2)/2).addScaledVector(normal,mid);
  return {type:'camera',position:target.clone().addScaledVector(normal,hi+.12-mid).toArray(),
    target:target.toArray(),fov,ms:0};
}

// A previous close-up cannot contain a standing person. Return to a full
// figure in body-local coordinates, centred between the drawer and monitor.
export function standingFrame(heading:number,width:number,height:number,left:number):Camera{
  const a=MathUtils.degToRad(heading),sin=Math.sin(a),cos=Math.cos(a);
  const inset=left>100?Math.max(0,Math.min(left,width*.54)-Math.min(width*.22,265)):0;
  const span=Math.max(2.08,.86*height/Math.max(1,width-inset));
  const shift=-.5*inset*span/Math.max(1,height);
  const d=span/(2*Math.tan(MathUtils.degToRad(15)));
  return {type:'camera',target:[shift*cos,.848,-shift*sin],
    position:[shift*cos+d*sin,.91,d*cos-shift*sin],fov:30,ms:460};
}

export function followFloor(ctx:Ctx,nav:Navigation,signal:AbortSignal,left:()=>number,right=()=>ctx.canvas.clientWidth){
  let armed=false,tracking=false,settled=false,elapsed=0,pushed=false,pointer=false;
  function cancel(){armed=tracking=settled=false}
  function arm(push:boolean){
    if(pointer||ctx.services.micro?.site)return;
    armed=true;elapsed=0;pushed=push;
  }
  ctx.onCmd('motion',c=>{
    if(c.mode==='lie'||c.mode==='ragdoll')arm(false);
    else if(!tracking)cancel();
  });
  ctx.onCmd('push',()=>arm(true));
  for(const k of ['preset','camera','focus','reset','dive','section','procedure','joint'] as const)ctx.onCmd(k,cancel);
  const canvas=ctx.canvas;
  canvas.addEventListener('pointerdown',()=>{pointer=true;cancel()},{signal});
  for(const e of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(e,()=>{pointer=false},{signal});
  canvas.addEventListener('wheel',cancel,{signal,passive:true});
  return (dt:number,blocked:boolean)=>{
    if(!armed||!dt)return;
    if(blocked){cancel();return}
    const state=ctx.services.body?.state,bones=ctx.services.anatomy?.atlas.rig.bones;
    if(!state||!bones)return;
    elapsed+=dt;
    const falling=state.mode==='ragdoll'||state.mode==='lie';
    if(!tracking){
      if(!falling&&pushed&&state.com[1]>.65){if(elapsed>1.3)cancel();return}
      if(!falling&&state.com[1]>.68){cancel();return}
      tracking=true;
    }
    if(!falling&&state.com[1]>.71){
      cancel();
      nav.go(nav.world(standingFrame(state.heading??0,canvas.clientWidth,canvas.clientHeight,left())));
      return;
    }
    const frame=groundFrame(state,bones,canvas.clientWidth,canvas.clientHeight,left(),right());
    if(!frame)return;
    // Ending the tween re-enables hover picking. Ignore millimetres of sway
    // once at rest, but track a fresh push or a change in the viewport.
    const view=nav.snap(),limit=settled ? .007 : .002;
    if(frame.position.every((p,i)=>Math.abs(p-view.position[i])<limit)&&
       frame.target.every((p,i)=>Math.abs(p-view.target[i])<limit)&&
       Math.abs((view.fov??30)-30)<.02){
      if(!settled)nav.go(frame);
      settled=true;
      return;
    }
    settled=false;
    // The navigation tween uses cubic smoothstep. A square-root step makes
    // the response approximately independent of the display refresh rate.
    const step=Math.min(1,Math.sqrt(4*dt));
    nav.go({...frame,ms:1000*dt/step});
  };
}
