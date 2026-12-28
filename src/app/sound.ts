import type { Ctx } from '../core/contracts';

// Event-driven auscultation cues. No samples or streams, no AudioContext before opt-in.
export function sounds(ctx:Ctx) {
  let ac:AudioContext|undefined,noise:AudioBuffer|undefined,on=false;
  const live=()=>on&&!!ac && (ctx.services.physio?.state.timeScale??1)<=2;
  const puff=(freq:number,seconds:number,level:number,delay=0,tonal=false)=>{
    if(!live()||!ac)return;
    const start=ac.currentTime+delay;
    const gain=ac.createGain(),filter=ac.createBiquadFilter();
    filter.type='bandpass';filter.frequency.value=freq;filter.Q.value=tonal?1.8:.85;
    gain.gain.setValueAtTime(.00001,start);
    gain.gain.exponentialRampToValueAtTime(level,start+Math.min(.32,seconds*.14));
    gain.gain.exponentialRampToValueAtTime(.00001,start+seconds);
    const source=tonal?ac.createOscillator():ac.createBufferSource();
    if('frequency' in source) {source.frequency.setValueAtTime(freq,start);source.frequency.exponentialRampToValueAtTime(freq*.64,start+seconds)}
    else {source.buffer=noise!;source.loop=true}
    source.connect(filter).connect(gain).connect(ac.destination);
    source.start(start);source.stop(start+seconds+.02);
  };
  ctx.on('heartbeat',()=>{
    const bpm=ctx.services.physio?.state.heart.bpm??70;
    puff(69,.21,.27);puff(54,.19,.16,.012,true);
    const gap=.31*Math.sqrt(70/Math.max(45,bpm));
    puff(89,.17,.22,gap);puff(77,.14,.09,gap,true);
  });
  ctx.on('breath',({inhale})=>puff(inhale?670:440,Math.min(3,(inhale?25:34)/(ctx.services.physio?.state.lungs.ratePerMin||12)),.09));
  ctx.on('heelstrike',({force})=>{puff(176,.19,Math.min(.5,force/1700));puff(95,.19,.07,.01,true)});
  return {async toggle(){
    if(!ac) {
      ac=new AudioContext();
      noise=ac.createBuffer(1,ac.sampleRate*2,ac.sampleRate);
      const wave=noise.getChannelData(0);
      for(let i=0;i<wave.length;i++)wave[i]=2*Math.random()-1;
    }
    on=!on;
    if(on)await ac.resume();else await ac.suspend();
    return on;
  },dispose(){void ac?.close()}};
}