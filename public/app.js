'use strict';
let goal=null,rates={date:null,rates:{}},accounts=[],snaps=[],editing=null,me=null,mode='login',resetToken='',guest=false,guestId=0,canMail=false;
const $=id=>document.getElementById(id);
const eur=n=>new Intl.NumberFormat('bg-BG',{style:'currency',currency:'EUR'}).format(n);
const num=n=>new Intl.NumberFormat('bg-BG',{maximumFractionDigits:2}).format(n);
// Coins are counted in small pieces, so they keep 8 decimals and a dot is never a thousands separator.
// A link like ?ref=tiktok is kept only in memory, so a registration in this visit can say where the person came from.
const REF=(new URLSearchParams(location.search).get('ref')||'').slice(0,20);
const COINS=['BTC','ETH','SOL','USDT'],METALS={XAU:'злато',XAG:'сребро'},OUNCE=31.1034768;
// Metals are counted in grams; a troy ounce is shown next to them.
const KNOWN=['EUR','USD','GBP','CHF',...COINS,'XAU','XAG'],custom=cur=>!KNOWN.includes(cur); // a name the person made up
const small=cur=>COINS.includes(cur)||cur in METALS||custom(cur);
const grams=v=>new Intl.NumberFormat('bg-BG',{maximumFractionDigits:3}).format(v);
const qty=(v,cur)=>COINS.includes(cur)||custom(cur)?new Intl.NumberFormat('bg-BG',{maximumFractionDigits:8}).format(v):cur in METALS?grams(v):num(v);
// The line under an account's name: its kind and currency, and for gold or silver the weight in troy ounces too.
const subtitle=a=>{
  if(!(a.cur in METALS))return a.type+(a.cur==='EUR'?'':' · '+a.cur);
  const oz='≈ '+new Intl.NumberFormat('bg-BG',{maximumFractionDigits:4}).format(a.balance/OUNCE)+' тр. унц.',metal=METALS[a.cur];
  return a.type==='Благородни метали'?metal[0].toUpperCase()+metal.slice(1)+' · '+oz:a.type+' · '+metal+' · '+oz;
};
const parseAmount=(s,cur)=>{if(!small(cur))return parse(s);const t=String(s).replace(/\s/g,'').replace(',','.');return t===''?NaN:Number(t)};
const rateOf=a=>a.cur==='EUR'?1:Number(a.rate)||0;
const inEur=a=>(Number(a.balance)||0)*rateOf(a);
const total=()=>Math.round(accounts.reduce((s,a)=>s+inEur(a),0)*100)/100;
const today=()=>{const d=new Date();return new Date(d-d.getTimezoneOffset()*6e4).toISOString().slice(0,10)};
const bgDate=s=>String(s||'').split('-').reverse().join('.');
const days=s=>Math.floor((Date.parse(today())-Date.parse(s))/864e5);
// "7.500" and "1.234,56" use dots for thousands; "7.5" is a decimal.
const parse=s=>{let t=String(s).replace(/[\s€]/g,'');if(t.includes(',')||/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(t))t=t.replace(/\./g,'').replace(',','.');return t===''?NaN:Number(t)};
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e};
let st;const say=t=>{clearTimeout(st);$('status').textContent=t||'';if(t)st=setTimeout(()=>$('status').textContent='',4000)};
const ICONS={'Банка':'landmark','Брой':'banknote','Инвестиции':'trending-up','Крипто':'bitcoin','Благородни метали':'coins','Друго':'briefcase'};
const kindIcon=type=>icon(ICONS[type]||'briefcase');

