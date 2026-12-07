'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { buscarPosicaoTracking } = require('../services/tracking');
const { monitorarFallback } = require('../services/brkFallback');

function fakePage({stale = false, placa = 'ZXE4C46', idadeMin = 0} = {}) {
  const state = { stale, query:'', card:false, reloads:0, gotoCount:0 };
  const page = {
    url: () => 'https://losungdados.site/tracking/',
    reload: async () => { state.stale = false; state.reloads++; },
    goto: async () => { state.gotoCount++; state.stale = false; },
    evaluate: async (fn, target) => {
      const found = !state.stale && state.query === target && target === placa;
      if (String(fn).includes('button.click()')) { if(found) state.card=true; return found; }
      return found ? '313' : '';
    },
    locator: selector => {
      const make = (sel, isRow = false) => ({
        first(){ return this; },
        async isVisible(){ return sel === '#placaBusca' || (sel === '#vehicleCard' && state.card) || (sel === 'button.locate-btn' && isRow); },
        async fill(text){ if (sel === '#placaBusca') state.query = text; },
        async count(){ return (!state.stale && sel.includes('button.locate-btn[data-index=')) ? 1 : 0; },
        locator(sub){ if (sub === 'xpath=ancestor::tr') return make('tr', true); if (sub === 'button.locate-btn') return make(sub, true); return make(sub); },
        async click(){ if (sel === 'button.locate-btn' && isRow) state.card = true; },
        async innerText(){
          switch(sel){
            case '#cardPlaca': return placa + '   ';
            case '#cardCoords': return '-8.000001, -35.000001';
            case '#cardHorarioPosicao': return new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'medium'}).format(new Date(Date.now() - idadeMin * 60000)).replace(',','');
            case '#cardPosicao': return 'PALMARES/PE';
            case '#cardMotorista': return 'MOTORISTA EXEMPLO C';
            case '#cardSituacaoVeiculo': return 'Movimento';
            case '#cardViagem': return 'ITAPEVA/MG - ABREU E LIMA/PE';
            default: return '';
          }
        },
        async getAttribute(name){ return sel === '#cardGoogleMaps' && name === 'href'
          ? 'https://www.google.com/maps/search/?api=1&query=-8.000001%2C-35.000001' : ''; }
      });
      return make(selector);
    }
  };
  return {page,state};
}

async function main(){
  const html = fs.readFileSync(path.join(__dirname,'..','tests','fixture-tracking.html'),'utf8');
  for(const s of ['id="placaBusca"','id="veiculosBody"','id="vehicleCard"','id="cardPlaca"','id="cardCoords"','data-index="313"']){
    assert(html.includes(s), `snapshot DOM precisa de ${s}`);
  }
  for(const plate of ['ZXE4C46','ZXI8J81','ZXJ9B29']) assert(html.includes(`class="plate">${plate}`),`Faltando ${plate}`);
  console.log('✅ Estrutura e placas verificadas no outerHTML fornecido.');

  const config={tracking:{lookupTimeoutMs:5000,maxTentativas:1,esperaFiltroMs:150, navigationTimeoutMs:10000}};
  const ultimaPosicao=fakePage({idadeMin:40});
  const found=await buscarPosicaoTracking(ultimaPosicao.page,'ZXE4C46',config,()=>{});
  assert.strictEqual(ultimaPosicao.state.reloads,0);
  assert.deepStrictEqual(found.coords,{lat:-8.000001,lng:-35.000001});
  assert(Date.now() - Date.parse(found.positionAt) >= 40 * 60000);
  console.log('✅ Consulta aceita a última posição, com 40 minutos, sem forçar refresh.');

  const stale=fakePage({stale:true});
  const logs=[];
  const recovered=await buscarPosicaoTracking(stale.page,'ZXE4C46',config,msg=>logs.push(msg));
  assert.strictEqual(stale.state.reloads,1);
  assert.strictEqual(recovered.placa,'ZXE4C46');
  assert(logs.some(s=>s.includes('recarregando')));
  console.log('✅ Sessão com snapshot antigo recarrega e encontra a placa.');

  const received=[]; let trackingCalls=0; let brkRequests=0;
  const brkConfig={
    arquivos:{estado:'/tmp/nonexistent-test-petlove-state.json'},
    whatsapp:{grupoBrk:'BRK TESTE', contatoBrkMencao:'Base Losung Express'},
    brk:{modo:'auto',intervaloLeituraMs:1000,timeoutPrimeiraRespostaMs:1200000,intervaloRevisaoTrackingMs:1000,maxTentativas:1}
  };
  const r=await monitorarFallback({
    config:brkConfig, state:{addRequest(){}}, cycleId:'TESTE', log:()=>{},
    pendentes:new Set(['ZXE4C46']),deadline:new Date(Date.now()+5000),inicioCicloMs:Date.now(),
    onPosition:async(plate,pos)=>received.push([plate,pos.source]),
    onTracking:async plate=>{ trackingCalls++; assert.strictEqual(plate,'ZXE4C46');return {coords:{lat:-8.000001,lng:-35.000001},origem:{lat:-8.000001,lng:-35.000001},source:'TRACKING'};},
    dependencias:{minIntervaloTrackingMs:1000,
      baseline:async()=>new Set(), solicitar:async()=>{brkRequests++}, abrir:async()=>{},ler:async()=>[],pausa:async(ms)=>new Promise(r=>setTimeout(r,ms)) }
  });
  assert.strictEqual(brkRequests,1);
  assert.strictEqual(trackingCalls,1);
  assert.deepStrictEqual(received,[['ZXE4C46','TRACKING']]);
  assert.deepStrictEqual(r.pendentes,[]);
  console.log('✅ Tracking recuperado durante espera BRK resolve posição sem segundo pedido.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
