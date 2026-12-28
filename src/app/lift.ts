import type {Command,StructureRecord} from '../core/contracts';

type Camera=Extract<Command,{type:'camera'}>;
type Bounds=Pick<StructureRecord,'bbox'>;

// The body parks a lifted organ in front of and lateral to its attachment.
// Frame an inspection area around both the opening and the supported organ.
// The actual position, collision response and return belong to the body module.
export function liftView(rows:Bounds[],width:number,height:number,left:number,right:number):Camera|undefined{
  if(!rows.length||width<=0||height<=0)return;
  const lo=Math.min(...rows.map(r=>r.bbox[0])),hi=Math.max(...rows.map(r=>r.bbox[3]));
  const base=Math.min(...rows.map(r=>r.bbox[1])),top=Math.max(...rows.map(r=>r.bbox[4]));
  const reach=.16+(hi-lo)*.25;
  const x0=Math.min(-.066,lo-(lo+hi<0?reach:0));
  const x1=Math.max(.066,hi+(lo+hi>=0?reach:0));
  const fov=32,scale=2*Math.tan(fov*Math.PI/360);
  const room=Math.max(width*.35,right-left-42);
  const extent=Math.max(.45,top-base+.2,(x1-x0)*height/room);
  const z=.38+extent/scale;
  const x=(x0+x1)*.5-(left+right-width)*.5*(z-.21)*scale/height;
  const y=(base+top)*.5;
  return {type:'camera',target:[x,y,.14],position:[x,y,z],fov,ms:440};
}
