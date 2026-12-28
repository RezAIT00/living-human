
import type { Ctx, MicroSiteId, StructureFacts, StructureRecord } from '../core/contracts';
import { button,esc,key,row,tiny,title } from './elements';
import type { Micro } from './navigation';
import {matchPlain,plain,systems} from './glossary';

const links:Partial<Record<StructureRecord['tissue'],MicroSiteId>>={
  skin:'skin',hair:'hair_follicle',muscle:'skeletal_muscle',myocardium:'cardiac_muscle',
  nerve:'nerve',lung:'alveolus',liver:'liver_lobule',pancreas:'islet',small_bowel:'villus',
  kidney_cortex:'nephron',kidney_medulla:'nephron',bone_cortical:'compact_bone',
  vein:'blood_vessel',artery:'blood_vessel',stomach:'gastric_pit',cartilage:'cartilage'
};

export function catalogue(ctx:Ctx,root:HTMLElement,notice:(text:string)=>void,signal:AbortSignal) {
  const search=root.querySelector<HTMLInputElement>('#find')!,results=root.querySelector<HTMLElement>('#results')!;
  const tip=root.querySelector<HTMLElement>('#tip')!,card=root.querySelector<HTMLElement>('#record')!;
  let selected:number|null=null;
  const find=(id:number)=>ctx.services.anatomy?.byId(id);
  function microFor(r:StructureRecord,f?:StructureFacts){
    const m=ctx.services.micro as Micro|undefined;
    const site=m?.siteFor?m.siteFor(r):f?.micro??links[r.tissue];
    return m?.sites?.some(s=>s.id===site)?site:undefined;
  }
  let lastHovered=0,point=[0,0];
  window.addEventListener('pointermove',e=>{
    point=[e.clientX,e.clientY];
    if(e.target!==ctx.canvas){tip.hidden=true;return}
    tip.style.transform=`translate(${Math.max(5,Math.min(innerWidth-tip.offsetWidth-10,point[0]+16))}px,${Math.min(innerHeight-45,point[1]+18)}px)`;
  },{signal});
  ctx.on('hover',({id})=>{
    const r=id&&find(id);
    tip.hidden=!r;
    if(!r)return;
    if(lastHovered!==id) {const alias=plain(r.key);tip.textContent=alias?alias+' · '+r.name:r.name;lastHovered=id!}
  });
  function show(id:number|null) {
    const r=id?find(id):undefined;
    selected=id;card.hidden=!r;
    if(!r)return;
    const f=ctx.services.anatomy?.facts(r.key),site=microFor(r,f);
    const alias=plain(r.key),overview=f?.summary.startsWith('Tissue overview.');
    const clinical=(label:string,v?:string)=>v?`<p><b>${label}</b> ${esc(v)}</p>`:'';
    const relations=(ids?:string[])=>ids?.map(k=>ctx.services.anatomy?.byKey(k)?.name??title(k)).join(', ');
    const source=f?.sources.map(x=>/^https?:\/\//.test(x)?`<a href="${esc(x)}" target="_blank" rel="noopener noreferrer">${esc(new URL(x).hostname)}</a>`:esc(x)).join(' · ');
    card.innerHTML=`<header>${key(r.system)}<h2>${systems[r.system]}</h2>${tiny('deselect','close','Close structure card')}</header>
      <div class="scroll record-body"><small>${esc(r.path.join('  ›  ')||r.region)}</small>
      <h1>${esc(alias??r.name)}</h1>${alias?`<strong>${esc(r.name)}</strong> `:''}${r.latin&&r.latin!==r.name?`<em>${esc(r.latin)}</em>`:''}
      ${overview?'<p class="overview">General tissue overview. This entry covers the tissue type only.</p>':''}
      <p>${esc(f?.summary.replace(/^Tissue overview\. /,'')??title(r.tissue)+' · '+title(r.region))}</p>
      ${clinical('Function',f?.function)}${clinical('Origin',f?.origin)}${clinical('Insertion',f?.insertion)}${clinical('Action',f?.action)}
      ${clinical('Blood supply',relations(f?.bloodSupply))}${clinical('Draining veins',relations(f?.venousDrainage))}
      ${clinical('Nerve supply',relations(f?.innervation))}${clinical('Clinical note',f?.clinical)}
      <div class="territory" data-bed="${esc(r.key)}" hidden></div>
      ${row(button('focus','Focus','views'),button('isolate','Show only'),button('hide','Hide'))}
      ${site?row(button('dive:'+site,'Zoom in · '+title(site),'dive',true)):'<small class="source">No microscopic view is available for this structure.</small>'}
      <small class="source">${title(r.provenance)} · ${esc(r.source)} · ${esc(r.licence)}<br>${r.ta2?'TA2 '+esc(r.ta2)+' ':''}${esc(r.fma??'')}${source?'<br>'+source:''}</small></div>`;
  }
  function choose(id:number|null) {
    ctx.cmd({type:'select',id});
    if(!ctx.services.anatomy)show(id);
  }
  ctx.on('selected',({id})=>show(id));
  ctx.onCmd('select',({id})=>{if(!ctx.services.anatomy)show(id)});
  ctx.onCmd('reset',()=>show(null));
  function close() {results.hidden=true;search.value='';search.blur()}
  function lookup() {
    const q=search.value.trim().toLowerCase().replace(/_/g,' ');
    const atlas=ctx.services.anatomy?.atlas.structures??[];
    const matches=q?(ctx.services.anatomy?.search(q,50)??[]):[];
    const ids=[...new Set([...matches.filter(r=>r.name.toLowerCase()===q),...matchPlain(atlas,q),...matches])].slice(0,50);
    results.hidden=!q;
    results.innerHTML=ids.map(r=>`<button data-act="result:${r.id}">${key(r.system)}<span>${esc(plain(r.key)??r.name)}<small>${esc(plain(r.key)?r.name:r.latin??title(r.system))}</small></span></button>`).join('')||
      `<p>${!ctx.services.anatomy?'Waiting for the anatomy catalogue…':'No matching structures.'}</p>`;
  }
  search.addEventListener('input',lookup,{signal});
  const navigate=(e:KeyboardEvent)=>{
    if(results.hidden)return;
    const entries=Array.from(results.querySelectorAll('button'));
    if(!entries.length)return;
    const i=entries.indexOf(document.activeElement as HTMLButtonElement);
    if(e.key==='ArrowDown'||e.key==='ArrowUp') {
      e.preventDefault();entries[(i+(e.key==='ArrowDown'?1:-1)+entries.length)%entries.length]?.focus();
    } else if(e.key==='Enter'&&i<0){e.preventDefault();entries[0].click()}
  };
  root.querySelector<HTMLElement>('.mast')!.addEventListener('keydown',navigate,{signal});
  window.addEventListener('pointerdown',e=>{if(!(e.target as Element).closest('.mast'))close()},{signal});
  return {find,show,choose,close,search,card,rows:()=>ctx.services.anatomy?.atlas.structures??[],
    result(id:number){
      close();
      const r=find(id);if(!r){notice('This structure is still loading.');return}
      ctx.cmd({type:'hide',ids:[id],hidden:false});
      if(!ctx.services.anatomy?.state.get(id).opacity)ctx.cmd({type:'isolate',ids:[id]});
      choose(id);ctx.cmd({type:'focus',id});
    },
    get id(){return selected}};
}
