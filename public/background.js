'use strict';
// Looping background video with a visitor-controlled strength. The choice is remembered in this browser.
(()=>{
  const MAX=15,KEY='bg_opacity';
  const calm=matchMedia('(prefers-reduced-motion: reduce)').matches;
  // No video by default on a slow or data-saving connection; the visitor can still turn it on.
  const net=navigator.connection,slow=!!net&&(net.saveData||/2g|3g/.test(net.effectiveType||''));
  let value=calm||slow?0:4;
  try{const s=localStorage.getItem(KEY);if(s!==null)value=Math.max(0,Math.min(MAX,Number(s)||0))}catch{}
  const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e};
  const video=make('video','bg');
  video.muted=true;video.loop=true;video.playsInline=true;video.preload='none';video.setAttribute('aria-hidden','true');
  const box=make('div','bgc'),panel=make('div','bgc-panel'),slider=make('input'),label=make('span','mut'),toggle=make('button');
  iconText(toggle,'film','Фон');
  slider.type='range';slider.min=0;slider.max=MAX;slider.setAttribute('aria-label','Сила на фоновото видео');
  toggle.type='button';toggle.setAttribute('aria-expanded','false');panel.hidden=true;
  const open=on=>{panel.hidden=!on;toggle.setAttribute('aria-expanded',String(on))};
  toggle.onclick=()=>open(panel.hidden);
  // A click or tap anywhere else closes the slider, and so does Esc.
  document.addEventListener('pointerdown',e=>{if(!panel.hidden&&!panel.contains(e.target)&&!toggle.contains(e.target))open(false)});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')open(false)});
  function apply(){
    slider.value=value;label.textContent=value?'Фон: '+value+'%':'Фонът е изключен';
    video.style.opacity=value/100;video.hidden=!value;
    if(!value)return video.pause();
    // The video is fetched only after the page has finished loading, so it never competes with the page itself.
    const start=()=>{if(!value)return;if(!video.src)video.src='/bg.mp4';video.play().catch(()=>{})};
    if(document.readyState==='complete')start();else addEventListener('load',()=>setTimeout(start,1500),{once:true});
  }
  slider.oninput=()=>{value=Number(slider.value);try{localStorage.setItem(KEY,value)}catch{}apply()};
  panel.append(label,slider);box.append(panel,toggle);document.body.append(video,box);apply();
})();
