'use strict';
// Loads Paddle only here. With ?_ptxn=... in the address Paddle opens the checkout by itself.
(async()=>{
  const msg=document.getElementById('payMsg'),say=text=>{msg.textContent=text};
  let paddle;try{paddle=(await(await fetch('/api/config')).json()).paddle}catch{}
  if(!paddle)return say('Плащанията още не са включени.');
  const script=document.createElement('script');
  script.src='https://cdn.paddle.com/paddle/v2/paddle.js';
  script.onerror=()=>say('Плащането не се зареди. Провери връзката и опитай пак.');
  script.onload=()=>{
    if(paddle.sandbox)Paddle.Environment.set('sandbox');
    Paddle.Initialize({token:paddle.token,checkout:{settings:{successUrl:location.origin+'/#paid',locale:'en'}}});
    say(location.search.includes('_ptxn=')?(paddle.sandbox?'Тестов режим: не се таксуват истински пари.':'Попълни данните в прозореца за плащане.'):'Отвори приложението и натисни „Вземи Pro“.');
  };
  document.head.append(script);
})();
