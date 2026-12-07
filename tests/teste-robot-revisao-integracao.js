'use strict';
// Integração do ciclo real e fallback real. Todos os acessos externos são mocks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { StateStore } = require('../lib/state');

const viagem = {
  protocolo:'PETL-TESTE', cavalo:'ABC1D23', motorista:'MOTORISTA TESTE', placasExibicao:['ABC1D23'],
  rota:'ORIGEM - DESTINO', statusOrigem:'Em andamento D1', statusReport:'Em andamento D1',
  tipoEtapa:'EM_ANDAMENTO', etapaDestino:1, fontePosicao:'TRACKING', baseDestino:'DESTINO', enderecoDestino:'Rua Teste'
};
let trackingCalls=0, requests=0, reports=0, photos=0, lockDelayMs=0, reportBehavior='confirmar';
const whatsapp = {
  withWhatsappLock:async(_page,job)=>{
    if(lockDelayMs){const delay=lockDelayMs;lockDelayMs=0;await new Promise(resolve=>setTimeout(resolve,delay));}
    return job();
  },
  baselineGrupo:async()=>new Set(),
  abrirGrupo:async()=>{}, listarMensagensAtuais:async()=>[],
  lerMensagensGrupo:async()=>[{dataId:'resposta-brk',direcao:'in',autor:'Base',texto:'ABC-1D23 -7.1,-35.2',pre:''}],
  enviarMensagemComMencao:async(_page,_group,_text,_config,_log,options)=>{requests++;await options.onBeforeSend();},
  enviarMensagem:async(_page,_group,_text,_config,_log,options)=>{
    reports++;
    if(reportBehavior==='pre_send_uma_vez' && reports===1) throw Object.assign(Error('UI ainda não pronta'),{code:'WHATSAPP_PRE_SEND'});
    await options.onBeforeSend();
    if(reportBehavior==='incerto') throw Object.assign(Error('DOM caiu após clique'),{code:'WHATSAPP_SEND_UNCERTAIN'});
  },
  enviarImagem:async()=>{photos++;throw Error('Este cenário não deve buscar evidências');}
};
const originalLoad = Module._load;
Module._load = function(request,parent,isMain) {
  if (/[\\/]services[\\/]/.test(parent?.filename || '')) {
    if(request==='./whatsapp') return whatsapp;
    if(request==='./tracking') return { buscarPosicaoTracking:async()=>{trackingCalls++;throw Object.assign(Error('HTTP 404'),{code:'TRACKING_HTTP_ERROR'});} };
    if(request==='./maps') return {
      calcularRotaOrigem:async()=>({distanceReport:'10 Km',durationReport:'15min',routeUrl:'https://www.google.com/maps/dir/teste'}),
      resolverCoordenadas:async()=>{throw Error('Coordenadas diretas dispensam rede');}
    };
    if(request==='./petlove') return { buscarViagens:async()=>[], selecionarViagensAtivas:()=>({viagens:[{...viagem}],ignoradas:[]}), etapaAtual:()=>null };
  }
  return originalLoad.apply(this,arguments);
};
let executarCiclo;
try { ({executarCiclo}=require('../services/cycle')); }
finally { Module._load=originalLoad; }

(async()=>{
  const prefix = path.join(__dirname,'.tmp-robot-integration-');
  const dir=fs.mkdtempSync(prefix);
  const state=new StateStore(path.join(dir,'state.json'));
  const config={arquivos:{estado:state.file},whatsapp:{grupoMeli:'TESTE',grupoBrk:'TESTE'},brk:{modo:'auto',intervaloLeituraMs:1000},reports:{maxTentativasPorCiclo:2,intervaloRetryMs:1000}};
  const executar=id=>executarCiclo({trackingPage:{},whatsappPage:{},mapsPage:{},config,state,cycleId:id,log:()=>{},deadline:new Date(Date.now()+10000),teste:true,avisarInicio:false});
  try {
    const bom=await executar('2026-10-23_1350');
    assert.equal(bom.enviados,1);assert.deepEqual(bom.faltantes,[]);
    assert.equal(trackingCalls,1);assert.equal(requests,1);assert.equal(reports,1);
    assert.equal(state.ensureCycle('2026-10-23_1350').reportsSent['PETL-TESTE'].positionSource,'BRK');
    assert.equal(state.ensureCycle('2026-10-23_1350').requests.length,1);
    console.log('✅ Ciclo integrado: Tracking 404 → um pedido BRK → placa com hífen → um report confirmado.');

    reportBehavior='incerto'; reports=0;
    const incerto=await executar('2026-10-23_1450');
    assert.equal(incerto.enviados,0);assert.equal(reports,1);
    assert.equal(state.reportDeliveryUncertain('2026-10-23_1450','PETL-TESTE'),true);
    await executar('2026-10-23_1450');
    assert.equal(reports,1,'reinício do mesmo ciclo não pode repetir entrega incerta');
    console.log('✅ Ciclo integrado: report incerto não é repetido no retry nem ao retomar o mesmo ciclo.');

    reportBehavior='pre_send_uma_vez'; reports=0;
    const recuperado=await executar('2026-10-23_1550');
    assert.equal(recuperado.enviados,1);assert.equal(reports,2);
    console.log('✅ Ciclo integrado: falha antes do clique permite retry e confirma o report uma única vez.');

    reportBehavior='confirmar'; reports=0;photos=0;lockDelayMs=1100;
    Object.assign(viagem,{tipoEtapa:'NA_ORIGEM',fontePosicao:'BASE',atualMeta:{lat:-7,lng:-34},enderecoAtual:'Rua Origem'});
    const manual=await executarCiclo({trackingPage:{},whatsappPage:{},mapsPage:{},config,state,
      cycleId:'MANUAL_PRAZO',log:()=>{},deadline:new Date(Date.now()+1000),teste:true,
      protocolosAlvo:['PETL-TESTE'],avisarInicio:false});
    assert.equal(manual.enviados,0);assert.equal(reports,0);assert.equal(photos,0);
    assert.deepEqual(state.ensureCycle('MANUAL_PRAZO').reportsSent,{});
    console.log('✅ Ciclo integrado: prazo manual vence na fila e impede iniciar texto/foto após obter o lock.');
  } finally {
    state.close?.();
    assert(path.resolve(dir).startsWith(prefix));
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
