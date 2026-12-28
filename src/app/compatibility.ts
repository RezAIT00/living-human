export function showFallback() {
  if(document.getElementById('lh-compatibility'))return;
  const block=document.createElement('aside');
  block.id='lh-compatibility';
  block.setAttribute('role','status');
  block.style.cssText='position:fixed;z-index:2147483647;right:max(16px,1.5vw);bottom:max(80px,10vh);box-sizing:border-box;width:min(400px,34vw);padding:14px 42px 14px 16px;color:#f9f6ec;background:#24282c;border:1px solid #746954;box-shadow:0 4px 22px #0006;border-radius:8px;font:14px/1.45 "Segoe UI",sans-serif';
  if(matchMedia('(max-width: 800px)').matches){
    block.style.width='calc(100vw - 32px)';block.style.bottom='14px';
  }
  const title=document.createElement('strong');
  title.textContent='WebGPU is unavailable';
  title.style.display='block';
  block.append(title,'The basic 3D view has fewer effects. For full detail, open this page in the latest Chrome or Edge with hardware acceleration on.');
  const close=document.createElement('button');
  close.type='button';close.setAttribute('aria-label','Dismiss graphics notice');
  close.textContent='×';close.style.cssText='position:absolute;right:6px;top:4px;background:none;border:none;color:inherit;font-size:23px;width:32px;height:32px;cursor:pointer';
  close.onclick=()=>block.remove();block.append(close);document.body.append(block);
}
