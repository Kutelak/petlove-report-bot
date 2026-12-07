'use strict';
const assert=require('node:assert/strict');
const {aguardarAcessoTracking}=require('../services/tracking');
const config={tracking:{url:'https://losungdados.site/tracking/', navigationTimeoutMs:5000, loginTimeoutMs:5000}};
(async()=>{
  const originalNow=Date.now;
  let clock=1792566000000;
  Date.now=()=>clock;
  const state={ready:false,reloads:0,gotos:0};
  const page={
    url:()=> 'https://losungdados.site/tracking/',
    locator:(selector)=>({first(){return this;},async isVisible(){return selector==='#placaBusca'&&state.ready;},async innerText(){return state.ready?'Mapa de Frota':'429 Too Many Requests\nnginx/1.28.3 (Ubuntu)';}}),
    async reload(){state.reloads++;state.ready=true;return {status:()=>200,headers:()=>({})};},
    async goto(){state.gotos++;throw Error('não deveria navegar para login durante o 429');}
  };
  const logs=[];
  await assert.rejects(()=>aguardarAcessoTracking(page,config,s=>logs.push(s)),e=>e.code==='TRACKING_RATE_LIMIT');
  assert.equal(state.reloads,0,'429 deve iniciar espera, sem atualizar repetidamente');
  await assert.rejects(()=>aguardarAcessoTracking(page,config,()=>{}),e=>e.code==='TRACKING_RATE_LIMIT');
  assert.equal(state.reloads,0,'uma segunda placa não pode disparar reload dentro do cooldown');
  clock+=91000;
  assert.equal(await aguardarAcessoTracking(page,config,s=>logs.push(s)),true);
  assert.equal(state.reloads,1,'depois do prazo, apenas um reload recupera a página');
  assert(logs.some(s=>s.includes('429')));
  console.log('✅ Tracking: 429 detectado, cooldown compartilhado e recuperação com um único reload.');
  Date.now=originalNow;
})().catch(e=>{console.error(e);process.exitCode=1;});
