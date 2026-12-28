import { DataTexture, FloatType, RGBAFormat } from 'three/webgpu';
import type { Atlas, Ctx, StructureStateTexture, StructureVisual, SystemId, Wound } from '../core/contracts';

const clamp = (x:number) => Number.isFinite(x) ? Math.max(0,Math.min(1,x)) : 0;

export class Visuals implements StructureStateTexture {
  readonly width = 1024;
  readonly texture: DataTexture;
  readonly data: Float32Array;
  private dirty = true;
  private visibilityDirty = true;
  constructor(private readonly count: number) {
    const rows = Math.ceil(2*(count+1)/this.width);
    this.data = new Float32Array(this.width*rows*4);
    this.texture = new DataTexture(this.data,this.width,rows,RGBAFormat,FloatType);
    this.texture.name = 'Anatomy / structure state';
    for (let id=1; id<=count; id++) this.data.set([0,0,0,1,1,1,1,0],8*id);
    this.texture.needsUpdate = true;
  }
  private write(k:number, value:number) {
    if (this.data[k] === value) return;
    this.data[k] = value;
    this.dirty = true;
    if (!(k%8)) this.visibilityDirty = true;
  }
  opacity(id:number) { return this.data[id*8]; }
  set(id:number, p:Partial<StructureVisual>) {
    if (id<1 || id>this.count || !Number.isInteger(id)) return;
    const i=id*8;
    if (p.opacity!==undefined) this.write(i,clamp(p.opacity));
    if (p.highlight!==undefined) this.write(i+1,clamp(p.highlight));
    if (p.tintStrength!==undefined) this.write(i+2,clamp(p.tintStrength));
    if (p.perfusion!==undefined) this.write(i+3,clamp(p.perfusion));
    if (p.tint) for (let k=0;k<3;k++) this.write(i+4+k,p.tint[k]);
    if (p.activation!==undefined) this.write(i+7,clamp(p.activation));
  }
  setMany(ids: Iterable<number>, patch:Partial<StructureVisual>) { for (const id of ids) this.set(id,patch); }
  get(id:number):StructureVisual {
    const i=Number.isInteger(id) && id>0 && id<=this.count ? id*8 : 0;
    const v=this.data;
    return {opacity:v[i],highlight:v[i+1],tintStrength:v[i+2],perfusion:v[i+3],tint:[v[i+4],v[i+5],v[i+6]],activation:v[i+7]};
  }
  flush() {
    if (this.dirty) this.texture.needsUpdate = true;
    this.dirty = false;
    const visibility = this.visibilityDirty;
    this.visibilityDirty = false;
    return visibility;
  }
}

