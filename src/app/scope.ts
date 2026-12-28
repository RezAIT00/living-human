import { Vector3 } from 'three/webgpu';
import type { Ctx, Services, StructureRecord } from '../core/contracts';
import type { Action } from './navigation';
import { Path } from '../physio/path';

type Line=NonNullable<ReturnType<Services['anatomy']['centerline']>>;
const paths=new WeakMap<Line,Path>();
export function channels(a?:Services['anatomy']) {
  return a?.atlas.structures.filter(r=>['airway','oesophagus','stomach','small_bowel','large_bowel'].includes(r.tissue)
    && (a.centerline(r.key)?.radii.length??0)>2)??[];
}

// Follow the atlas path by arc length. Always look in increasing flow order, including at a bend.
// These are render-space distances, not a clinical measurement of penetration.
export function followPath(line:Line,percent:number,body?:Services['body'],id?:number):Action<'camera'>|undefined {
  const pts=line.points, n=line.radii.length;
  if(n<2||pts.length!==3*n)return;
  let path=paths.get(line);
  if(!path){path=new Path(line);paths.set(line,path)}
  const total=path.length;
  if(!(total>.0001))return;
  const sample=(s:number)=>{
    const p=path.point(s);
    return new Vector3().fromArray(body?body.restToWorld(p,id):p);
  };
  const at=Math.min(.98,Math.max(.02,percent/100));
  const point=sample(at),radius=path.radius(at);
  const step=Math.min(.09,Math.max(.002,radius*.75)/total);
  const forward=sample(at+step).sub(sample(at-step));
  if(forward.lengthSq()<1e-14)return;
  const target=forward.setLength(Math.max(.002,radius)).add(point);
  return {type:'camera',position:point.toArray(),target:target.toArray(),fov:86,ms:0};
}

export function inspect(ctx:Ctx,record:StructureRecord,progress:number) {
  const line=ctx.services.anatomy?.centerline(record.key);
  return line&&followPath(line,progress,ctx.services.body,record.id);
}
