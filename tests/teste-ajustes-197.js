'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {StateStore} = require('../lib/state');
const {monitorarFallback} = require('../services/brkFallback');
const {buildFiscalMessage, FiscalAlertMonitor} = require('../services/fiscalAlerts');

async function run() {
  const code = fs.readFileSync(path.join(__dirname,'../AppsScript/Code.gs'),'utf8');
  const context = vm.createContext({console});
  new vm.Script(code, {filename:'Code.gs'}).runInContext(context);
  const ev = (before,at=Date.now()) => ({newStatus:'PERNOITE',previousStatus:before,stage:3,eventAtMs:at, recordedAt:new Date(at)});
  const restored = vm.runInContext('retornoPernoite_("PERNOITE", tripEvents, 3)', Object.assign(context,{tripEvents:[ev('EM ANDAMENTO D3')]}));
  assert.equal(restored.status,'EM ANDAMENTO D3');
  assert.equal(restored.stage,3);
  const action = vm.runInContext('buildActions_("PERNOITE",3,3,retornoPernoite_("PERNOITE",tripEvents,3))',context);
  assert.equal(action.find(x=>x.type==='RETOMAR_PERNOITE').label,'Retomar EM ANDAMENTO D3');
  assert.equal(vm.runInContext('alertaRetrocessoStatus_("EM ANDAMENTO D1","PERNOITE",tripEvents,3)',context).includes('distância'),true);
  assert.equal(vm.runInContext('alertaRetrocessoStatus_("EM ANDAMENTO D3","PERNOITE",tripEvents,3)',context),'');
  assert.equal(vm.runInContext('retornoPernoite_("PERNOITE",[],3)',context),null);
  assert.match(code,/confirmarRetrocesso !== true/, 'servidor deve exigir confirmação contra mudanças forjadas');
  console.log('✅ Pernoite reabre etapa real D3, retrocesso D1 exige confirmação, ausência de histórico não inventa etapa.');

  const frontend = fs.readFileSync(path.join(__dirname,'../AppsScript/Index.html'),'utf8');
  const scripts = [...frontend.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(x=>x[1]);
  for (const source of scripts) new vm.Script(source,{filename:'Index.html'});
  assert.match(frontend,/POSSÍVEL RETROCESSO DE ETAPA/);
  assert.match(frontend,/confirmarRetrocesso: retrocesso/);
  console.log('✅ HTML compila; modal manual apresenta confirmação antes de retroceder.');

  const message = buildFiscalMessage({eventType:'FINALIZAR',protocol:'PETL128',plate:'ZXI8J81',driver:'MOTORISTA EXEMPLO A',base:'PetLog14/CE',operator:'Operador Exemplo',eventAt:'2026-10-15T10:35:00.000Z',recordedAt:'2026-10-15T11:31:00.000Z'},true);
  assert.match(message,/Ocorrência:\* 15\/10\/2026 07:35/);
  assert.doesNotMatch(message,/Registrado|Evidência fotográfica anexada/);
  assert.equal(message.split('\n').filter(Boolean).length,7);
  console.log('✅ Fiscal: texto apenas com horário da ocorrência, formato solicitado.');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'petlove-test-197-'));
  const realNow=Date.now;
  try {
    const file=path.join(tmp,'reports.json');
    const state=new StateStore(file);
    const begin=new Date('2026-10-15T10:00:00.000Z').getTime();
    let fake=begin, requests=0;
    Date.now = () => fake;
    const config={whatsapp:{grupoBrk:'BRK TESTE', contatoBrkMencao:'Base Losung Express'},brk:{modo:'auto',intervaloLeituraMs:30000,intervaloRevisaoTrackingMs:120000,esperaMaximaMs:600000}};
    const simulate=async(cycleId) => monitorarFallback({config,state,cycleId,log:()=>{},pendentes:new Set(['ZXI8J81']),
      deadline:new Date(fake+60*60000), inicioCicloMs:fake, ausenciaConfirmada:['ZXI8J81'],
      protocolosPorPlaca:{ZXI8J81:['PETL128']},onPosition:async()=>{throw Error('não deveria haver posição')},
      onTracking:async()=>{throw Error('não encontrada')},
      dependencias:{baseline:async()=>new Set(),solicitar:async()=>{requests++},ler:async()=>[],abrir:async()=>{},
        lerManual:()=>null, pausa:async ms=>{fake+=ms;}}
    });
    const r1=await simulate('2026-10-15_0750');
    assert.deepEqual(r1.pendentes,['ZXI8J81']);
    assert.equal(requests,1,'somente um pedido dentro da janela de 10m');
    assert.equal(fake-begin,600000,'a espera total não pode ultrapassar 10min');
    const restoredState=new StateStore(file);
    assert.equal(restoredState.wasBrkAbsenceRequested('2026-10-15','PETL128','ZXI8J81'),true);
    await monitorarFallback({config,state:restoredState,cycleId:'2026-10-15_0850',log:()=>{},pendentes:new Set(['ZXI8J81']),
      deadline:new Date(fake+600000),ausenciaConfirmada:['ZXI8J81'],protocolosPorPlaca:{ZXI8J81:['PETL128']},
      onPosition:async()=>{},onTracking:async()=>{throw Error('sem posição')},
      dependencias:{baseline:async()=>new Set(),solicitar:async()=>{requests++},ler:async()=>[],abrir:async()=>{},lerManual:()=>null,pausa:async ms=>{fake+=ms;}}
    });
    assert.equal(requests,1,'não repetir pedido em outro ciclo/reinício no mesmo dia');
    await monitorarFallback({config,state:restoredState,cycleId:'2026-10-15_0950',log:()=>{},pendentes:new Set(['ZXK1B29']),
      deadline:new Date(fake+600000),protocolosPorPlaca:{ZXK1B29:['PETL137']},
      onPosition:async()=>{},onTracking:async()=>{throw Error('DOM em atualização')},
      dependencias:{baseline:async()=>new Set(),solicitar:async()=>{requests++},ler:async()=>[],abrir:async()=>{},lerManual:()=>null,pausa:async ms=>{fake+=ms;}}
    });
    assert.equal(requests,2,'erro técnico também aciona BRK quando o Tracking não fornece posição');
    console.log('✅ BRK: espera máxima 10min, uma solicitação por viagem/placa/dia, estado persistente, falha técnica com BRK.');

    // Simulação de WhatsApp que envia o texto e não confirma a fotografia.
    const fiscalState = new StateStore(path.join(tmp,'fiscal.json'));
    const fiscalEvent = {id:'EVENTO-197',row:13,protocol:'PETL127',plate:'ZXJ9B29',driver:'JOSE',
      eventType:'FINALIZAR',eventAt:'2026-10-15T11:35:00.000Z',recordedAt:'2026-10-15T12:40:00.000Z',
      operator:'Natan',base:'PetLog14/CE',hasEvidence:true,status:'pending'};
    fiscalState.upsertFiscalAlert(fiscalEvent);
    let tries=0, log='';
    const fiscal = new FiscalAlertMonitor({config:{},state:fiscalState,whatsappPage:{},now:()=>new Date('2026-10-15T13:00:00.000Z'),
      log:msg=>{log+=msg},deps:{
        photo:async()=>({found:true,dataBase64:Buffer.from('imagem').toString('base64'),mime:'image/jpeg'}),
        sendAlert:async (_page,_group,payload)=>{
          tries++;
          assert.equal(!!payload.caminhoArquivo,true);
          payload.antesDoEnvio();
          payload.aposTexto();
          payload.antesDaFoto();
          throw new Error('confirmação incerta da foto');
        }
      }});
    await fiscal.deliverOne(fiscalEvent);
    assert.equal(fiscalState.getFiscalState().alerts[fiscalEvent.id].status,'uncertain');
    assert.equal(fiscalState.getFiscalState().alerts[fiscalEvent.id].textAlreadySent,true);
    await fiscal.deliverPending();
    assert.equal(tries,1,'foto incerta jamais causa nova tentativa automática');
    assert.match(log,/O texto foi enviado/);
    console.log('✅ WhatsApp Fiscal: erro de foto mantém texto confirmado, registra incerteza e impede reenvio automático.');
  } finally {Date.now=realNow;fs.rmSync(tmp,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e);process.exitCode=1});
