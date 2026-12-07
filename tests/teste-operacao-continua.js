'use strict';
process.env.TZ='America/Recife';
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {StateStore}=require('../lib/state');
const {diaPermitido,cicloId}=require('../lib/utils');
const {nextEvent,runContinuousAgenda}=require('../services/continuousAgenda');
const {manualWindow,manualCutoff,cutoffDate,ManualReportMonitor}=require('../services/manualReportMonitor');
const {FiscalAlertMonitor,withinCapture,eligibleEvent}=require('../services/fiscalAlerts');
const {RobotPollCoordinator}=require('../services/robotPoll');
const {ShadowMonitor}=require('../services/shadowMonitor');
const config={operacao:{continua:true},diasSemanaAtivos:[1,2,3,4,5,6],
  horarios:['00:50','14:50','15:50','23:50'],checklist:{ativo:true,horario:'15:00'},
  meli:{ativo:true,url:'https://example.test/',horario:'12:00'}};
const at=s=>new Date(s+'-03:00');

async function run(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'continuous-'));
  try {
    const state=new StateStore(path.join(dir,'reports.json'));
    let now=at('2026-12-05T23:49:00');
    state.finishCycle(cicloId(now,'MELI_SNAPSHOT_1200'));
    state.finishCycle(cicloId(now,'CHECKLIST_APOS_1450'));
    const controller=new AbortController(),seen=[];
    const action=async event=>{
      seen.push({...event});
      if(event.kind==='report'){
        assert(event.deadline>event.date);
        assert(event.deadline-event.date<=45*60000);
      }
      if(event.kind==='report'&&event.date.getDate()===7&&event.label==='00:50')controller.abort();
    };
    let waits=0;
    await runContinuousAgenda({config,state,now:()=>now,signal:controller.signal,
      actions:{report:action,meli:action,checklist:action,handoff:action},
      wait:async ms=>{assert(++waits<4000);now=new Date(now.getTime()+ms);}});
    assert(seen.some(x=>x.kind==='report'&&x.date.getDay()===0&&x.label==='15:50'),'continua após as 15h no domingo');
    assert(seen.some(x=>x.kind==='report'&&x.date.getDate()===7&&x.label==='00:50'),'atravessa duas meias-noites');
    assert.equal(seen.filter(x=>x.kind==='meli').length,1,'MELI se repete no novo dia');
    assert.equal(seen.filter(x=>x.kind==='checklist').length,1,'checklist não encerra operação nem duplica');
    assert.notEqual(nextEvent(config,new StateStore(state.file),now).id,seen.at(-1).id,'reinício reconhece evento concluído');

    const failureController=new AbortController();let reportAfterFailure=false;
    now=at('2026-12-06T12:00:00');
    await runContinuousAgenda({config:{...config,horarios:['12:01']},state:new StateStore(path.join(dir,'failure.json')),
      now:()=>now,signal:failureController.signal,wait:async ms=>{now=new Date(now.getTime()+ms);},
      actions:{meli:async()=>{throw Error('Portal indisponível');},report:async()=>{reportAfterFailure=true;failureController.abort();},
        checklist:async()=>{},handoff:async()=>{}}});
    assert(reportAfterFailure,'falha persistente de MELI não bloqueia os reports');

    const night=at('2026-12-06T03:15:00');
    assert(diaPermitido(config,night));assert(manualWindow(night,config));assert(manualCutoff(night,config));
    assert.equal(cutoffDate(at('2026-12-06T23:59:00'),config).toISOString(),at('2026-12-07T00:12:00').toISOString());
    const shadow=new ShadowMonitor({config:{...config,arquivos:{estado:state.file},shadow:{}},whatsappPage:{},state,log:()=>{}});
    assert(shadow._withinWindow(night),'análise de mensagens funciona na madrugada de domingo');
    let completed;
    const monitor=new ManualReportMonitor({config,state,now:()=>night,log:()=>{},deps:{
      ping:async()=>{},claim:async()=>({data:{id:'night',protocol:'PETL1',claimToken:'claim'}}),
      ack:async(_cfg,result)=>{completed=result;}},execute:async()=>({enviados:1,faltantes:[]})});
    await monitor.tick();await monitor.stop();assert.equal(completed.status,'ENVIADO');

    let fiscalNow=at('2026-12-05T23:59:50'),delivered=0;
    const fstate=new StateStore(path.join(dir,'fiscal.json'));
    fstate.resetFiscalDay('2026-12-05');fstate.saveFiscalCursor(10);
    const pending={id:'midnight',row:11,eventType:'FINALIZAR',protocol:'PETL1',plate:'ABC1D23',recordedAt:fiscalNow.toISOString(),hasEvidence:false,status:'pending'};
    fstate.upsertFiscalAlert(pending);
    fiscalNow=at('2026-12-06T00:00:10');
    assert(withinCapture(fiscalNow,config));assert(eligibleEvent(pending,fiscalNow,config));
    const fiscal=new FiscalAlertMonitor({config,state:fstate,whatsappPage:{},now:()=>fiscalNow,log:()=>{},deps:{
      list:async(_cfg,args)=>{assert.equal(args.afterRow,10);assert(!args.baseline);return {data:[],cursor:11,hasMore:false};},
      sendAlert:async(_page,_group,payload)=>{assert(payload.podeEnviar());payload.antesDoEnvio();delivered++;return true;}}});
    await fiscal.tick();await fiscal.deliveryPromise;await fiscal.stop();
    assert.equal(delivered,1);assert.equal(fstate.getFiscalState().alerts.midnight.status,'confirmed');
    const restored=new StateStore(fstate.file);assert.equal(restored.getFiscalState().cursor,11);
    let params;
    const poll=new RobotPollCoordinator({config,state:restored,now:()=>night,deps:{request:async(_cfg,_api,_log,p)=>{
      params=p;return {manual:{ok:true,data:null},fiscal:{ok:true,data:[],cursor:11}};}}});
    await poll.poll();assert.equal(params.claim,'1');assert.equal(params.fiscal,'1');assert.equal(params.baseline,'');

    const properties=new Map();
    const context={Date,PropertiesService:{getScriptProperties:()=>({getProperty:k=>properties.get(k)||null})}};
    vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'../AppsScript/Code.gs'),'utf8'),context);
    assert(context.manualReportInWindow_(night));assert(context.manualReportBeforeCutoff_(night));
    properties.set('PETLOVE_OPERACAO_CONTINUA','false');
    context.Utilities={formatDate:()=> '2026-12-06 03:15:00'};
    assert.equal(context.manualReportInWindow_(night),false,'janela legada é opt-out explícito no servidor');
    console.log('OK 24/7: domingo, madrugada, dois dias, tarefas diárias, reinício, fila, central e fiscal sem perder pendência na meia-noite.');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
