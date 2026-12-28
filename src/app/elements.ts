import { SYSTEMS } from '../core/contracts';

const paths:Record<string,string>={
  mark:'M3 15V9m4 10V5m4 16V3m4 16V5m4 10V9M1 12h4l2-3 3 6 4-9 2 6h6',
  systems:'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
  section:'M4 6l8-4 8 4v12l-8 4-8-4zM2 11l10 4 10-4M12 15v7M4 6l8 4 8-4M12 10v2',
  motion:'M15 5a1.7 1.7 0 1 1 0-3.4A1.7 1.7 0 1 1 15 5zM5 12l2-4 5-1 3 4 5 1M12 7l-2 7 5 2 1 6M10 14l-3 5-5-1',
  food:'M12 8c-7-5-11 1-8 8s5.5 6 8 5c2.5 1 5 2 8-5s-1-13-8-8Zm0-1q0-5 6-5-1 5-6 5Zm0 1Q11 4 8 3',
  tools:'M5 16l11-13a2.4 2.4 0 0 1 3.6 3.1L9 18M5 16l4 2q-3 4-7 3zM9 12l4 3',
  signals:'M2 13h5l3-9 4 16 3-10 2 3h3',
  tours:'M12 2a10 10 0 1 0 .01 0zM8 16l2.6-6L17 7l-3 6z',
  views:'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M7 12q5-7 10 0-5 7-10 0z',
  search:'M16.5 16.5L22 22M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0',
  close:'M6 6l12 12M18 6L6 18', plus:'M4 12h16m-8-8v16', minus:'M4 12h16',
  pause:'M8 5v14M16 5v14', play:'M7 4l12 8-12 8z',
  photo:'M2 7h5l2-3h6l2 3h5v13H2zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  mute:'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m-6 0 6-6',sound:'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8M19 5q6 7 0 14',
  undo:'M4 10h10a6 6 0 0 1 0 12h-2M9 4l-6 6 6 6',
  reset:'M3 10a9 9 0 1 1 1 7M3 4v6h6',
  eye:'M2 12q10-14 20 0-10 14-20 0zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  off:'M2 12q2-3 4-4m4-2q7-1 12 6l-3 4M3 3l18 18M2 12q6 9 13 5M9 9a4 4 0 0 0 5 5',
  select:'M4 3l16 10-8 1-4 7z',orbit:'M13 4a8 8 0 1 0 0 16M14 3l4 3-4 3M3 13c2-4 16-5 18-2s-5 4-9 4',
  info:'M12 2a10 10 0 1 0 .01 0M12 11v6m0-10v.5', next:'M8 5l7 7-7 7',
  dive:'M9 16l7-8-4-4-7 8zM8 16q7 7 11-1 2-4-2-6M4 21h16m-16-4h5',
  expand:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
};
export function icon(name:string) {
  return `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]??paths.next}"/></svg>`;
}
export const esc=(v:unknown)=>String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
export const title=(v:string)=>v.replace(/_/g,' ').replace(/^./,s=>s.toUpperCase());
export const colors=['#c59e83','#b6b3a0','#c87972','#e3d7b8','#9aafb0','#c86464','#a2b378','#dab778','#b0a3cc','#bb91af','#92b3ce','#bb946d','#caac62','#bf936a'];
export const key=(system:string)=>`<i class="key" style="background:${colors[SYSTEMS.findIndex(s=>s===system)]}"></i>`;
export const button=(id:string,label:string,glyph='',on=false)=>`<button type="button" data-act="${id}" class="${on?'chosen':''}">${glyph?icon(glyph):''}${label}</button>`;
export const tiny=(id:string,glyph:string,label:string)=>`<button class="tiny" type="button" data-act="${id}" title="${esc(label)}" aria-label="${esc(label)}">${icon(glyph)}</button>`;
export const row=(...contents:string[])=>`<div class="row">${contents.join('')}</div>`;
export const group=(label:string,content:string)=>`<section><h3>${label}</h3>${content}</section>`;
export const slider=(id:string,label:string,value:number,min:number,max:number,step:number,unit='')=>`<label class="slide"><span>${label}<output data-unit="${unit}">${Number(value.toFixed(3))}${unit}</output></span><input aria-label="${label}" data-bind="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${value}"></label>`;
export function choices(id:string,label:string,options:(string|[string,string,string?])[],current:string|number) {
  const selected=options.find(o=>typeof o!=='string'&&o[0]===String(current));
  const tooltip=(text?:string)=>text?' title="'+esc(text)+'"':'';
  return `<label class="choices">${label?`<span>${label}</span>`:''}<select data-bind="${id}" aria-label="${label||title(id)}"${tooltip(typeof selected==='object'?selected[2]:undefined)}>${options.map(item=>{
    const [k,v,hint]=typeof item==='string'?[item,title(item)]:item;
    return `<option value="${esc(k)}"${tooltip(hint)} ${k===String(current)?'selected':''}>${esc(v)}</option>`;
  }).join('')}</select></label>`;
}
export const panels={systems:'Systems',section:'Section',motion:'Motion',food:'Food',tools:'Tools',signals:'Vitals',tours:'Tours',views:'Views',micro:'Microscopy',info:'Guide & credits',timeline:'Simulation timeline'};
export type Panel = keyof typeof panels;
export const frame=()=>`
  <div class="mast plate">
    <div class="identity">${icon('mark')}<strong>Living Human</strong>${tiny('panel:info','info','Guide and credits (?)')}</div>
    <label class="search">${icon('search')}<input id="find" placeholder="Search the body" aria-label="Find a structure" autocomplete="off" spellcheck="false"><kbd>/</kbd></label>
    <div id="results" hidden></div>
    <div class="quick">${button('quick:walk','Walk','motion')}${button('quick:eat','Eat','food')}${button('quick:cut','Cut open','tools')}</div>
    <small class="begin">Drag to turn · Scroll to zoom · Click to explore</small>
  </div>
  <nav class="rail plate" aria-label="Explorer">
    ${Object.entries(panels).slice(0,8).map(([id,v])=>button('panel:'+id,v,id)).join('')}
  </nav>
  <aside id="drawer" class="plate" hidden></aside>
  <aside id="vitals" class="plate"></aside>
  <aside id="record" class="plate" hidden></aside>
  <div id="tip" hidden></div><div id="toast" role="status" hidden></div>
  <div class="plate" id="view-status" role="status" hidden>Preparing the view…</div>
  <div class="actions plate">${tiny('tool:orbit','orbit','Orbit (O)')}${tiny('tool:select','select','Select (V)')}<span class="rule"></span>${tiny('undo','undo','Undo (Ctrl Z)')}${button('reset','Make whole','reset')}</div>
  <div class="timeline plate">
    ${tiny('pause','pause','Pause or play (Space)')}<button data-act="panel:timeline" title="Open simulation timeline"><time id="elapsed">00:00:00</time></button>
    ${choices('speed','',[.1,.25,.5,1,2,5,10,30,60,300,600,1800,3600].map(x=>[String(x),x+'×']),1)}
    <span class="rule"></span>${icon('motion')}${choices('posture','',['stand','walk','run','sit','lie','reach','ragdoll'],'stand')}
  </div>
  <div class="utility plate"><div id="scale"><span></span><i></i></div>${tiny('sound','mute','Enable body sounds')}${tiny('photo','photo','Photo mode (P)')}${tiny('fullscreen','expand','Toggle full screen')}</div>
  <div id="guide" class="plate" hidden></div>
`;
