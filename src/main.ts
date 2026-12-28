import type { Module } from './core/contracts';
import { openingScreen } from './app/opening';

// Avoid blocking the rest of the page if an optional work-in-progress module fails to load.
const found=import.meta.glob<{default:Module}>('./{anatomy,body,physio,render,micro,app}/index.ts');
const opening=openingScreen();
const moduleCount=Object.keys(found).length;
const failed:string[]=[];
performance.mark('main:import');
try {
  const available=Object.entries(found).map(async ([path,load])=>{
    try {return (await load()).default}
    catch(e) {failed.push(path.split('/')[1]);console.error('Module load failed',path,e)}
    finally {opening.module(moduleCount)}
  });
  const [{boot},modules]=await Promise.all([import('./core/boot'),Promise.all(available)]);
  performance.mark('main:modules');
  await opening.start();
  const ctx=await boot(document.getElementById('view') as HTMLCanvasElement,modules.filter((m):m is Module=>!!m));
  performance.mark('main:ready');
  const h=(window as unknown as {__LH:{frame:number}}).__LH;
  const renderer=ctx.renderer as unknown as {backend?:{device?:{queue?:GPUQueue}}};
  await opening.reveal(ctx,h,renderer.backend?.device?.queue);
  if(failed.length)ctx.emit('error',{module:'loader',message:'Unavailable modules · '+failed.join(', ')});
} catch(e) {
  console.error('Living Human could not start',e);
  opening.error();
}
