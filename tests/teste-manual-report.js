'use strict';
// 100% local: NÃO chama Web App, NÃO abre WhatsApp e NÃO envia mensagens.
const assert=require('assert');
const fs=require('fs');
const path=require('path');
const vm=require('vm');
const {ManualReportMonitor,manualWindow,manualCutoff}=require('../services/manualReportMonitor');
const {clockParts}=require('../services/fiscalAlerts');
const {consultarApi}=require('../services/sheets');

const at = iso=>new Date(iso);
assert(manualWindow(at('2026-10-15T07:00:00-03:00')));
assert(manualWindow(at('2026-10-17T14:59:59-03:00'))); // sábado
assert(!manualWindow(at('2026-10-18T12:00:00-03:00'))); // domingo
assert(!manualWindow(at('2026-10-15T06:59:59-03:00')));
assert(!manualWindow(at('2026-10-15T15:00:00-03:00')));
assert(manualCutoff(at('2026-10-15T15:04:59-03:00')));
assert(!manualCutoff(at('2026-10-15T15:05:00-03:00')));
assert(clockParts(at('2026-10-15T07:01:00-03:00')).hhmmss==='07:01:00');

// Server Apps Script executado isoladamente com planilha e relógio simulados.
const code=fs.readFileSync(path.join(__dirname,'../AppsScript/Code.gs'),'utf8');
const begin=code.indexOf('// Pedidos manuais: solicitações por protocolo');
const end=code.indexOf('const PERF_CFG',begin);
assert(begin>0 && end>begin);
let now='2026-10-15T11:30:00-03:00',uuid=0;
const RealDate=Date;
class FakeDate extends Date { constructor(...args){super(...(args.length?args:[now]));} }
class Sheet {
  constructor(){this.rows=[];}
  getLastRow(){return this.rows.length;}
  setFrozenRows(){}
  appendRow(row){this.rows.push(row.slice());}
  getRange(row,col,rows=1,cols=1){
    const self=this;
    return {
      setValues(v){ v.forEach((values,r)=>values.forEach((item,c)=>{
        while(self.rows.length<row+r)self.rows.push([]);
        self.rows[row+r-1][col+c-1]=item;
      }));},
      getValues(){return Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>self.rows[row+r-1]?.[col+c-1]??''));},
      getDisplayValues(){return this.getValues().map(r=>r.map(x=>String(x||'')));}
    };
  }
}
const sheets={};
const ss={getSheetByName:n=>sheets[n]||null,insertSheet:n=>(sheets[n]=new Sheet())};
const utils={
  getUuid:()=>`req-${++uuid}`,
  formatDate:(date,tz,pattern)=>{
    const opts={timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'};
    const parts={};for(const part of new Intl.DateTimeFormat('en-GB',opts).formatToParts(date)){parts[part.type]=part.value;}
    if(pattern==='yyyy-MM-dd HH:mm:ss')return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
    if(pattern==='dd/MM HH:mm:ss')return `${parts.day}/${parts.month} ${parts.hour}:${parts.minute}:${parts.second}`;
    throw new Error('Padrão inesperado: '+pattern);
  }
};
const testProperties=new Map([['PETLOVE_OPERACAO_CONTINUA','false']]),testCache=new Map(); // Exercita também a compatibilidade com a janela antiga.
const ctx={Date:FakeDate,Utilities:utils,getSpreadsheet_:()=>ss,
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>testProperties.get(k)||null,setProperty(k,v){testProperties.set(k,v);},deleteProperty:k=>testProperties.delete(k),getProperties:()=>Object.fromEntries(testProperties)})},
  CacheService:{getScriptCache:()=>({get:k=>testCache.get(k)||null,put(k,v){testCache.set(k,v);},remove:k=>testCache.delete(k)})},
  LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}}),getUserLock:()=>({tryLock:()=>true,releaseLock(){}})},
  sanitizeOperator_:s=>{if(!String(s||'').trim())throw Error('operador');return String(s).trim();},
  findMonitorTripBasicByProtocol_:p=>p==='PETL137'?{status:'EM ANDAMENTO D2',plate:'ZXK1B29'}:null,
  isActiveStatus_:s=>s==='EM ANDAMENTO D2',normalizePlateInput_:s=>String(s||'').toUpperCase(),getOpenTransfer_:()=>null
};
vm.createContext(ctx); vm.runInContext(code.slice(begin,end),ctx);
const call=(method,arg)=>vm.runInContext(`${method}(${arg||''})`,ctx);
const r1=ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'});
assert(r1.ok && r1.status==='PENDENTE');
assert(sheets.SOLICITACOES_REPORT);
assert.throws(()=>ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'}),/Já existe solicitação/);
assert(ctx.getManualReportStatuses().requests.PETL137.status==='PENDENTE');
const claim=ctx.claimManualReport_().data;
assert(claim && claim.protocol==='PETL137' && claim.plate==='ZXK1B29');
assert.equal(ctx.claimManualReport_().data,null);
assert.throws(()=>ctx.finishManualReport_({id:claim.id,claimToken:'outro',status:'ENVIADO'}),/não está em processamento/);
ctx.finishManualReport_({id:claim.id,claimToken:claim.claimToken,status:'ENVIADO',detail:'Confirmado'});
assert(ctx.getManualReportStatuses().requests.PETL137.status==='ENVIADO');
const r2=ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'});
assert(r2.id!==r1.id,'Permite novo envio deliberado, mesmo após envio bem-sucedido');
const claim2=ctx.claimManualReport_().data;
assert.equal(claim2.id,r2.id);
ctx.finishManualReport_({id:claim2.id,claimToken:claim2.claimToken,status:'ENVIADO',detail:'Confirmado'});
now='2026-10-15T14:59:00-03:00';
const r3=ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'});
now='2026-10-15T15:01:00-03:00';
const claim3=ctx.claimManualReport_().data;
assert(claim3 && claim3.id===r3.id,'Pedido antes das 15h é capturado até 15h05');
ctx.finishManualReport_({id:claim3.id,claimToken:claim3.claimToken,status:'ENVIADO',detail:'Confirmado'});
now='2026-10-15T15:05:00-03:00';
assert.equal(ctx.claimManualReport_().data,null,'Não consulta pedidos depois de 15h05');
now='2026-10-15T15:00:00-03:00';
assert.throws(()=>ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'}),/07:00 às 15:00/);
assert.equal(ctx.claimManualReport_().data,null);
now='2026-10-18T09:00:00-03:00';
assert.throws(()=>ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'}),/07:00 às 15:00/);

// Em 24/7 o pedido sobrevive à troca de data, sem liberar duplicação.
testProperties.set('PETLOVE_OPERACAO_CONTINUA','true');
now='2026-12-05T23:59:00-03:00';
const overnight=ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'});
now='2026-12-06T00:01:00-03:00';
assert.throws(()=>ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'}),/Já existe solicitação/);
const overnightClaim=ctx.claimManualReport_().data;
assert.equal(overnightClaim.id,overnight.id);
ctx.finishManualReport_({id:overnightClaim.id,claimToken:overnightClaim.claimToken,status:'ENVIADO'});
now='2026-12-06T03:00:00-03:00';
assert(ctx.requestManualReport({protocol:'PETL137',operator:'Operador Teste'}).ok);

async function testMonitor(){
  let cur='2026-10-15T12:00:00-03:00';
  let pulled=0, ran=0, acked=[];
  let busy=false;
  const monitor=new ManualReportMonitor({
    config:{diasSemanaAtivos:[1,2,3,4,5,6]},state:{},trackingPage:{},whatsappPage:{},mapsPage:{},
    now:()=>new Date(cur),isBusy:()=>busy,log:()=>{},
    deps:{claim:async()=>{pulled++;return {ok:true,data:pulled===1?{id:'id123',protocol:'PETL137',claimToken:'claim123'}:null};},ack:async(_cfg,data)=>{acked.push(data);return {ok:true};}},
    execute:async params=>{ran++;assert.deepStrictEqual(params.protocolosAlvo,['PETL137']);assert.strictEqual(params.avisarInicio,false);assert(params.cycleId==='MANUAL_id123');return {enviados:1,faltantes:[]};}
  });
  busy=true;await monitor.tick();assert.equal(pulled,0);
  busy=false;await monitor.tick();assert.equal(pulled,1);assert.equal(ran,1);assert.equal(acked[0].status,'ENVIADO');
  cur='2026-10-15T15:00:00-03:00';await monitor.tick();assert.equal(pulled,2);assert.equal(ran,1);
  cur='2026-10-15T15:05:00-03:00';await monitor.tick();assert.equal(pulled,2);
  await monitor.stop();
  console.log('✅ Pedidos manuais: seg–sáb 07–15, confirmação 15:05, filas, bloqueio duplicado, envio repetido deliberado, claim e resultado.');
  console.log('✅ Monitor local: execução isolada por protocolo, espera se ciclo ocupado e bloqueio fora da janela.');
}
testMonitor().catch(e=>{console.error(e);process.exitCode=1;});