export function controls(ctx:Ctx, atlas:Atlas, state:Visuals) {
  let selected:number|null=null, hover:number|null=null, isolate:Set<number>|null=null;
  const hidden=new Set<number>();
  // The body service owns the opening in the skin. Reveal only the organs
  // underneath that opening while it is retracted, preserving user controls.
  const wounds=new Map<number,Set<number>>();
  let exposed=new Set<number>();
  const detached=new Set<number>();
  // Reveal the complete mediastinal chain. The arch and its branches can
  // extend beyond a short wound's local bounding box in the oblique view.
  const chestLink=/^(ascending_aorta|aortic_arch|thoracic_aorta|brachiocephalic_trunk|(left|right)_(brachiocephalic_vein|common_carotid_artery|subclavian_artery|lobe_of_thymus|main_bronchus)|trachea|carina_of_trachea|diaphragm|superior_vena_cava|inferior_vena_cava_thoracic_part|pulmonary_trunk|bifurcation_of_pulmonary_trunk)$/;
  function exposure(w:Wound) {
    const ids=new Set<number>();
    const staged=w as Wound & {procedure?:string;stage?:number};
    const wall=ctx.scene?.children.find(o=>o.userData.woundId===w.id && o.userData.procedure);
    const type=staged.procedure??wall?.userData.procedure;
    const stage=staged.stage??wall?.userData.stage??0;
    if (stage>0 && type==='craniotomy') {
      const vault=/^(?:(?:left|right)_(?:parietal|temporal)|frontal|occipital)_bone$/;
      for(const r of atlas.structures) {
        if(vault.test(r.key)||r.tissue==='brain_grey'||r.tissue==='brain_white'||
           r.key.startsWith('cranial_')&&(r.tissue==='meninges'||r.tissue==='csf')) ids.add(r.id);
      }
    }
    if (stage>0 && (type==='sternotomy' || type==='laparotomy')) {
      const mask=type==='sternotomy'
        ? /^(manubrium_of_sternum|body_of_sternum|xiphoid_process|pericardium|(left|right)_(pectoral_fascia|(costal_cartilage_of_)?(first|second|third|fourth|fifth|sixth|seventh)_rib))$/
        : /^(linea_alba|parietal_peritoneum|greater_omentum|lesser_omentum|(left|right)_investing_abdominal_fascia)$/;
      for(const r of atlas.structures)if(mask.test(r.key))ids.add(r.id);
    }
    if (w.depthM>.013 && w.open>.12) for (const r of atlas.structures) {
      if (r.source==='mpfb' || r.tissue==='valve' && r.source==='z-anatomy') continue;
      const [x0,y0,z0,x1,y1,z1]=r.bbox;
      if (w.path.some(([x,y,z])=>{
        if (y>=1.175 && y<1.42 && Math.abs(x)<.12 && z>0 &&
            (chestLink.test(r.key) || (y<1.24 && r.key==='liver')))return true;
        if (x<x0-.083 || x>x1+.083 || y<y0-.068 || y>y1+.068 || z<z0-.18 || z>z1+.18) return false;
        if (y>1.53) return r.tissue==='brain_grey' || r.tissue==='brain_white';
        if (Math.abs(x)>.185) return false;
        if (y>=1.175 && y<1.42) return r.tissue==='lung' || r.tissue==='myocardium'
          || r.tissue==='valve' || r.key.endsWith('blood_pool') || r.path.includes('Cardiac vessels')
          || /aorta|vena_cava|pulmonary_(trunk|artery|vein)/.test(r.key);
        // The taeniae are intramural. Keep the serosa continuous during
        // peristalsis. Individual bands remain selectable in dissection.
        return y>=.86 && y<1.2 && (r.system==='digestive' && r.tissue!=='fascia' &&
          !r.key.endsWith('_taenia') || r.tissue==='spleen');
      })) ids.add(r.id);
    }
    if (ids.size) wounds.set(w.id,ids); else wounds.delete(w.id);
    const next=new Set([...wounds.values()].flatMap(set=>[...set]));
    if (next.size===exposed.size && [...next].every(id=>exposed.has(id))) return;
    exposed=next;refresh();
  }
  const system=new Map<SystemId,number>();
  let peel=0, section=false, xray=false;
  const skin=atlas.structures.find(r=>r.key==='skin')!.id;
  const covered=atlas.structures.filter(r=>
    r.system==='sensory' && (['sclera','cornea','iris','lens'].includes(r.tissue) || r.key.includes('conjunctiva')) ||
    /_penis|_testis$|epididymis|testicular_|external_pudendal|genital_branch_of_genitofemoral|ductus_deferens|^urethra$/.test(r.key) && r.source!=='mpfb'
  ).map(r=>r.id);
  const exteriorOnly=new Set(covered);
  const mouth=new Set(atlas.structures.filter(r=>r.tissue==='tooth' ||
    /^(gingiva|tongue|hard_palate|soft_palate|uvula_of_palate)$/.test(r.key)).map(r=>r.id));
  let jawOpen=false;
  let fade: { id:number; from:number; to:number }[] = [], elapsed=0;
  function refresh(animate=false) {
    fade=[];elapsed=0;
    const skinVisible=!hidden.has(skin) && (isolate ? isolate.has(skin) :
      (system.get('integumentary') ?? clamp(1-peel*18)*(xray ? .12 : 1))>.5);
    for (const r of atlas.structures) {
      const id=r.id, exterior=r.source==='mpfb';
      let value:number;
      if (hidden.has(id) || skinVisible && exteriorOnly.has(id) && !(section && r.system==='sensory')) value=0;
      // The registered skin and the old regional fit cannot occupy the
      // exterior together. Regional anatomy remains selectable by itself.
      else if (skinVisible && r.system==='integumentary' && !exterior) value=0;
      else if (isolate) value=+isolate.has(id);
      else if (jawOpen && skinVisible && mouth.has(id)) value=1;
      else if (r.system==='integumentary' && !exterior) value=0; // fitting reference, selectable on demand
      // Blood volumes are cutaway helpers. They follow a displaced heart
      // but should not appear as solid plugs in its open vessels.
      else if (!section && detached.has(id) && r.key.endsWith('_blood_pool')) value=0;
      else if (exposed.has(id)||detached.has(id)) value=1;
      // A system preset explicitly hides every other system. A shared organ
      // remains visible when either primary or secondary membership is on.
      else if (r.alsoIn?.some(s=>system.has(s)))
        value=Math.max(system.get(r.system)??0,...r.alsoIn.map(s=>system.get(s)??0));
      else if (system.has(r.system)) value=system.get(r.system)!;
      else if (exterior) value=clamp(1-peel*18)*(xray ? .12 : 1);
      else if (peel>0) value=r.system==='skeletal'?1:clamp((r.depth-peel+.05)*18);
      else value=+(section || xray);
      // Territorial partitions and individual leaflets share an exterior with
      // a whole organ. They remain independently selectable for inspection.
      if (r.parent && (r.tissue==='liver' || r.tissue==='pancreas') &&
          !hidden.has(r.parent) && (!isolate || isolate.has(r.parent))) value=0;
      if (r.parent && (r.tissue==='bone_cancellous' || r.tissue==='marrow')) {
        if (section && isolate?.has(r.parent)) value=1;
        else if (!section && !isolate && !hidden.has(r.parent)) value=0;
      }
      if (!isolate && !section && !exposed.has(id) && !detached.has(id) && r.source==='modelled' && r.key.startsWith('cranial_') && !system.has('nervous')) value=0;
      if (!isolate && ((r.tissue==='valve' && r.source==='z-anatomy') ||
          r.key.includes('segment_of_eyeball'))) value=0;
      if (animate && value!==state.opacity(id)) fade.push({id,from:state.opacity(id),to:value});
      else state.set(id,{opacity:value});
    }
  }
  const highlight = (id:number|null) => { if (id) state.set(id,{highlight:id===selected?1:id===hover ? .45 : 0}); };
  const off=[
    ctx.on('wound',exposure),
    ctx.on('woundChanged',exposure),
    ctx.on('healed',()=>{ wounds.clear();exposed.clear();refresh(); }),
    ctx.onCmd('system',c=>{ system.set(c.system,clamp(c.opacity)); refresh(); }),
    ctx.onCmd('hide',c=>{ for (const id of c.ids) c.hidden?hidden.add(id):hidden.delete(id); refresh(); }),
    ctx.onCmd('isolate',c=>{ isolate=c.ids?new Set(c.ids):null; refresh(true); }),
    ctx.onCmd('peel',c=>{ peel=clamp(c.depth); system.clear(); isolate=null; refresh(); }),
    ctx.onCmd('section',c=>{ section=!!c.plane; refresh(); }),
    ctx.onCmd('xray',c=>{ xray=c.amount>0; refresh(); }),
    ctx.onCmd('select',c=>{ const prev=selected; selected=c.id; highlight(prev); highlight(c.id); ctx.emit('selected',{id:c.id}); }),
    ctx.on('hover',c=>{ const prev=hover; hover=c.id; highlight(prev); highlight(c.id); }),
    ctx.onCmd('reset',()=>{
      const prev=selected, prevHover=hover;
      wounds.clear(); exposed.clear();
      hover=selected=null; hidden.clear(); system.clear(); isolate=null; peel=0; section=xray=false;
      highlight(prev); highlight(prevHover); refresh(); ctx.emit('selected',{id:null});
    })
  ];
  refresh();
  return {
    detached,
    // Keep requested opacity intact. A fade, an opening in the skin, or
    // returning from a microscope dive can reveal that selection again.
    // Eyeballs, skin, hair and nails use separate exterior render meshes.
    throughSkin():ReadonlySet<number>|undefined {
      if (state.opacity(skin)<1 || section || xray || wounds.size ||
          ctx.services?.body?.wounds?.length || ctx.scene?.userData?.window?.on>0) return;
      return mouth;
    },
    tick(dt:number){
      const free=ctx.services?.body?.state?.detached;
      const held=ctx.scene?.userData?.heldIds as number[] | undefined;
      const away=held?.length?Array.from(new Set([...(free??[]), ...held])):free;
      if ((away?.length??0)!==detached.size || away?.some(id=>!detached.has(id))) {
        detached.clear();
        if(away)for(const id of away)detached.add(id);
        refresh();
      }
      const speaking=(ctx.services?.body?.state?.jawOpen??0)>.015 || (ctx.scene?.userData?.mouthOpen??0)>.02;
      if (speaking!==jawOpen) {
        jawOpen=speaking;
        if (!isolate && !section && state.opacity(skin)>.5)refresh();
      }
      if (!fade.length)return;
      const t=clamp((elapsed+=dt)/.48), s=t*t*(3-2*t);
      for (const e of fade) state.set(e.id,{opacity:e.from+(e.to-e.from)*s});
      if (t===1) fade=[];
    },
    dispose(){ for(const remove of off) remove(); }
  };
}