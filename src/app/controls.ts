
import {systems,slices,hormoneNames} from './glossary';
import { SYSTEMS, type Ctx, type SystemId, type Command } from '../core/contracts';
import type { Action, Micro } from './navigation';
import { channels } from './scope';
import { systemNote } from './system-view';
import { pose,type Point } from './locomotion';
import { foods,nutrients } from '../physio/foods';
import { conditions,drugs } from '../physio/inputs';
import { button, choices, esc, group, icon, key, row, slider, tiny, title, type Panel } from './elements';
import { chart, display, readout, timeText, flowTable } from './monitor';

export const planes={ axial:[0,1.74,1.296], coronal:[-.16,.16,.005], sagittal:[-.45,.45,.002], free:[-1.8,1.8,.75] };
export const tours=[
  ['A heartbeat','Watch pressure rise in the lower left chamber of the heart, then in the main artery.','At quarter speed, watch the upper chambers (atria) squeeze first. The left ventricle pumps blood out when its pressure exceeds that in the main artery (aorta).'],
  ['A bite of food','Follow an apple from the mouth to the stomach.','Each swallow sends a wave of muscle contractions down the food pipe (oesophagus).'],
  ['A step','Watch the right foot take the weight of the body as the leg straightens.','Muscles use more oxygen. Watch heart rate and breathing catch up.'],
  ['A breath','Compare breathing volume with the changing chest.','As the diaphragm contracts the chest expands. Air enters until pressure equalizes.'],
  ['A reflex','Tap just below the kneecap to stretch the muscles at the front of the thigh.','The signal travels to the spinal cord and back to the thigh muscles (quadriceps).'],
  ['A cut that heals','Follow bleeding and clotting in a simulated wound.','Clotting slows leakage. Close the wound to finish this simplified repair.']
];
export const tools=['orbit','select','scalpel','retractor','forceps','saw','clamp','suture','probe','stethoscope','endoscope','hammer'] as const;
const instructions:Record<typeof tools[number],string>={
  orbit:'Drag to orbit. Shift-drag to pan. Scroll to zoom.',select:'Click a visible structure for its details.',
  scalpel:'Drag across a visible surface.',saw:'Drag across an exposed bone.',retractor:'Click to open or release the latest wound.',
  forceps:'Drag a structure to displace it, then release.',clamp:'Click a cut vessel to stop its flow.',
  suture:'Click to close the most recent wound.',probe:'Click a tissue for its position and blood supply.',
  stethoscope:'Click for heart and breath readings. Enable sound to listen.',
  endoscope:'Select an airway or gut route here, or click an exposed segment. This view follows an approximate atlas path.',hammer:'Click below the kneecap to test the knee-jerk reflex.'
};
const unit:Record<string,string>={uUmL:'µU/mL',pgmL:'pg/mL',ugdL:'µg/dL',mUL:'mU/L',ngdL:'ng/dL',ngmL:'ng/mL',ngmLh:'ng/mL/h',mUmL:'mU/mL',pmolL:'pmol/L'};
export function defaultSettings() {
  return {
    layers:{} as Partial<Record<SystemId,number>>,peel:0,isolated:null as number[]|null,hidden:[] as number[],
    section:{type:'section',plane:null} as Action<'section'>,azimuth:35,elevation:38,
    overlay:'none' as Action<'overlay'>['name'],xray:0,look:'none',
    posture:'stand' as Action<'motion'>['mode'],walk:1.39,run:3.2,incline:0,depth:5,
    treadmill:true,destination:undefined as Point|undefined,deepen:false,remove:false,
    route:'trachea',travel:20,scoping:false,following:false,
    tool:'orbit' as Action<'tool'>['tool'],procedure:'sternotomy' as Action<'procedure'>['name'],progress:0,
    environment:'studio',quality:'high' as Action<'quality'>['tier'],tan:0,paused:false,
    physiology:{timeScale:1,hold_breath:false,ambientC:23,fio2:.21,altitudeM:0,stress:0,sleep:false},
    food:'apple',amount:182,hormone:'insulin_uUmL',drug:'propranolol',dose:10,
    condition:'blood_loss',severity:35,diseases:{} as Record<string,number>,views:{} as Record<string,Command[]>,
    joint:'knee_L',angle:0,window:10800,entries:[] as {t:number;label:string}[]
  };
}
export type Settings=ReturnType<typeof defaultSettings>;
export function opacity(s:Settings,id:SystemId) {
  return s.layers[id]??(id==='integumentary'?Math.max(0,1-s.peel*18):+!!(s.peel||s.section.plane||s.xray));
}
export function mealDescription(s:Settings){
  const f=foods.find(x=>x.id===s.food)!;
  const [a,b,c,d,e]=nutrients(f,s.amount);
  return `<div class="composition">${[['Carb',a+e],['Protein',b],['Fat',c],['Water',d]].map(([k,v])=>`<span>${k}<b>${Number(v).toFixed(1)} g</b></span>`).join('')}</div>`;
}
const grid=(html:string)=>`<div class="two">${html}</div>`;
const vals=(items:string[][])=>grid(items.map(([k,id,unit])=>readout(k,id,unit)).join(''));
function traces(s:Settings,ctx:Ctx) {
  const [label,u]=s.hormone.split('_');
  const [short,long]=hormoneNames[label]??[title(label),title(label)];
  const hormones=Object.keys(ctx.services.physio?.state.hormones??{});
  return choices('window','History',[['900','15 minutes'],['3600','1 hour'],['10800','3 hours'],['86400','24 hours']],s.window)+
    `<div class="trend">Glucose <b>${display('sugar')} mg/dL</b>${chart('blood.glucoseMgDl',s.window)}<small></small></div>`+
    choices('hormone','',hormones.map((k):[string,string,string?]=>{
      const key=k.split('_')[0],name=hormoneNames[key];
      return name?[k,...name]:[k,title(key)];
    }),s.hormone)+
    `<div class="trend"><span title="${esc(long)}">${esc(short)}</span> <b>${display(s.hormone)} ${unit[u]}</b>${chart('hormones.'+s.hormone,s.window)}<small></small></div>`;
}
export function panelContent(name:Panel,s:Settings,ctx:Ctx) {
  const P=s.physiology;
  switch(name) {
    case 'timeline':return group('Elapsed simulation time',
      row(button('pause',s.paused?'Play':'Pause',s.paused?'play':'pause'),button('speed:1','Real time'))+
      row(button('speed:60','1 min/s'),button('speed:600','10 min/s'),button('speed:3600','1 hour/s')))+
      group('Recent events',s.entries.slice().reverse().map(e=>'<div class="event"><span>'+timeText(e.t)+'</span>'+esc(e.label)+'</div>').join('')+
      '<div class="event"><span>00:00:00</span>Simulation started</div>');
    case 'systems':return group('Layer depth',slider('peel','Peel',s.peel*100,0,100,1,'%')+
      row(button('whole','Surface'),button('all','All layers'),button('bones','Skeleton')))+
      group('Visibility & opacity',SYSTEMS.map(id=>{
        const op=opacity(s,id);
        const note=op===1&&SYSTEMS.every(k=>k===id||opacity(s,k)<.05)?
          systemNote(id,ctx.services.anatomy?.atlas.structures??[]):'';
        const apron=id==='digestive'&&op>0&&ctx.services.anatomy?.byKey('greater_omentum');
        const toggle=apron?row(button('omentum',s.hidden.includes(apron.id)?'Show apron · Omentum':'Lift apron · Omentum')):'';
        return `<div class="system">${tiny('toggle:'+id,op>0?'eye':'off','Toggle '+id)}
          <button title="Show only ${id}" data-act="solo:${id}">${key(id)}<span>${systems[id]}<small>${title(id)}</small></span></button>
          <input aria-label="${id} opacity" data-bind="opacity:${id}" type="range" min="0" max="100" value="${op*100}" title="${Math.round(op*100)}%"></div>${toggle}${note?'<p>'+esc(note)+'</p>':''}`;
      }).join('')+`<p>Click a name to show that system alone.</p>`)+row(button('unhide','Restore hidden'),button('panel:micro','Microscopy','dive'));
    case 'section':{
      const plane=s.section.plane;
      const [min,max,offset]=planes[plane??'axial'];
      return group('Cutting plane',grid(Object.keys(planes).map(k=>button('plane:'+k,'<span>'+slices[k]+'<small>'+title(k)+'</small></span>','',k===plane)).join(''))+
        (plane?slider('offset','Slice position',1000*(s.section.offset??offset),min*1000,max*1000,1,' mm')+
        (plane==='free'?slider('azimuth','Turn',s.azimuth,-180,180,1,'°')+slider('elevation','Tilt',s.elevation,-90,90,1,'°'):'')+
        row(button('align','Face the slice'),button('plane:off','Remove'))+row(button('sectionPhoto','Frozen tissue photo','photo',!!s.section.photo))+
        (s.section.photo?'<p>Photographs cover the body and upper arms. The hanging forearms and hands use the model.</p>':''):'') )+
        group('Imaging',slider('xray','X-ray',s.xray*100,0,100,1,'%')+
          choices('look','Study',[['none','Natural'],['ct','CT'],['angio','Angiography'],['mri','MRI'],['thermal','Thermal']],s.look)+
          choices('overlay','Overlay',['none','activation',['perfusion','Blood flow · Perfusion'],'temperature','stress','oxygen'],s.overlay));
    }
    case 'motion':return group('Movement',
      row(button('pace:stay','In place','',s.treadmill),button('pace:floor','Travel','',!s.treadmill))+
      (!s.treadmill?'<p>Click the floor to walk there. Choose Walk or Run to keep moving. Stand stops the body.</p>':'')+
      grid(['stand','walk','run','sit','lie','reach','eat','ragdoll'].map(k=>button('motion:'+k,title(k),'',k===s.posture)).join(''))+
      slider('walk','Walking speed',s.walk,.2,2.3,.01,' m/s')+slider('run','Running speed',s.run,2,6,.1,' m/s')+
      slider('incline','Incline',s.incline,-10,15,1,'°')+row(button('push','Push shoulder'),button('motion:stand','Recover')))+
      group('Move a joint',choices('joint','Joint',['knee_L','hip_L','ankle_L','shoulder_L','elbow_L','wrist_L','head','jaw'],s.joint)+slider('angle','Bend · Flexion',s.angle,-30,125,1,'°'))+
      group('Work',vals([['Energy','rate','kcal/min'],['Oxygen cost','met','MET'],['Ventilation','ventilation','L/min'],['Sweat','sweat','mL/min']]));
    case 'food': {
      const f=foods.find(x=>x.id===s.food)!;
      return group('Nutrition',choices('food','Serving',foods.map(f=>[f.id,f.label]),f.id)+
        slider('amount','Portion',s.amount,1,f.fluid?750:f.id==='glucose'?120:400,1,f.fluid?' mL':' g')+
        `<div id="composition">${mealDescription(s)}</div>`+row(button('feed',f.fluid?'Drink':'Give food','food',true),button('glucose','75 g glucose'))+
        row(button('speed:1','Real time'),button('speed:60','1 min/s'),button('speed:600','10 min/s')))+
        group('Food in transit',row(button('follow',s.following?'Stop following':'Follow the food','views',s.following))+'<div id="boluses"></div>'+vals([['Stomach','stomach','mL'],['Stomach pH','acid',''],['Hunger','hunger','%'],['Thirst','thirst','%']]))+
        group('Response',traces(s,ctx));
    }

    case 'tools':return group('Procedure',choices('procedure','',[['sternotomy','Breastbone · Sternotomy'],['thoracotomy','Chest · Thoracotomy'],['laparotomy','Abdomen · Laparotomy'],['craniotomy','Skull · Craniotomy'],['fasciotomy','Tissue covering · Fasciotomy'],['y_incision','Y-shaped incision']],s.procedure)+
        slider('progress','Progress',s.progress*100,0,100,1,'%')+row(button('open','Open'),button('heal','Heal wounds')))+
      group('Instrument',grid(tools.map(t=>button('tool:'+t,title(t),'',s.tool===t)).join(''))+
      `<p>${s.tool==='forceps'&&s.remove
        ?(s.procedure==='craniotomy'?'Lift the cut skull flap. The brain stays in place.'
          :'Click an exposed organ such as the heart or liver, or a piece of cut bone. Click again to put it back.')
        :instructions[s.tool]}</p>`+(s.tool==='endoscope'?
        choices('route','Route',channels(ctx.services.anatomy).map(r=>[r.key,r.name]),s.route)+
        slider('travel','Along route',s.travel,2,98,1,'%')+
        row(button(s.scoping?'withdraw':'inspect',s.scoping?'Withdraw':'Enter route','',true)):
        s.tool==='forceps'?row(button('remove','Lift out','',s.remove),
          (pose(ctx)?.detached?.length??0)>0?button('replace','Put back'):''):
        s.tool==='scalpel'||s.tool==='saw'?slider('depth','Cut depth',s.depth,1,75,1,' mm')+
          (ctx.services.body?.wounds.length?
            row(button('deepen','Deepen last cut','',s.deepen))+(s.deepen?'<p>Drag across the exposed tissue to deepen the last opening.</p>':''):''):''))+
      group('Circulation',vals([['Loss rate','bleed','mL/min'],['Blood','volume','mL'],['Pain','pain','%'],['Awareness','aware','%']]));
    case 'signals':return group('Physiology',vals([['Mean pressure','map','mmHg'],['Blood per beat','sv','mL'],['Heart output','co','L/min'],['O₂ uptake','vo2','mL/min'],['O₂ pressure · PaO₂','o2','mmHg'],['CO₂ pressure · PaCO₂','co2','mmHg'],['Arterial pH','ph',''],['Lactate','lactate','mmol/L'],['Kidney filter · GFR','gfr','mL/min'],['Urine','urine','mL/min'],['Blood','volume','mL'],['Awareness','aware','%']]))+
      group('Blood flow by region',flowTable())+
      group('Challenges',choices('condition','',conditions.map(k=>[k,title(k)]),s.condition)+slider('severity',s.condition==='blood_loss'?'Volume removed':'Severity',s.severity,0,s.condition==='blood_loss'?50:100,1,'%')+
        row(button('apply','Apply','',true),button('clear','Clear condition'))+`<p>${Object.entries(s.diseases).filter(([,v])=>v).map(([k,v])=>title(k)+' '+Math.round(v*100)+'%').join(' · ')}</p>`+
        choices('drug','Drug',[...drugs],s.drug)+slider('dose','Simulated dose',s.dose,.1,100,.1,' mg')+
        row(button('dose','Simulate drug'))+'<p>Illustrative responses only. No clinical dosing guidance.</p>')+
      group('Environment',row(button('hold',P.hold_breath?'Resume breathing':'Hold breath','',P.hold_breath),button('sleep',P.sleep?'Wake':'Sleep','',P.sleep))+
        slider('ambientC','Air temperature',P.ambientC,-10,45,1,' °C')+slider('fio2','Inspired oxygen',P.fio2*100,10,100,1,'%')+
        slider('altitudeM','Altitude',P.altitudeM,0,8000,100,' m')+slider('stress','Stress',P.stress*100,0,100,1,'%'))+
      group('Follow a nerve signal',row(button('signal:knee','Knee tap'),button('signal:hand','Pinprick'))+'<p>Slow motion shows the incoming signal and the return to the muscle. Undo restores your view.</p>')+
      group('Stimulus',grid(['knee_jerk','pain','light','sound','touch','smell'].map(k=>button('stimulus:'+k,title(k))).join(''))+'<p id="reflex"></p>')+group('Trends',traces(s,ctx));
    case 'views':return group('Camera',grid(['front','back','left','right','face','eye','hand','thorax','heart','abdomen'].map(k=>button('preset:'+k,k==='thorax'?'Chest · Thorax':title(k))).join(''))+
      row(button('photo','Photo mode','photo'),button('panel:micro','Microscopy','dive')))+
      group('Display',choices('environment','Light',['studio','exam','dark'],s.environment)+choices('quality','Quality',['low','medium','high','ultra'],s.quality)+
        slider('tan','Skin tone',s.tan,-1,1,.1,'')+'<p>Move left for lighter skin or right for a deeper tan.</p>')+
      group('Saved views',`<div class="row"><input type="text" id="view-name" maxlength="36" placeholder="View name" aria-label="View name">${button('save','Save')}</div>`+
        Object.keys(s.views).map((k,i)=>row(button('load:'+i,esc(k)),tiny('delete:'+i,'close','Delete this view'))).join(''));
    case 'tours':return group('Guided observations',tours.map(([label,desc],i)=>`<button data-act="tour:${i}" class="tour"><span>${label}<small>${desc}</small></span>${icon('next')}</button>`).join(''));
    case 'micro':{
      const m=ctx.services.micro as Micro|undefined;
      return (m?.site?row(button('surface','Return to body'),button('deeper','Go deeper'))+row(...['live','histology','electron'].map(k=>button('microView:'+k,title(k)))):'')+
        group('Microscopic sites',(m?.sites??['skin','cardiac_muscle','compact_bone','nerve','alveolus','capillary','villus','nephron','cell'].map(id=>({id,title:title(id),blurb:''}))).map(o=>`<button data-act="dive:${o.id}" class="tour"><span>${esc(o.title)}<small>${esc(o.blurb)}</small></span>${icon('next')}</button>`).join(''));
    }
    case 'info':return group('Navigation','<p>Drag to orbit, scroll to zoom and shift-drag to pan. Click a structure to examine it. The interface fades at rest. Move the pointer to restore it.</p>'+
      [['/','Search'],['Space','Pause or play'],['O · V','Orbit or select'],['F','Frame selection'],['1 · 2 · 3','Front, back, side'],['P','Photo mode'],['Ctrl Z','Undo view or tool'],['[ · ]','Microscopy depth'],['H · E','Histology or electron'],['Esc','Back or close']].map(([k,v])=>`<div class="hint">${v}<kbd>${k}</kbd></div>`).join(''))+
      group('About this model','<p>Living Human is an educational model. The anatomy combines several sources. Measurements, hormone levels, movement and drug responses are simulations. Do not use them for clinical decisions.</p>')+
      group('Credits',`<p>Z-Anatomy contributors · CC BY-SA 4.0. BodyParts3D, © The Database Center for Life Science · CC BY 4.0. HuBMAP Human Reference Atlas · CC BY 4.0. MakeHuman and MPFB assets · CC0.</p>
        <p>Visible Human Project® · US National Library of Medicine. We thank the donor who gave his body to science and made these sections possible. This model does not reflect the most current or accurate NLM data. NLM does not endorse it.</p>
        <p>Food composition from USDA Standard Reference. Anatomy and physiology references include OpenStax Anatomy and Physiology 2e and NCBI Bookshelf.</p>
        <p><a href="./CREDITS.md" target="_blank" rel="noopener">Full credits and licences</a></p>`);
  }
}
