const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e};
const pct=(a,b)=>b?Math.round(a/b*100)+'%':'-';
async function show(key){
  $('err').textContent='';
  const r=await fetch('/api/stats',{headers:{'X-Stats-Key':key}});
  const d=await r.json();
  if(!r.ok){$('err').textContent=d.error||'Грешка.';return false}
  const tile=(label,value,sub)=>{const t=el('div',undefined,'tile');t.append(el('div',label,'mut'),el('strong',value));if(sub)t.append(el('div',sub,'mut'));return t};
  $('tiles').replaceChildren(
    tile('Регистрации',d.users),
    tile('Добавили сметка',d.withAccount,pct(d.withAccount,d.users)),
    tile('Върнали се друг ден',d.cameBack,pct(d.cameBack,d.users)),
    tile('Активни последните 7 дни',d.active7),
    tile('Още там след 7 дни',d.kept7+' от '+d.oldUsers,pct(d.kept7,d.oldUsers)),
    tile('Pro',d.pro));
  const max=Math.max(1,...d.days.map(x=>x.n));
  $('days').replaceChildren(...(d.days.length?d.days:[{day:'още няма',n:0}]).map(x=>{
    const row=el('div'),bar=el('span');row.style.cssText='display:flex;gap:8px;align-items:center;margin:4px 0';
    bar.style.cssText='display:inline-block;height:10px;border-radius:5px;background:var(--acc);width:'+Math.round(x.n/max*60)+'%;min-width:'+(x.n?'4px':'0');
    row.append(el('span',x.n?x.day.slice(5):x.day,'mut'),bar,el('b',String(x.n)));return row}));
  $('refs').replaceChildren(...d.refs.map(x=>{const row=el('div');row.style.cssText='display:flex;justify-content:space-between;margin:6px 0';
    row.append(el('span',x.ref),el('span',x.users+' рег. · '+x.withAccount+' със сметка ('+pct(x.withAccount,x.users)+')','mut'));return row}));
  $('keyForm').hidden=true;$('out').hidden=false;return true;
}
$('keyForm').onsubmit=async e=>{e.preventDefault();const k=$('key').value;if(await show(k))try{sessionStorage.setItem('sk',k)}catch{}};
try{const k=sessionStorage.getItem('sk');if(k)show(k)}catch{}
