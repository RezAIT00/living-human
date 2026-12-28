import {Vector3} from 'three/webgpu';
import type {Ctx} from '../core/contracts';

// Labels track atlas landmarks while the user rotates this clinical plate.
const labels=[
  ['left_ductus_deferens','Sperm ducts',-1,-50],
  ['left_testis','Testes',-1,62],
  ['right_seminal_gland','Seminal vesicles',1,-58],
  ['prostate','Prostate',1,48],
] as const;
export function pelvicLabels(root:HTMLElement,ctx:Ctx){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.id='pelvic-labels';
  svg.setAttribute('aria-label','Pelvic anatomy');
  const entries=labels.map(([key,title,side,offset])=>{
    const group=document.createElementNS(ns,'g');
    const text=document.createElementNS(ns,'text');
    const line=document.createElementNS(ns,'path');
    const point=document.createElementNS(ns,'circle');
    point.setAttribute('r','2.5');
    text.textContent=title;
    text.setAttribute('text-anchor',side===1?'start':'end');
    group.append(line,point,text);svg.append(group);
    return {key,side,offset,group,text,line,point};
  });
  svg.style.display='none';
  root.append(svg);
  const v=new Vector3();
  return (visible:boolean)=>{
    if(!visible){if(svg.style.display!=='none')svg.style.display='none';return}
    if(svg.style.display!=='block')svg.style.display='block';
    const {camera,canvas,services}=ctx;
    const width=canvas.clientWidth,height=canvas.clientHeight;
    camera.updateMatrixWorld();
    for(const {key,side,offset,group,text,line,point} of entries){
      const r=services.anatomy?.byKey(key);
      if(!r){group.style.display='none';continue}
      const location=services.body?.restToWorld(r.centroid,r.id)??r.centroid;
      v.fromArray(location).project(camera);
      const x=Math.round((1+v.x)*width/2),y=Math.round((1-v.y)*height/2);
      if(Math.abs(v.z)>1||x<0||x>width||y<0||y>height){group.style.display='none';continue}
      group.style.display='';
      const tx=Math.max(126,Math.min(width-126,x+side*Math.min(145,width*.12)));
      const ty=Math.max(28,Math.min(height-56,y+offset));
      point.setAttribute('cx',String(x));point.setAttribute('cy',String(y));
      line.setAttribute('d',`M${x} ${y} L${tx-side*32} ${ty} H${tx-side*6}`);
      text.setAttribute('x',String(tx));text.setAttribute('y',String(ty+4));
    }
  };
}