async function api(method,url,body){
  const r=await fetch(url,{method,headers:{'X-App':'1','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data=await r.json().catch(()=>({}));
  if(!r.ok){const e=new Error(data.error||'Нещо се обърка.');e.status=r.status;throw e}
  return data;
}
// The server's settings are asked for once; the help and chat parts share the answer.
let configAsked;const loadConfig=()=>configAsked||=api('GET','/api/config');
async function startGuest(){
  const {freeLimit,mail}=await loadConfig();
  canMail=mail;guest=true;me={freeLimit};accounts=[];snaps=[];goal=null;showApp();render();
  try{rates=await api('GET','/api/rates')}catch{}
}
function showApp(){
  $('listHint').textContent='Натисни върху сума, за да я смениш. '+(guest?'Като гост нищо не се запазва.':'Записва се автоматично.');
  $('auth').hidden=true;$('app').hidden=false;
  $('guestBar').hidden=!guest;$('guestProfile').hidden=$('guestPrivacy').hidden=!guest;$('profile').hidden=guest;
  document.body.dataset.screen=guest?'guest':'app';
}
// Guest changes live only in this page's memory, so a refresh clears them.
function guestAct(method,url,body,done,onError){
  const [,,kind,id]=url.split('/');
  if(kind==='goal')goal=method==='PUT'?body:null;
  else if(kind==='accounts'){
    if(method==='POST'){
      if(me.freeLimit&&accounts.length>=me.freeLimit){(onError||say)('Безплатният план е до '+me.freeLimit+' сметки.');return false}
      accounts.push({...body,id:++guestId,updated:today()});
    }else if(method==='PUT')accounts=accounts.map(a=>a.id===+id?{...body,id:a.id,updated:today()}:a);
    else accounts=accounts.filter(a=>a.id!==+id);
  }else if(method==='POST'){
    if(!accounts.length){say('Първо добави сметка.');return false}
    snaps=[...snaps.filter(s=>s.date!==today()),{date:today(),total:total()}];
  }else snaps=snaps.filter(s=>s.date!==id);
  render();if(done)say(method==='POST'&&kind==='snapshots'?'Добавено ✓ (няма да се запази без регистрация)':'Готово ✓ (без запис)');return true;
}
// After registration, move what the guest typed into the new profile.
async function keepGuestData(){
  for(const a of accounts)await api('POST','/api/accounts',a);
  if(snaps.length&&accounts.length)await api('POST','/api/snapshots',{});
  if(goal)await api('PUT','/api/goal',goal);
}
async function load(){
  try{me=await api('GET','/api/state')}catch(e){if(e.status===401)return startGuest();say(e.message);return}
  guest=false;
  accounts=me.accounts;snaps=me.snapshots;goal=me.goal;rates=me.rates||{date:null,rates:{}};
  showApp();
  const pro=me.user.plan==='pro';
  $('who').textContent=$('payEmail').textContent=me.user.email;
  $('planBadge').textContent=pro?'Pro план · Активен'+(me.user.until?' до '+me.user.until.split('-').reverse().join('.'):''):me.freeLimit?'Безплатен план · до '+me.freeLimit+' сметки':'Безплатен · без ограничения';
  $('planBadge').classList.toggle('is-pro',pro);
  // With no limit on accounts everything is free, and the payment link is only a gift.
  const free=!me.freeLimit;
  $('proCard').hidden=free||pro||!(me.billing||me.revolut);$('portal').hidden=!pro||!me.user.portal;
  $('donateCard').hidden=!(free&&me.revolut);if(me.revolut)$('donLink').href=me.revolut.link;
  $('planSec').hidden=$('proCard').hidden&&$('portal').hidden&&$('donateCard').hidden;
  $('proTerm').textContent=me.billing?'Отказваш по всяко време':'Плащаш веднъж за година, без автоматично подновяване';
  $('revOr').textContent=me.billing?'Или с Revolut':'Плащане с Revolut';
  $('byCard').hidden=!me.billing;$('byRevolut').hidden=!me.revolut;
  if(me.revolut)$('revLink').href=me.revolut.link;
  // The Revolut price is for a year; say so when the setting holds only the amount.
  const price=(me.revolut&&me.revolut.price)||'';
  $('revPrice').textContent=!price||/год|\//.test(price)?price:price+' / година';
  $('revPrice').hidden=!price;
  render();
}
async function act(method,url,body,done,onError){
  if(guest)return guestAct(method,url,body,done,onError);
  try{await api(method,url,body)}catch(e){if(e.status===401&&url!=='/api/delete-me')return show('login');(onError||say)(e.message);return false}
  await load();if(done)say(done);return true;
}

function render(){
  const t=total(),sorted=[...snaps].sort((a,b)=>a.date.localeCompare(b.date));
  $('total').textContent=eur(t);
  splitView();
  // The change for the month: against the last record before this month, otherwise the last earlier one.
  const past=[...sorted].reverse(),prev=past.find(s=>s.date<today().slice(0,8)+'01')||past.find(s=>s.date<today());
  const change=prev?t-prev.total:0;
  $('delta').textContent=prev?(change>0?'▲ +':change<0?'▼ ':'')+eur(change)+(prev.total>0?' ('+(change>0?'+':'')+num(change/prev.total*100)+'%)':'')+' спрямо '+bgDate(prev.date):'';
  goalView(t);

  const list=$('list');
  if(!list.contains(document.activeElement)){
    list.replaceChildren();
    if(!accounts.length)list.append(el('p','Още няма сметки. Натисни „Добави“.','mut'));
    [...accounts].sort((a,b)=>inEur(b)-inEur(a)).forEach(a=>{
      const row=el('div',null,'acc'),left=el('div');
      left.append(el('div',a.name,'name'),el('div',subtitle(a),'mut'));
      const old=days(a.updated);
      const stamp=el('div',old>30?'не е обновявана от '+bgDate(a.updated):'обновена '+bgDate(a.updated),old>30?'warn':'mut');
      if(old>30)stamp.prepend(icon('triangle-alert'));
      left.append(stamp);
      const inp=el('input',null,'money');inp.value=qty(a.balance,a.cur);inp.inputMode='decimal';inp.setAttribute('aria-label','Салдо на '+a.name);
      inp.onkeydown=e=>{if(e.key==='Enter')inp.blur()};
      inp.onchange=()=>{const v=parseAmount(inp.value,a.cur);if(!isFinite(v)){say('Невалидна сума.');inp.value=qty(a.balance,a.cur);return}say('');inp.blur();act('PUT','/api/accounts/'+a.id,{...a,balance:v},'Записано ✓')};
      const ed=el('button');ed.append(icon('pencil'));ed.setAttribute('aria-label','Редактирай '+a.name);ed.onclick=()=>openEd(a);
      const badge=el('div',null,'ico');badge.append(kindIcon(a.type));
      row.append(badge,left,inp,ed);
      const conf=el('button','✓ Още е вярно','sm');conf.onclick=()=>{conf.blur();act('PUT','/api/accounts/'+a.id,a,'Записано ✓')};
      if(old>30)left.append(conf);
      if(a.cur!=='EUR')row.append(el('div','= '+eur(inEur(a)),'mut money eur'));
      list.append(row);
    });
  }

  pie(t);
  const used=[...new Set(accounts.map(a=>a.cur))].filter(c=>rates.rates[c]);
  const price=c=>(c in METALS?'1 г '+METALS[c]:'1 '+c)+' = '+new Intl.NumberFormat('bg-BG',{maximumFractionDigits:4}).format(rates.rates[c])+' €';
  const fiat=used.filter(c=>!small(c)),coin=used.filter(c=>COINS.includes(c)),metal=used.filter(c=>c in METALS);
  $('ratesNote').textContent=[fiat.length&&'Курсове на ЕЦБ към '+bgDate(rates.date)+': '+fiat.map(price).join(', '),coin.length&&'Крипто цени от Coinbase: '+coin.map(price).join(', '),metal.length&&'Метали (световна борсова цена): '+metal.map(price).join(', ')].filter(Boolean).join('. ');
  runway(t);badges(t,sorted);
  $('remind').hidden=!accounts.length||sorted.some(s=>s.date.slice(0,7)===today().slice(0,7));

  const body=$('hist');body.replaceChildren();
  [...sorted].reverse().forEach(s=>{
    const i=sorted.indexOf(s),p=sorted[i-1],tr=el('tr');
    tr.append(el('td',bgDate(s.date)),el('td',eur(s.total)),el('td',p?(s.total>=p.total?'+':'')+eur(s.total-p.total):'—'));
    const td=el('td'),b=el('button','Изтрий','del');
    b.onclick=()=>{if(b.dataset.sure)act('DELETE','/api/snapshots/'+s.date);else{b.dataset.sure=1;b.textContent='Сигурен ли си?'}};
    td.append(b);tr.append(td);body.append(tr);
  });
  chart(sorted);
}

const SVG='http://www.w3.org/2000/svg';
const shape=(t,at)=>{const e=document.createElementNS(SVG,t);for(const k in at)e.setAttribute(k,at[k]);return e};
// Each kind keeps its own colour, whatever its share is.
const KIND_CLASS={'Банка':'k1','Брой':'k2','Инвестиции':'k3','Крипто':'k4','Благородни метали':'k6','Друго':'k5'};
function pie(t){
  const box=$('pie');box.replaceChildren();
  const by={};accounts.forEach(a=>by[a.type]=(by[a.type]||0)+inEur(a));
  const parts=Object.entries(by).filter(x=>x[1]>0).sort((a,b)=>b[1]-a[1]),sum=parts.reduce((s,x)=>s+x[1],0);
  if(!sum){box.append(el('p','Добави сметка и тук ще видиш къде са парите.','mut'));return}
  const svg=shape('svg',{viewBox:'0 0 120 120',role:'img','aria-label':'Разпределение по вид'}),legend=el('ul',null,'legend'),mid=el('div',null,'pie-mid');
  const pick=(k,v)=>{mid.replaceChildren(el('span',k,'mut'),el('b',Math.round(v/sum*100)+'%'))};
  let from=0;
  parts.forEach(([k,v])=>{
    const share=v/sum*100,gap=parts.length>1?.7:0;
    const seg=shape('circle',{cx:60,cy:60,r:46,fill:'none','stroke-width':20,pathLength:100,'stroke-dasharray':Math.max(share-gap,.4)+' '+(100-Math.max(share-gap,.4)),'stroke-dashoffset':-from,transform:'rotate(-90 60 60)',class:KIND_CLASS[k]||'k5'});
    seg.onpointerenter=seg.onclick=()=>pick(k,v);svg.append(seg);from+=share;
    const li=el('li'),dot=el('i',null,KIND_CLASS[k]||'k5'),name=el('span',k);name.prepend(kindIcon(k));
    li.append(dot,name,el('b',eur(v)),el('span',Math.round(v/sum*100)+'%','mut'));
    li.onpointerenter=li.onclick=()=>pick(k,v);legend.append(li);
  });
  pick(...parts[0]);
  const ring=el('div',null,'ring');ring.append(svg,mid);box.append(ring,legend);
}

function goalView(t){
  const body=$('goalBody');body.replaceChildren();
  if(goal)iconText($('goalBtn'),'pencil','Промени');else $('goalBtn').textContent='Постави цел';
  $('goalTitle').textContent=goal&&goal.name?goal.name:'Цел';
  if(!goal){body.append(el('p','Напиши колко искаш да събереш и виж колко ти остава.','mut'));return}
  const share=Math.max(0,Math.min(100,t/goal.target*100)),left=goal.target-t;
  const track=el('div',null,'progress'),fill=el('i');fill.style.width=share+'%';track.append(fill);
  track.setAttribute('role','progressbar');track.setAttribute('aria-valuenow',Math.round(share));track.setAttribute('aria-valuemin',0);track.setAttribute('aria-valuemax',100);
  const line=el('div',null,'top money');line.append(el('span',eur(t)+' от '+eur(goal.target)),el('b',Math.floor(share)+'%'));
  let text;
  if(left<=0)text='Постигна целта!';
  else{
    text='Остават '+eur(left);
    if(goal.due){
      const d=(Date.parse(goal.due)-Date.parse(today()))/864e5;
      text+=d>0?' · по '+eur(left/Math.max(1,Math.ceil(d/30.44)))+' на месец до '+bgDate(goal.due):' · срокът '+bgDate(goal.due)+' мина';
    }
  }
  body.append(line,track,el('div',text,'mut money'));
}
const goalForm=$('goalForm'),G=goalForm.elements;
$('goalBtn').onclick=()=>{
  goalForm.reset();$('gerr').textContent='';$('goalDel').hidden=!goal;
  if(goal){G['name'].value=goal.name||'';G.target.value=num(goal.target);G.due.value=goal.due||''}
  $('goalEditor').showModal();G.target.focus();
};
$('goalCancel').onclick=()=>$('goalEditor').close();
goalForm.onsubmit=async e=>{
  e.preventDefault();$('gerr').textContent='';
  const target=parse(G.target.value);
  if(!(target>0)){$('gerr').textContent='Въведи сума за целта.';return}
  if(await act('PUT','/api/goal',{name:G['name'].value.trim(),target,due:G.due.value||null},'Целта е записана ✓',m=>$('gerr').textContent=m))$('goalEditor').close();
};
$('goalDel').onclick=async()=>{if(await act('DELETE','/api/goal'))$('goalEditor').close()};

// Monthly spending stays in this browser, one value per profile; a guest's is not kept at all.
let guestSpend=0;
const spendKey=()=>'spend:'+(me&&me.user?me.user.email:'');
const getSpend=()=>{if(guest)return guestSpend;try{return Number(localStorage.getItem(spendKey()))||0}catch(e){return guestSpend}};
function runway(t){
  const spend=getSpend(),input=$('spend');
  if(document.activeElement!==input)input.value=spend?num(spend):'';
  const out=$('runway');out.replaceChildren();
  if(!spend||t<=0){out.append(el('p',spend?'Добави сметка, за да сметнем.':'Напиши колко харчиш на месец.','mut'));return}
  const span=v=>{const m=v/spend;return m>1200?'над 100 години':m>=24?num(Math.floor(m/12*10)/10)+' години':num(Math.floor(m*10)/10)+' месеца'};
  out.append(el('div',span(t),'big'));
  if(t/spend<=1200){const end=new Date();end.setDate(end.getDate()+Math.floor(t/spend*30.44));out.append(el('div','приблизително до '+new Intl.DateTimeFormat('bg-BG',{month:'long',year:'numeric'}).format(end),'mut'))}
  const cash=accounts.filter(a=>a.type==='Банка'||a.type==='Брой').reduce((s,a)=>s+inEur(a),0);
  if(Math.abs(cash-t)>.01)out.append(el('div','Само с парите в банка и в брой: '+span(Math.max(cash,0)),'mut'));
}
$('spend').onchange=()=>{
  const v=parse($('spend').value);guestSpend=v>0?v:0;
  if(!guest)try{localStorage.setItem(spendKey(),guestSpend)}catch(e){}
  $('spend').blur();runway(total());
};
// The total, told apart: ordinary money, precious metals and crypto.
function splitView(){
  const box=$('split');box.replaceChildren();
  // The currency decides first; an account kept in euro but filed as metals or crypto belongs with them too.
  const kindOf=a=>a.cur in METALS?'metal':COINS.includes(a.cur)?'crypto':a.type==='Благородни метали'?'metal':a.type==='Крипто'?'crypto':'money';
  const money=accounts.filter(a=>kindOf(a)==='money'),metal=accounts.filter(a=>kindOf(a)==='metal'),crypto=accounts.filter(a=>kindOf(a)==='crypto');
  if(!metal.length&&!crypto.length)return; // nothing to tell apart
  const sum=list=>list.reduce((s,a)=>s+inEur(a),0);
  const by=list=>{const m={};list.forEach(a=>m[a.cur]=(m[a.cur]||0)+(Number(a.balance)||0));return Object.entries(m)};
  const tile=(iconName,title,list,detail)=>{
    if(!list.length)return;
    const d=el('div',null,'tile'),head=el('div',null,'tile-h');head.append(icon(iconName),el('span',title));
    d.append(head,el('b',eur(sum(list))),el('span',detail,'tile-d'));box.append(d);
  };
  tile('banknote','В пари',money,money.length+(money.length===1?' сметка':' сметки'));
  tile('coins','Благородни метали',metal,by(metal).map(([c,v])=>c in METALS?METALS[c]+' '+grams(v)+' г':qty(v,c)+' '+c).join(', '));
  tile('bitcoin','Криптовалута',crypto,by(crypto).map(([c,v])=>qty(v,c)+' '+c).join(', '));
}
const badgeIcon=shape=>{const s=el('span',null,'badge-ico');s.append(icon(shape));return s};
function badges(t,sorted){
  const months=new Set(sorted.map(s=>s.date.slice(0,7))).size,kinds=new Set(accounts.filter(a=>inEur(a)>0).map(a=>a.type)).size;
  const part=goal?t/goal.target:0;
  const list=[
    ['sprout','Първа стъпка','Добави сметка',accounts.length>0],
    ['pin','Първи запис','Запиши общата сума',months>0],
    ['shopping-basket','Не всичко в една кошница','Пари в 3 различни вида',kinds>=3],
    ['target','С цел','Постави си цел',!!goal],
    ['calendar-days','Постоянство','Записи в 3 различни месеца',months>=3],
    ['flame','Половин година','Записи в 6 различни месеца',months>=6],
    ['trending-up','Нагоре','Повече пари от първия запис',months>1&&t>sorted[0].total],
    ['mountain','Наполовина','50% от целта',part>=.5],
    ['trophy','Успех','Постигни целта',part>=1],
  ];
  $('badgeCount').textContent=list.filter(b=>b[3]).length+' от '+list.length;
  const box=$('badges');box.replaceChildren();
  list.forEach(([shape,name,how,done])=>{
    const li=el('li',null,done?'done':'');
    li.append(badgeIcon(shape),el('b',name),el('span',done?'Спечелено ✓':how,'mut'));box.append(li);
  });
}
$('remindNow').onclick=()=>$('snapBtn').click();
// A monthly event for the phone's own calendar, so no e-mail is needed.
$('calBtn').onclick=()=>{
  const d=new Date();d.setDate(1);d.setMonth(d.getMonth()+1);
  const day=d.getFullYear()+String(d.getMonth()+1).padStart(2,'0')+'01';
  const ics=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//moite-pari//BG','BEGIN:VEVENT','UID:monthly@moite-pari','DTSTAMP:'+new Date().toISOString().replace(/[-:]|\.\d+/g,''),
    'DTSTART:'+day+'T100000','DURATION:PT15M','RRULE:FREQ=MONTHLY;BYMONTHDAY=1','SUMMARY:Моите пари: запиши сумата за месеца','DESCRIPTION:'+location.origin,
    'BEGIN:VALARM','TRIGGER:PT0M','ACTION:DISPLAY','DESCRIPTION:Моите пари','END:VALARM','END:VEVENT','END:VCALENDAR',''].join('\r\n');
  const a=el('a');a.href=URL.createObjectURL(new Blob([ics],{type:'text/calendar'}));a.download='moite-pari-napomnyane.ics';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
// Installing as an app. Chrome and Edge offer it through this event; iPhones only through the Share menu.
let installPrompt=null;
addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;$('installBox').hidden=false;$('installBtn').hidden=false});
$('installBtn').onclick=async()=>{if(!installPrompt)return;installPrompt.prompt();await installPrompt.userChoice;installPrompt=null;$('installBox').hidden=true};
addEventListener('appinstalled',()=>{$('installBox').hidden=true});
if(/iphone|ipad|ipod/i.test(navigator.userAgent)&&!navigator.standalone){$('installBox').hidden=false;$('iosHint').hidden=false}

function chart(data){
  const box=$('chart');box.replaceChildren();$('tip').textContent='';
  if(data.length<2){box.append(el('p','Бутонът записва общата сума с днешна дата. Записвай я веднъж в месеца: след втория запис тук ще има графика.','mut'));return}
  const NS='http://www.w3.org/2000/svg',W=Math.max(box.clientWidth,300),H=200;
  const S=(t,at)=>{const e=document.createElementNS(NS,t);for(const k in at)e.setAttribute(k,at[k]);return e};
  const svg=S('svg',{viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':'Обща сума във времето'});
  const max=Math.max(...data.map(d=>d.total),1)*1.1,min=Math.min(0,...data.map(d=>d.total));
  const t0=Date.parse(data[0].date),t1=Date.parse(data[data.length-1].date);
  const x=d=>56+(W-68)*(t1>t0?(Date.parse(d.date)-t0)/(t1-t0):.5),y=v=>10+(H-36)*(1-(v-min)/(max-min));
  [min,(min+max)/2,max].forEach(v=>{
    svg.append(S('line',{x1:56,x2:W-8,y1:y(v),y2:y(v),stroke:'var(--line)'}));
    const tx=S('text',{x:0,y:y(v)+4,fill:'var(--mut)','font-size':11});tx.textContent=new Intl.NumberFormat('bg-BG',{notation:'compact'}).format(v);svg.append(tx);
  });
  svg.append(S('polyline',{points:data.map(d=>x(d)+','+y(d.total)).join(' '),fill:'none',stroke:'var(--fill)','stroke-width':2}));
  data.forEach((d,i)=>{
    svg.append(S('circle',{cx:x(d),cy:y(d.total),r:4,fill:'var(--fill)',stroke:'var(--card)','stroke-width':2}));
    const hit=S('circle',{cx:x(d),cy:y(d.total),r:16,fill:'transparent',tabindex:0});
    const show=()=>{$('tip').textContent=bgDate(d.date)+': '+eur(d.total)};
    hit.onpointerenter=hit.onclick=hit.onfocus=show;svg.append(hit);
    if(i===0||i===data.length-1){const tx=S('text',{x:x(d),y:H-6,fill:'var(--mut)','font-size':11,'text-anchor':i?'end':'start'});tx.textContent=bgDate(d.date);svg.append(tx)}
  });
  box.append(svg);
}

const form=$('form'),F=form.elements;
// With a rate from the ECB there is nothing to type; the field stays for the days when it cannot be reached.
// The code of the chosen currency; for "other" it is what was typed (a known code typed in small letters still counts).
const curCode=()=>{if(F.cur.value!=='OTHER')return F.cur.value;const t=F.other.value.trim();return KNOWN.includes(t.toUpperCase())||/^[a-z]{2,6}$/.test(t)?t.toUpperCase():t};
const rateVis=()=>{
  const other=F.cur.value==='OTHER',cur=curCode(),mine=custom(cur),auto=mine?0:rates.rates[cur],metal=cur in METALS;
  $('otherL').hidden=!other;F.other.placeholder=F.type.value==='Благородни метали'?'напр. мед, бронз':F.type.value==='Крипто'?'напр. XRP':'напр. BGN, акции';
  $('rateL').hidden=cur==='EUR'||!!auto;$('rateText').textContent=mine?'Колко евро струва 1 '+(cur||'единица')+'?':'Колко евро е '+(metal?'1 грам ':'1 ')+(metal?METALS[cur]:cur)+'?';
  $('rateAuto').hidden=!auto&&!mine;$('rateAuto').textContent=mine?'За това няма автоматична цена. Въведи я ти и я променяй от молива, когато се промени.':auto?(metal?'1 г '+METALS[cur]:'1 '+cur)+' = '+String(auto).replace('.',',')+' € ('+(metal?'борсова цена':COINS.includes(cur)?'цена от Coinbase':'курс на ЕЦБ')+', обновява се сам)':'';
  $('unitL').hidden=!metal;if(!metal)F.unit.value='g';
  $('amountText').textContent=metal?'Колко '+(F.unit.value==='oz'?'тройунции':'грама')+' имаш':mine?'Колко '+(cur||'единици')+' имаш':COINS.includes(cur)?'Колко '+cur+' имаш':'Сума';
  F.balance.placeholder=metal?'напр. 2':mine?'напр. 100':COINS.includes(cur)?'напр. 0,015':'0,00';
};
// Tapping a filled amount selects it, so the new one is typed straight over it.
F.balance.onfocus=()=>setTimeout(()=>F.balance.select());
// Gold and silver go with their own kind, and that kind suggests gold when the currency is still the euro.
F.cur.onchange=()=>{setTimeout(()=>{if(F.cur.value==='OTHER'&&!F.other.value)F.other.focus()});if(F.type.value==='Банка')F.type.value=F.cur.value in METALS?'Благородни метали':COINS.includes(F.cur.value)?'Крипто':'Банка';rateVis()};
// A different kind takes back a crypto or metal currency that no longer fits it, and suggests its own when the currency is still the euro.
F.type.onchange=()=>{
  const c=F.cur.value,own=COINS.includes(c)?'Крипто':c in METALS?'Благородни метали':null;
  const t=F.type.value,unused=c==='OTHER'&&!F.other.value.trim()&&['Банка','Брой','Инвестиции'].includes(t); // "other" chosen but nothing typed yet
  if(c==='EUR'||unused||(own&&own!==t))F.cur.value=F.type.value==='Благородни метали'?'XAU':F.type.value==='Крипто'?'BTC':'EUR';
  rateVis();
};
F.unit.onchange=rateVis;F.other.oninput=rateVis;
function openEd(a){
  editing=a||null;form.reset();$('ferr').textContent='';
  if(a){F['name'].value=a.name;F.type.value=a.type;const listed=[...F.cur.options].some(o=>o.value===a.cur);F.cur.value=listed?a.cur:'OTHER';F.other.value=listed?'':a.cur;F.balance.value=qty(a.balance,a.cur);F.rate.value=a.rate?String(a.rate).replace('.',','):''}
  $('edTitle').textContent=a?'Редактиране на сметка':'Нова сметка';
  $('del').hidden=!a;$('del').textContent='Изтрий сметката';delete $('del').dataset.sure;
  rateVis();$('editor').showModal();F['name'].focus();
}
$('addBtn').onclick=()=>openEd();
$('cancel').onclick=()=>{$('editor').close()};
form.onsubmit=async e=>{
  e.preventDefault();
  const cur=curCode();
  if(F.cur.value==='OTHER'&&!cur){$('ferr').textContent='Напиши как се казва.';return}
  const entered=!editing&&!F.balance.value.trim()?0:parseAmount(F.balance.value,cur),balance=F.unit.value==='oz'?Math.round(entered*OUNCE*1e4)/1e4:entered,rate=cur==='EUR'?null:(custom(cur)?0:rates.rates[cur])||Number(F.rate.value.trim().replace(',','.'));
  $('ferr').textContent='';
  if(!isFinite(balance)){$('ferr').textContent='Невалидна сума.';return}
  if(rate!==null&&!(rate>0)){$('ferr').textContent='Въведи курс към евро.';return}
  say('');
  const body={name:F['name'].value.trim(),type:F.type.value,cur,balance,rate};
  if(await act(editing?'PUT':'POST','/api/accounts'+(editing?'/'+editing.id:''),body,'Записано ✓',m=>$('ferr').textContent=m))$('editor').close();
};
$('del').onclick=async()=>{const b=$('del');if(!b.dataset.sure){b.dataset.sure=1;b.textContent='Натисни пак за изтриване';return}if(await act('DELETE','/api/accounts/'+editing.id))$('editor').close()};
$('snapBtn').onclick=()=>act('POST','/api/snapshots',{},'Сумата за днес е записана ✓');
$('hideBtn').onclick=()=>{const h=document.body.classList.toggle('hide');iconText($('hideBtn'),h?'eye':'eye-off',h?'Покажи сумите':'Скрий сумите')};
// Pasted into Excel this becomes a ready table: one column per account, in its own currency and in euro, with a total.
$('copyBtn').onclick=async()=>{
  const FILL={'Банка':'#A9D08E','Брой':'#FFC000','Инвестиции':'#FFFF66','Крипто':'#9DC3E6','Благородни метали':'#F4B183','Друго':'#D9D9D9'};
  const esc=v=>String(v).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    const d=new Date(),date=d.getDate()+'.'+(d.getMonth()+1)+'.'+d.getFullYear(),all=accounts.reduce((s,a)=>s+inEur(a),0);
  const head=[date,...accounts.map(a=>a.name+' - '+a.cur)],own=['Сума',...accounts.map(a=>qty(a.balance,a.cur))],bgn=['В евро',...accounts.map(a=>eur(inEur(a)))];
  const cell=(v,a,big)=>'<td style="text-align:center;font-weight:bold;border:1px solid #555;padding:6px'+(a?';background:'+(FILL[a.type]||'#D9D9D9'):'')+(big?';font-size:16pt':'')+'">'+esc(v)+'</td>';
  const row=(r,big)=>'<tr>'+r.map((v,k)=>cell(v,k?accounts[k-1]:null,big&&k)).join('')+'</tr>';
  const html='<table style="border-collapse:collapse">'+row(head)+row(own,1)+row(bgn,1)+'<tr><td colspan="2" style="font-weight:bold">ОБЩО ВСИЧКО</td><td colspan="2" style="font-weight:bold;font-size:16pt">'+esc(eur(all))+'</td></tr></table>';
  const text=[head,own,bgn,['ОБЩО ВСИЧКО',eur(all)]].map(r=>r.join('\t')).join('\n');
  try{
    if(window.ClipboardItem)await navigator.clipboard.write([new ClipboardItem({'text/html':new Blob([html],{type:'text/html'}),'text/plain':new Blob([text],{type:'text/plain'})})]);
    else await navigator.clipboard.writeText(text);
    say('Копирано. Постави го в Excel.');
  }catch(e){say('Копирането не е позволено тук.')}
};
let rz;addEventListener('resize',()=>{clearTimeout(rz);rz=setTimeout(()=>chart([...snaps].sort((a,b)=>a.date.localeCompare(b.date))),150)});


const AUTH={login:['Вход','Влез'],register:['Регистрация','Създай профил'],forgot:['Забравена парола','Изпрати връзка'],reset:['Нова парола','Запази паролата']};
function show(m){
  mode=m;document.body.dataset.screen=m==='register'?'register':'login';$('app').hidden=true;$('auth').hidden=false;$('authErr').textContent='';
  const f=$('authForm').elements;
  $('authTitle').textContent=AUTH[m][0];$('authBtn').textContent=AUTH[m][1];
  $('emailL').hidden=m==='reset';f.email.disabled=m==='reset';
  $('passL').hidden=m==='forgot';f.password.disabled=m==='forgot';
  f.password.autocomplete=m==='login'?'current-password':'new-password';
  $('toLogin').hidden=m==='login'||m==='register';$('toForgot').hidden=m!=='login'||!canMail;
  $('tabs').hidden=!(m==='login'||m==='register');$('authTitle').hidden=!$('tabs').hidden;
  for(const [id,tab] of [['tabLogin','login'],['tabRegister','register']])$(id).setAttribute('aria-pressed',m===tab);
  $('humanBox').hidden=m==='reset';resetHuman();strength();
}
// "I am not a robot": ticking the box solves the server's small puzzle.
let proof=null,attempt=0;
function resetHuman(){proof=null;attempt++;$('human').checked=false;$('human').disabled=false;$('humanText').textContent='Не съм робот';$('humanBox').classList.remove('ok')}
async function solve(challenge,bits){
  const enc=new TextEncoder();
  for(let from=0;;from+=500){
    const hashes=await Promise.all(Array.from({length:500},(_,i)=>crypto.subtle.digest('SHA-256',enc.encode(challenge+'.'+(from+i)))));
    const i=hashes.findIndex(h=>new DataView(h).getUint32(0)>>>(32-bits)===0);
    if(i>=0)return from+i;
  }
}
$('human').onchange=async()=>{
  if(!$('human').checked)return resetHuman();
  const mine=++attempt;$('authErr').textContent='';$('human').disabled=true;$('humanText').textContent='Проверявам…';
  try{
    const c=await api('GET','/api/challenge');
    const solution=await solve(c.challenge,c.bits);
    if(mine!==attempt)return;
    proof={challenge:c.challenge,solution};$('humanText').textContent='Потвърдено ✓';$('humanBox').classList.add('ok');
  }catch(e){if(mine===attempt){resetHuman();$('authErr').textContent='Проверката не мина. Опитай пак.'}}
};
function strength(){
  const v=$('authForm').elements.password.value;
  $('strength').hidden=!(mode==='register'||mode==='reset')||!v;
  const score=v.length<8?0:1+(v.length>=12)+(/[a-zа-я]/.test(v)&&/[A-ZА-Я]/.test(v))+(/\d/.test(v)&&/[^\p{L}\d]/u.test(v));
  $('strengthBar').style.width=[15,40,60,80,100][score]+'%';
  $('strengthText').textContent=v.length<8?'Още '+(8-v.length)+' знака':['','Слаба','Средна','Добра','Силна'][score];
}
$('authForm').elements.password.oninput=strength;
$('eye').onclick=()=>{
  const i=$('authForm').elements.password,shown=i.type==='password';
  i.type=shown?'text':'password';$('eye').replaceChildren(icon(shown?'eye-off':'eye'));$('eye').setAttribute('aria-label',shown?'Скрий паролата':'Покажи паролата');
};
$('tabRegister').onclick=()=>show('register');$('tabLogin').onclick=()=>show('login');$('toLogin').onclick=()=>show('login');$('toForgot').onclick=()=>show('forgot');
$('guestRegister').onclick=$('guestRegister2').onclick=()=>show('register');$('guestLogin').onclick=$('guestLogin2').onclick=()=>show('login');
$('toGuest').onclick=()=>{if(guest){showApp();render()}else{history.replaceState(null,'','/');load()}};
$('authForm').onsubmit=async e=>{
  e.preventDefault();$('authErr').textContent='';
  const f=$('authForm').elements,body={email:f.email.value,password:f.password.value,token:resetToken,website:f.website.value,ref:REF,...proof};
  if(mode!=='reset'&&!proof){$('authErr').textContent='Отбележи „Не съм робот“ и изчакай отметката.';return}
  $('authBtn').disabled=true;
  try{
    await api('POST','/api/'+mode,body);
    if(mode==='forgot'){$('authErr').textContent='Ако има такъв профил, изпратихме имейл.';return}
    $('authForm').reset();history.replaceState(null,'','/');
    if(mode==='register'&&guest)await keepGuestData().catch(e=>say(e.message));
    await load();scrollTo(0,0);
  }catch(err){$('authErr').textContent=err.message;resetHuman()} // a solved puzzle works only once
  finally{$('authBtn').disabled=false}
};
$('revPaid').onclick=async()=>{
  const b=$('revPaid');b.disabled=true;
  try{await api('POST','/api/revolut-paid',{});b.textContent='Изпратено за проверка';$('revNote').textContent='Благодарим! Pro се активира до 24 часа.'}catch(e){say(e.message);b.disabled=false}
};
$('upgrade').onclick=async()=>{
  const b=$('upgrade');b.disabled=true;b.textContent='Отварям плащането…';
  try{location.href=(await api('POST','/api/checkout',{})).url}catch(e){say(e.message);b.disabled=false;b.textContent='Вземи Pro с карта'}
};
// Coming back with the browser's Back button must not leave the button stuck.
addEventListener('pageshow',()=>{$('upgrade').disabled=false;$('upgrade').textContent='Вземи Pro с карта'});
// After paying, Paddle tells the server a few seconds later, so look again until the plan changes.
async function awaitPro(){
  history.replaceState(null,'','/');
  for(let i=0;i<20;i++){
    await load();
    if(guest)return;
    if(me.user.plan==='pro')return say('Pro планът е активен. Благодарим!');
    say('Плащането е прието. Активираме Pro…');
    await new Promise(r=>setTimeout(r,2000));
  }
  say('Активирането се бави. Презареди след малко или ни пиши в чата.');
}
$('portal').onclick=async()=>{try{location.href=(await api('POST','/api/portal',{})).url}catch(e){say(e.message)}};
$('logout').onclick=async()=>{await api('POST','/api/logout',{});location.href='/'};
$('exportBtn').onclick=async()=>{
  const blob=new Blob([JSON.stringify(await api('GET','/api/export'),null,2)],{type:'application/json'});
  const a=el('a');a.href=URL.createObjectURL(blob);a.download='moite-pari.json';a.click();URL.revokeObjectURL(a.href);
};
$('copyEmail').onclick=async()=>{
  const label=$('copyEmail').querySelector('span');
  try{await navigator.clipboard.writeText(me.user.email);label.textContent='Копирано';setTimeout(()=>label.textContent='Копирай',2000)}
  catch(e){say('Копирането не е позволено тук. Маркирай имейла и го копирай.')}
};
$('delMe').onclick=()=>{$('delForm').reset();$('delErr').textContent='';$('delDialog').showModal();$('delForm').elements.password.focus()};
$('delCancel').onclick=()=>$('delDialog').close();
$('delForm').onsubmit=async e=>{
  e.preventDefault();$('delErr').textContent='';
  try{await api('POST','/api/delete-me',{password:$('delForm').elements.password.value});try{localStorage.removeItem(spendKey())}catch(e){}location.href='/'}catch(err){$('delErr').textContent=err.message}
};
// Password change: folded away until asked for.
const passForm=$('passForm'),newPass=passForm.elements.password;
const peek=(b,shown)=>{const i=b.previousElementSibling;i.type=shown?'text':'password';b.replaceChildren(icon(shown?'eye-off':'eye'));b.setAttribute('aria-label',shown?'Скрий паролата':'Покажи паролата')};
passForm.querySelectorAll('.peek').forEach(b=>b.onclick=()=>peek(b,b.previousElementSibling.type==='password'));
function passHint(){
  const n=newPass.value.length,out=$('passHint');
  out.classList.toggle('ok',n>=8);
  out.replaceChildren(...(n>=8?[icon('check'),'Дължината е достатъчна']:[n?'Още '+(8-n)+(8-n===1?' знак':' знака'):'']));
}
newPass.oninput=passHint;
function foldPass(open){
  passForm.hidden=!open;passForm.reset();$('passErr').textContent='';passHint();
  passForm.querySelectorAll('.peek').forEach(b=>peek(b,false));
  $('passBtn').setAttribute('aria-expanded',String(open));
}
$('passBtn').onclick=()=>{foldPass(passForm.hidden);if(!passForm.hidden)passForm.elements.current.focus()};
passForm.onsubmit=async e=>{
  e.preventDefault();$('passErr').textContent='';
  try{await api('POST','/api/password',{current:passForm.elements.current.value,password:newPass.value});foldPass(false);say('Паролата е сменена ✓')}
  catch(err){$('passErr').textContent=err.message}
};

// Bottom menu: everything stays on one page; a button jumps to its part and lights up while you are there.
const calmScroll=()=>matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth';
const part={home:()=>null,analysis:()=>$('pie').closest('.card'),profile:()=>guest?$('guestProfile'):$('profile')};
const tabs=[...document.querySelectorAll('#tabbar button')];
tabs.forEach(b=>b.onclick=()=>{
  const to=part[b.dataset.view]();
  if(to)to.scrollIntoView({behavior:calmScroll(),block:'start'});else scrollTo({top:0,behavior:calmScroll()});
});
function onScroll(){
  $('toTop').hidden=scrollY<400;
  if($('app').hidden)return;
  const line=innerHeight*.45,atEnd=innerHeight+scrollY>=document.documentElement.scrollHeight-4;
  const view=atEnd&&scrollY>0?'profile':part.profile().getBoundingClientRect().top<line?'profile':part.analysis().getBoundingClientRect().top<line?'analysis':'home';
  tabs.forEach(b=>b.dataset.view===view?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current'));
}
addEventListener('scroll',onScroll,{passive:true});
$('toTop').onclick=()=>scrollTo({top:0,behavior:calmScroll()});
if(location.hash.startsWith('#reset=')){resetToken=location.hash.slice(7);show('reset')}
else if(location.hash==='#paid')awaitPro();
else load();

// A puff of gold dust from "Вход" every 10 seconds, for whichever of the two buttons is on screen.
function goldDust(){
  if(document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const from=[$('guestLogin'),$('tabLogin')].find(b=>b.offsetParent);
  if(!from)return;
  const r=from.getBoundingClientRect();
  for(let i=0;i<28;i++){
    const p=el('i',null,'dust'),size=3+Math.random()*5,angle=Math.random()*Math.PI*2,far=18+Math.random()*42;
    const x=r.left+r.width*Math.random(),y=r.top+r.height*Math.random(),dx=Math.cos(angle)*far,dy=Math.sin(angle)*far;
    p.style.cssText=`left:${x}px;top:${y}px;width:${size}px;height:${size}px`;
    document.body.append(p);
    p.animate([{transform:'translate(0,0) scale(.4)',opacity:0},{transform:`translate(${dx*.7}px,${dy*.7}px) scale(1)`,opacity:1,offset:.3},{transform:`translate(${dx}px,${dy+22}px) scale(.2)`,opacity:0}],
      {duration:900+Math.random()*900,easing:'ease-out',fill:'forwards'}).onfinish=()=>p.remove();
  }
}
setTimeout(goldDust,1500);setInterval(goldDust,10000);

// Cards slide in softly the first time they are scrolled to. Only opacity and position move, which is cheap on weak phones.
if(window.IntersectionObserver&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
  const seen=new IntersectionObserver(entries=>entries.forEach(e=>{
    if(!e.isIntersecting)return;
    seen.unobserve(e.target);e.target.classList.add('in');
    // Both classes go afterwards, so the card is left exactly as it was.
    setTimeout(()=>e.target.classList.remove('rise','in'),500);
  }),{rootMargin:'0px 0px -30px 0px'});
  document.querySelectorAll('#app>.card').forEach(c=>{c.classList.add('rise');seen.observe(c)});
}
