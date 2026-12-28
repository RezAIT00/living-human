import {MathUtils,Plane,Raycaster,Vector2,Vector3,type PerspectiveCamera} from 'three/webgpu';
import type {BodyState,Command,Ctx} from '../core/contracts';

export type Point=[number,number,number];
export type Journey=Extract<Command,{type:'motion'}>;
export type Pose=BodyState;
export type Hand=Extract<Command,{type:'grab'}>;
export type Cut=Extract<Command,{type:'incise'}>;
export const pose=(ctx:Ctx)=>ctx.services.body?.state;

const up=new Vector3(0,1,0);
const floor=new Plane(up,0);
const ray=new Raycaster(),pointer=new Vector2(),at=new Vector3();
const zero:Point=[0,0,0];
export const origin=(s?:Pose):Point=>s?.origin??zero;

export function floorPoint(camera:PerspectiveCamera,x:number,y:number,from:Point):Point|undefined{
  // x and y are normalised within the actual canvas, including embedded benches.
  camera.updateMatrixWorld();
  ray.setFromCamera(pointer.set(x*2-1,1-y*2),camera);
  if(!ray.ray.intersectPlane(floor,at))return;
  const dist=Math.hypot(at.x-from[0],at.z-from[2]);
  if(dist<.08||dist>12)return;
  return [at.x,0,at.z];
}

// Convert presets from the neutral body frame. User cameras use world coordinates.
export function bodyView(c:Extract<Command,{type:'camera'}>,s?:Pose){
  const o=origin(s),angle=MathUtils.degToRad(s?.heading??0);
  const toWorld=(p:Point):Point=>[
    p[0]*Math.cos(angle)+p[2]*Math.sin(angle)+o[0],p[1]+o[1],
    p[2]*Math.cos(angle)-p[0]*Math.sin(angle)+o[2],
  ];
  return {...c,target:toWorld(c.target),position:toWorld(c.position)};
}

export function destinationMarker(root:HTMLElement,ctx:Ctx){
  const mark=document.createElement('div');
  mark.id='destination';mark.hidden=true;mark.setAttribute('aria-hidden','true');
  root.append(mark);
  const point=new Vector3();
  return (goal?:Point)=>{
    mark.hidden=true;
    if(!goal||ctx.services.micro?.site)return;
    ctx.camera.updateMatrixWorld();
    point.fromArray(goal).project(ctx.camera);
    if(Math.abs(point.x)>1||Math.abs(point.y)>1||Math.abs(point.z)>1)return;
    mark.hidden=false;
    mark.style.left=(1+point.x)*50+'%';
    mark.style.top=(1-point.y)*50+'%';
  };
}
