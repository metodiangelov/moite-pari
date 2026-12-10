'use strict';
// Live chat window. It appears only when the server has Telegram set up.
(async()=>{
  const get=async(url,options)=>{const r=await fetch(url,options);const d=await r.json();if(!r.ok)throw new Error(d.error);return d};
  let config;try{config=await get('/api/config')}catch{return}
  if(!config.chat)return;
  const make=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e};
  const toggle=make('button'),panel=make('div','chat'),list=make('div','chat-list'),note=make('p','warn'),form=make('form'),input=make('input'),trap=make('input','trap'),send=make('button','pri');
  iconText(toggle,'message-circle','Чат');send.append(icon('send'));
  toggle.type='button';toggle.setAttribute('aria-expanded','false');panel.hidden=true;
  input.maxLength=1000;input.placeholder='Напиши съобщение…';input.setAttribute('aria-label','Съобщение');input.autocomplete='off';
  trap.name='website';trap.tabIndex=-1;trap.autocomplete='off';trap.setAttribute('aria-hidden','true');
  send.setAttribute('aria-label','Изпрати');
  form.append(input,trap,send);
  const head=make('div','chat-head'),min=make('button','','Минимизирай');
  min.append(icon('chevron-down'));
  min.type='button';head.append(make('b','','Пиши ни'),min);
  panel.append(head,make('span','mut','Отговаряме, щом можем. Не пиши пароли и банкови данни.'),list,note,form);
  const box=document.querySelector('.bgc');box.insertBefore(panel,box.firstChild);box.append(toggle);
  let seen=0,timer,started=false;
  async function load(){
    clearTimeout(timer);
    try{
      const {messages}=await get('/api/chat',{cache:'no-store'});
      started=messages.length>0;
      const answers=messages.filter(m=>!m.mine).length;
      list.replaceChildren(...messages.map(m=>make('div',m.mine?'msg mine':'msg',m.text)));
      if(!panel.hidden){seen=answers;list.scrollTop=list.scrollHeight;try{localStorage.setItem('chat_seen',seen)}catch{}}
      iconText(toggle,'message-circle',answers>seen?'Нов отговор':'Чат');
    }catch{}
    // Look for answers often while the window is open, rarely while it is closed.
    if(started||!panel.hidden)timer=setTimeout(load,panel.hidden?30000:5000);
  }
  try{seen=Number(localStorage.getItem('chat_seen'))||0}catch{}
  toggle.onclick=()=>{panel.hidden=!panel.hidden;toggle.setAttribute('aria-expanded',String(!panel.hidden));if(!panel.hidden){input.focus();load()}};
  form.onsubmit=async e=>{
    e.preventDefault();
    const text=input.value.trim();if(!text)return;
    send.disabled=true;note.textContent='';
    try{
      await get('/api/chat',{method:'POST',headers:{'X-App':'1','Content-Type':'application/json'},body:JSON.stringify({text,website:trap.value})});
      input.value='';await load();
    }catch(err){note.textContent=err.message||'Не се изпрати. Опитай пак.'}
    send.disabled=false;
  };
  min.onclick=()=>{toggle.onclick();toggle.focus()};
  load();
})();
