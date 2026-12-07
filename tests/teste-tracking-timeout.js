'use strict';
const assert = require('node:assert/strict');
const { aguardarAcessoTracking } = require('../services/tracking');
const { monitorarFallback } = require('../services/brkFallback');

(async () => {
  let navigations=0,brkRequests=0,baselines=0;
  const page={
    url:()=> 'https://losungdados.site/tracking/',
    locator:()=>({first(){return this;},async isVisible(){return false;},async innerText(){return 'Serviço temporariamente indisponível';}}),
    async goto(){navigations++;return {status:()=>200,headers:()=>({})};}
  };
  await assert.rejects(
    ()=>aguardarAcessoTracking(page,{tracking:{loginTimeoutMs:5000,navigationTimeoutMs:5000}},()=>{}),
    error=>error.code==='TRACKING_TECHNICAL'
  );
  assert.equal(navigations,1,'página inoperante recebe uma recuperação, sem loop de refresh');

  let abriu=0;
  const erro404={
    url:()=> 'about:blank',
    locator:()=>({first(){return this;},async isVisible(){return false;},async innerText(){return '404 Not Found';}}),
    async goto(url){
      assert.equal(url,'https://losungdados.site/tracking/');
      abriu++;
      return {status:()=>404,headers:()=>({})};
    }
  };
  await assert.rejects(
    ()=>aguardarAcessoTracking(erro404,{tracking:{url:'https://losungdados.site/tracking/'}},()=>{}),
    error=>error.code==='TRACKING_HTTP_ERROR'
  );
  assert.equal(abriu,1,'404 deve ser detectado sem repetir a navegação');

  delete require.cache[require.resolve('../services/tracking')];
  const {aguardarAcessoTracking:acessoNovo} = require('../services/tracking');
  let atualizou=0, recuperado=false;
  const pagina404={
    url:()=> 'https://losungdados.site/tracking/',
    locator:()=>({first(){return this;},async isVisible(){return recuperado;},async innerText(){return recuperado?'Frota':'404 Not Found';}}),
    async reload(){atualizou++;recuperado=true;return {status:()=>200,headers:()=>({})};}
  };
  assert.equal(await acessoNovo(pagina404,{tracking:{}},()=>{}),true);
  assert.equal(atualizou,1,'página 404 deve receber um F5 controlado para testar recuperação');

  // O modo automático encurta a espera geral para 5s neste cenário, mas a
  // autenticação enviada deve poder concluir depois dessa janela.
  const agoraOriginal=Date.now;
  const inicio=agoraOriginal();
  let relogio=inicio, enviosLogin=0, verificacoes=0;
  const loginLento={
    url:()=> 'https://losungdados.site/tracking/login',
    locator:selector=>({
      first(){return this;},
      async isVisible(){
        if(selector==='#placaBusca'&&enviosLogin){
          verificacoes++;
          relogio+=4000;
          return verificacoes>=4;
        }
        return selector==='input[autocomplete="username"]'||
          selector==='input[type="password"]'||selector==='button[type="submit"]';
      },
      async innerText(){return 'Acesse o Tracking';},
      async fill(){},
      async click(){enviosLogin++;}
    }),
    async goto(){return {status:()=>200,headers:()=>({})};}
  };
  try {
    Date.now=()=>relogio;
    assert.equal(await acessoNovo(loginLento,{tracking:{
      url:'https://losungdados.site/tracking/',usuario:'teste',senha:'teste',
      loginTimeoutMs:5000,navigationTimeoutMs:5000
    }},()=>{}),true);
    assert.equal(enviosLogin,1,'login não deve ser reenviado em loop');
    assert(relogio-inicio>5000,'autenticação deve poder terminar após a espera geral');
  } finally {Date.now=agoraOriginal;}

  await monitorarFallback({
    config:{brk:{modo:'auto',intervaloLeituraMs:1000},whatsapp:{grupoBrk:'TESTE'}},
    state:{addRequest(){}},cycleId:'TESTE',log:()=>{},pendentes:new Set(['ZXE4C46']),
    deadline:new Date(Date.now()+150),
    onPosition:async()=>{},onTick:async()=>{},
    dependencias:{baseline:async()=>{baselines++;return new Set();},solicitar:async()=>{brkRequests++;},
      lerManual:()=>null,pausa:ms=>new Promise(resolve=>setTimeout(resolve,ms))}
  });
  assert.equal(baselines,1);
  assert.equal(brkRequests,1,'falha técnica precisa acionar BRK quando o Tracking não recupera');
  console.log('✅ Tracking: timeout/404, recuperação controlada e pedido BRK no fallback.');
})().catch(error=>{console.error(error);process.exitCode=1;});
