'use strict';
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { StateStore } = require('../lib/state');
const { withWhatsappLock, enviarAvisoFiscal } = require('../services/whatsapp');
const { FiscalAlertMonitor, clockParts, withinCapture, beforeDeliveryCutoff,
  eligibleEvent, buildFiscalMessage, trackingLink } = require('../services/fiscalAlerts');

const date = t => new Date(`2026-10-14T${t}Z`); // Recife UTC-03
function ev(id, row, type='POSTO_FISCAL', iso='2026-10-14T17:59:00.000Z', photo=true) {
  return { id, row, eventType:type, recordedAt:iso, eventAt:iso, protocol:'PETL128',
    plate:'ZXI8J81', driver:'MOTORISTA DE TESTE', stage:2, base:'POSTO FISCAL',
    operator:'OPERADOR TESTE', hasEvidence:photo };
}
async function run() {
  assert.equal(withinCapture(date('09:59:59')), false);
  assert.equal(withinCapture(date('10:00:00')), true);
  assert.equal(withinCapture(date('17:59:59')), true);
  assert.equal(withinCapture(date('18:00:00')), false);
  assert.equal(beforeDeliveryCutoff(date('18:04:59')), true);
  assert.equal(beforeDeliveryCutoff(date('18:05:00')), false);
  assert.equal(clockParts(date('17:59:59')).day,'2026-10-14');
  assert.equal(eligibleEvent(ev('a',4), date('17:59:59')), true);
  assert.equal(eligibleEvent(ev('a',4,'CHEGADA_DESTINO'),date('17:59:59')),true);
  assert.equal(eligibleEvent(ev('a',4,'FINALIZAR','2026-10-14T18:00:00.000Z'),date('17:59:59')),false);
  assert.doesNotMatch(buildFiscalMessage(ev('x',3),true),/Registrado:|Evidência fotográfica anexada/);
  assert.match(buildFiscalMessage(ev('x',3),true),/\*Ocorrência:\* 14\/10\/2026 14:59/);
  assert.match(buildFiscalMessage({...ev('x',3),notes:'Posto de Motorista Exemplo F Pessoa; sem pendência',trackingUrl:'https://www.google.com/maps/search/?api=1&query=-7.1%2C-34.8'},false),/Observação do operador:\* Posto de Motorista Exemplo F Pessoa; sem pendência/);
  assert.match(buildFiscalMessage({...ev('x',3),notes:'Sem pendência'},false),/Localização do posto fiscal:\* indisponível/);
  assert.match(buildFiscalMessage({...ev('x',3,'CHEGADA_DESTINO'),base:'PetLog10\/PB'},false),/encerrar o manifesto referente a PetLog10\/PB/);
  assert.equal(trackingLink({placa:'ZXI8J81',coords:{lat:-7.1,lng:-34.8},positionAt:'2026-10-14T17:59:40Z'},ev('x',3),date('17:59:50')),
    'https://www.google.com/maps/search/?api=1&query=-7.1%2C-34.8');
  assert.equal(trackingLink({placa:'ZXI8J81',coords:{lat:-7.1,lng:-34.8},positionAt:'2026-10-14T17:20:00Z'},ev('x',3),date('17:59:50')),'');

  const codeContext=vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../AppsScript/Code.gs'),'utf8'),codeContext);
  const idx=codeContext.eventIndex_(),row=Array(vm.runInContext('EVENT_HEADERS.length',codeContext)).fill('');
  row[idx.eventType]='CHEGADA_DESTINO';row[idx.source]='DASHBOARD';row[idx.stage]=1;
  assert.equal(codeContext.fiscalAlertKindFromRow_(row,idx,4),'CHEGADA_DESTINO');
  assert.equal(codeContext.fiscalAlertKindFromRow_(row,idx,1),'','última base não gera aviso de chegada separado');
  row[idx.source]='APROVACAO_HUMANA:'+'a'.repeat(64);
  assert.equal(codeContext.fiscalAlertKindFromRow_(row,idx,4),'CHEGADA_DESTINO');
  row[idx.eventType]='ALTERACAO_STATUS';row[idx.source]='DASHBOARD_MANUAL';row[idx.newStatus]='POSTO FISCAL D2';
  assert.equal(codeContext.fiscalAlertKindFromRow_(row,idx,4),'POSTO_FISCAL');

  // Envios simultâneos compartilham a mesma aba: sem trocar conversa no meio.
  const sharedPage = {};
  const sequence = [];
  await Promise.all([
    withWhatsappLock(sharedPage, async () => {
      sequence.push('a1');
      await new Promise(resolve => setTimeout(resolve, 15));
      await withWhatsappLock(sharedPage, async () => sequence.push('aninhado'));
      sequence.push('a2');
    }),
    withWhatsappLock(sharedPage, async () => sequence.push('b'))
  ]);
  assert.deepEqual(sequence,['a1','aninhado','a2','b']);
  const late = await enviarAvisoFiscal(sharedPage,'Problemas Fiscais - PETLOVE',
    {podeEnviar:()=>false,texto:'NÃO DEVE ENVIAR',antesDoEnvio:()=>{throw new Error('não deveria tentar');}}, {},()=>{});
  assert.equal(late,false,'prazo é checado dentro do bloqueio do WhatsApp');

  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fiscal-test-'));
  try {
    const state=new StateStore(path.join(tmp,'reports.json'));
    let now=date('17:50:00');
    const clock=()=>now;
    const calls=[], sent=[];
    let currentMax=100;
    const mock = new FiscalAlertMonitor({
      config:{},state,whatsappPage:{},now:clock,log:()=>{},
      deps:{
        list: async (_config,args)=>{
          calls.push({...args});
          if (args.baseline) return {ok:true,cursor:currentMax,data:[],hasMore:false};
          const rows = args.afterRow < 105 ? [
            ev('A',101,'POSTO_FISCAL','2026-10-14T17:59:00.000Z',true),
            ev('B',102,'FINALIZAR','2026-10-14T17:59:30.000Z',true),
            ev('C',103,'FINALIZAR','2026-10-14T18:00:00.000Z',false),
            ev('D',104,'FINALIZAR','2026-10-14T09:00:00.000Z',false),
            ev('E',105,'FINALIZAR','2026-10-14T17:59:44.000Z',false)
          ] : [];
          return {ok:true,cursor:currentMax=105,data:rows,hasMore:false};
        },
        photo: async (_config,{row,eventId})=>{
          assert.ok([101,102].includes(row));
          return {ok:true,found:true,eventId,dataBase64:Buffer.from('fake-image').toString('base64'),mime:'image/jpeg'};
        },
        sendAlert: async (_page, group, payload)=>{
          assert.equal(group,'Problemas Fiscais - PETLOVE');
          if(!payload.podeEnviar()) return false;
          payload.antesDoEnvio();
          sent.push({group,text:payload.texto,mencao:payload.mencao,hasPhoto:!!payload.caminhoArquivo, exists:!!payload.caminhoArquivo&&fs.existsSync(payload.caminhoArquivo)});
          return true;
        }
      }
    });
    await mock.tick();
    assert.equal(state.getFiscalState().cursor,100,'primeira ativação deve criar baseline');
    assert.equal(sent.length,0,'nada antigo deve ser enviado no início');
    now=date('17:59:50');
    await mock.tick();
    await mock.deliveryPromise;
    assert.equal(sent.length,3,'duas fotos + texto válido');
    assert.equal(sent.filter(x=>x.hasPhoto).length,2);
    assert.ok(sent.filter(x=>x.hasPhoto).every(x=>x.exists));
    assert.ok(sent.some(x=>x.text.includes('VIAGEM FINALIZADA')));
    assert.ok(sent.filter(x=>x.text.includes('CHEGADA AO POSTO FISCAL')).every(x=>x.mencao==='Contato Fiscal Exemplo'));
    assert.ok(sent.filter(x=>x.text.includes('VIAGEM FINALIZADA')).every(x=>!x.mencao));
    assert.equal(state.getFiscalState().alerts.C,undefined,'não captura event às 15');
    assert.equal(state.getFiscalState().alerts.D,undefined,'não captura evento antigo');
    await mock.tick(); await mock.deliveryPromise;
    assert.equal(sent.length,3,'não duplica eventos');
    now=date('18:00:02');
    const n=calls.length;
    await mock.tick();
    assert.equal(calls.length,n,'nenhum acesso à API após 15h');
    state.upsertFiscalAlert({...ev('P',110,'FINALIZAR','2026-10-14T17:59:59.000Z',false),status:'pending'});
    now=date('18:03:00'); await mock.deliverPending();
    assert.equal(sent.length,4,'pode concluir pendência até 15:05');
    state.upsertFiscalAlert({...ev('Q',111,'FINALIZAR','2026-10-14T17:59:59.000Z',false),status:'pending'});
    now=date('18:05:00'); await mock.deliverPending();
    assert.equal(sent.length,4,'nunca começa envio após 15:05');
    now=new Date('2026-10-15T10:01:00.000Z');
    await mock.tick();
    assert.equal(state.getFiscalState().day,'2026-10-15');
    assert.equal(Object.keys(state.getFiscalState().alerts).length,0,'não atravessa o dia seguinte');
    await mock.stop();
    // Persistência: confirmação não pode ser perdida em reinícios.
    const reloaded=new StateStore(path.join(tmp,'reports.json'));
    assert.equal(reloaded.getFiscalState().cursor,105);
    const positionState=new StateStore(path.join(tmp,'position-reports.json'));
    positionState.resetFiscalDay('2026-10-14');
    const sentWithPosition=[];
    const positioned=new FiscalAlertMonitor({config:{},state:positionState,whatsappPage:{},trackingPage:{},
      now:()=>date('17:59:50'),log:()=>{},deps:{
        locate:async()=>({placa:'ZXI8J81',coords:{lat:-7.1,lng:-34.8},positionAt:'2026-10-14T17:59:40Z'}),
        sendAlert:async(_page,_group,payload)=>{payload.antesDoEnvio();sentWithPosition.push(payload.texto);return true}
      }});
    await positioned.deliverOne({...ev('LOC',120,'POSTO_FISCAL','2026-10-14T17:59:45Z',false),notes:'Posto de Motorista Exemplo F Pessoa, sem imposto'});
    assert.equal(sentWithPosition.length,1);
    assert.match(sentWithPosition[0],/Posto de Motorista Exemplo F Pessoa, sem imposto/);
    assert.match(sentWithPosition[0],/maps\/search\/\?api=1&query=-7.1%2C-34.8/);
    console.log('✅ Teste Fiscal: horários, baseline, fotos, eventos, deduplicação, 15:05, persistência e virada do dia.');
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
