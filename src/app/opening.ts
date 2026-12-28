import type {Ctx} from '../core/contracts';

interface RenderProgress {
  graph?:{boot?:number;waiting?:boolean;heldMs?:number;expect?:()=>void;
    pipes?:{missing?:number;vital?:number;who?:Set<string>}};
}
export function renderProgress(ctx:Ctx){
  return (ctx.services.render as RenderProgress|undefined)?.graph;
}

// On WebGL2 the renderer also signals a blocking first compile in advance.
// Always give tool notices priority.
export function viewStatus(heldMs:number|undefined,notice:boolean){
  return !notice&&(heldMs??0)>400;
}

// A live scene can still be waiting for a minor effect. The renderer marks
// clothing as vital. Do not count an object that is present on the CPU but
// whose draw was skipped, or a frame before the scene was first rendered.
export function visibleBody(graph:RenderProgress['graph'],skin:boolean,shorts:boolean,interior:boolean){
  if(graph?.boot===0||graph?.pipes?.vital)return false;
  if(interior)return true;
  if(!skin||!shorts)return false;
  for(const name of graph?.pipes?.who??[])if(/^(skin|shorts)(\/|$)/.test(name))return false;
  return true;
}

// A foreground wait of 45 s relaxes only the optional-program check. An
// incomplete body, missing clothing or stopped renderer stays covered.
export function openingGate(start:number){
  let last=start,waiting=0,complete=0;
  return (now:number,ready:boolean,hidden:boolean,drawn:boolean,who?:Set<string>)=>{
    if(!hidden)waiting+=Math.max(0,now-last);
    last=now;
    complete=ready&&drawn?complete+1:0;
    if(complete>=8)return true;
    if(waiting>=45000&&drawn&&!hidden){
      console.warn('Opening with optional graphics pending',Array.from(who??[]));
      return true;
    }
    if(waiting>90000&&!hidden){
      console.warn('The body is still unavailable',Array.from(who??[]));
      throw Error('The first dressed frame did not finish');
    }
    return false;
  };
}

// The shortcut begins a 450 ms camera move. Let the first part of that
// move reach the screen before work on the wound can block the renderer.
// Direct commands, including the procedure slider, always run immediately.
export function chestApproach(ctx:Ctx){
  let pending:{elapsed:number}|undefined;
  const cancel=()=>{pending=undefined};
  for(const type of ['reset','heal','procedure','motion','eat','dive','section','preset','camera','focus','incise'] as const)
    ctx.onCmd(type,cancel);
  return {
    begin(){renderProgress(ctx)?.expect?.();pending={elapsed:0}},
    cancel,
    update(dt:number){
      const current=pending;
      if(!current||current.elapsed>=.16)return;
      current.elapsed+=dt;
      if(current.elapsed<.16)return;
      // app.update runs between body and render. Submit between frames so
      // the body can update the wall before the renderer draws the opening.
      queueMicrotask(()=>{
        if(pending===current)ctx.cmd({type:'procedure',name:'sternotomy',progress:1});
      });
    },
  };
}

// The loading picture is the shipped camera at rest. Progress advances only
// on real module, asset and renderer milestones, never on a timer.
export function openingScreen(){
  const cover=document.getElementById('opening')!;
  const text=cover.querySelector('small')!,progress=cover.querySelector('progress')!;
  const bypass=new URLSearchParams(location.search).has('captureOpening');
  const image=cover.querySelector('img')!;
  // Decode concurrently with imports. Give the compositor the first frame
  // before GPU adapter setup, which can block the window for a cold start.
  const firstPicture=(async()=>{
    if(bypass||document.hidden)return;
    try{await image.decode()}catch{return}
    performance.mark('main:decoded');
    if(document.hidden)return;
    await new Promise<void>(done=>requestAnimationFrame(()=>setTimeout(done,0)));
    performance.mark('main:picture-frame');
  })();
  let step=0,loaded=0;
  const show=(n:number,message:string)=>{
    if(n<step)return;
    step=n;text.textContent=message;progress.value=n;
  };
  const marks=new PerformanceObserver(entries=>{
    for(const {name} of entries.getEntries()){
      if(name==='render:init')show(2,'Preparing the studio');
      if(name==='anatomy:manifest')show(3,'Loading the body and skin');
      if(name==='skin:files')show(4,'Fitting the surface');
      if(name==='render:compile')show(5,'Preparing live lighting');
      if(name==='render:first')show(5,'Starting movement');
    }
  });
  marks.observe({type:'mark',buffered:true});
  const frame=()=>new Promise<void>(ok=>requestAnimationFrame(()=>ok()));
  return {
    module(count:number){
      loaded++;
      show(0,'Loading components · '+loaded+' of '+count);
      if(count)progress.value=loaded/count;
    },
    async start(){await firstPicture;show(1,'Opening the atlas')},
    async reveal(ctx:Ctx,h:{frame:number},queue?:{onSubmittedWorkDone():Promise<unknown>}){
      marks.disconnect();
      show(5,'Starting movement');
      // The streaming regression test samples visibility before frame 1.
      cover.dataset.ready='1';
      while(!h.frame)await frame();
      await queue?.onSubmittedWorkDone();
      performance.mark('main:live');
      // A streamed batch can invalidate a pipeline just after frame one.
      // Keep the still in place until the fully dressed view has settled.
      if(performance.getEntriesByName('skin:ready').length){
        const atlas=ctx.services.anatomy;
        const streaming=(atlas as {loaded?:Promise<unknown>}|undefined)?.loaded;
        let loaded=!streaming;
        void streaming?.then(()=>{loaded=true},error=>console.warn('Atlas streaming stopped',error));
        const skin=atlas?.byKey('skin');
        const graph=renderProgress(ctx);
        const cloth=ctx.scene.getObjectByName('shorts'),body=ctx.scene.getObjectByName('skin');
        if(!cloth||!body){
          console.warn('Missing body or clothing',Array.from(graph?.pipes?.who??[]));
          throw Error('The outer body or clothing did not load');
        }
        const gate=openingGate(performance.now());
        let previous=h.frame;
        while(true){
          await frame();
          const interior=!!(skin&&atlas&&atlas.state.get(skin.id).opacity<.06);
          const drawn=h.frame!==previous&&visibleBody(graph,body.visible,cloth.visible,interior);
          previous=h.frame;
          const ready=loaded&&!graph?.waiting&&!graph?.pipes?.missing;
          if(gate(performance.now(),ready,document.hidden,drawn,graph?.pipes?.who)){
            if(!ready)graph?.expect?.();
            break;
          }
        }
        await queue?.onSubmittedWorkDone();
      }
      if(!bypass){
        show(6,'Opening the live view');
        await frame();
        const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
        if(!reduced)await cover.animate([{opacity:1},{opacity:0}],{duration:230,fill:'forwards'}).finished;
      }
      cover.remove();
      performance.mark('main:visible');
    },
    error(){
      marks.disconnect();
      cover.querySelector('strong')!.textContent='The 3D view could not start';
      text.textContent='Check that browser hardware acceleration is available and reload.';
      progress.hidden=true;
    },
  };
}
