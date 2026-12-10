'use strict';
// Loads Paddle only here. With ?_ptxn=... in the address Paddle opens the checkout by itself.
(async()=>{
  const $=id=>document.getElementById(id);
  const say=(text,busy)=>{$('payMsg').textContent=text;$('spin').hidden=!busy};
  const txn=new URLSearchParams(location.search).get('_ptxn');
  let paddle;try{paddle=(await(await fetch('/api/config')).json()).paddle}catch{}
  if(!paddle)return say('Плащанията още не са включени.');
  if(!txn)return say('Отвори приложението и натисни „Вземи Pro“.');
  const failed=()=>say('Плащането не се зареди. Провери връзката и презареди страницата.');
  say('Отварям сигурното плащане…',true);
  const slow=setTimeout(failed,20000);
  const onEvent=({name})=>{
    if(name==='checkout.loaded'){clearTimeout(slow);say('Попълни данните в прозореца за плащане.');$('again').hidden=true}
    if(name==='checkout.completed'){$('testCard').hidden=true;say('✅ Благодарим! Връщаме те в приложението…',true)}
    if(name==='checkout.closed'){say('Затвори прозореца. Нищо не е платено, ако не си потвърдил.');$('again').hidden=false}
    if(name==='checkout.error'){clearTimeout(slow);failed()}
  };
  const script=document.createElement('script');
  script.src='https://cdn.paddle.com/paddle/v2/paddle.js';
  script.onerror=failed;
  script.onload=()=>{
    $('testCard').hidden=!paddle.sandbox;
    if(paddle.sandbox)Paddle.Environment.set('sandbox');
    const theme=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';
    Paddle.Initialize({token:paddle.token,eventCallback:onEvent,
      checkout:{settings:{successUrl:location.origin+'/#paid',locale:'en',theme,variant:'one-page'}}});
    $('again').onclick=()=>{$('again').hidden=true;Paddle.Checkout.open({transactionId:txn})};
  };
  document.head.append(script);
})();
