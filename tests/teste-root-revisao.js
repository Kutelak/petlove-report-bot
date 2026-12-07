'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const {StateStore}=require('../lib/state');
const {RobotPollCoordinator}=require('../services/robotPoll');
const {FiscalAlertMonitor}=require('../services/fiscalAlerts');
class Sheet {
  constructor(name,rows=[],max=100){this.name=name;this.rows=rows;this.forms={};this.formats={};this.max=max;this.calls=[];}
  getName(){return this.name;}getLastRow(){return this.rows.length;}getLastColumn(){return 48;}getMaxRows(){return this.max;}
  getParent(){return {getId:()=> 'testbook'};}getSheetId(){return this.name==='CSV'?1:2;}setFrozenRows(){}
  insertRowsAfter(_row,count){this.max+=count;}
  appendRow(row){this.rows.push(row.slice());}
  getRange(row,col,height=1,width=1){
    const sh=this;this.calls.push({row,col,height,width});
    const collect=kind=>Array.from({length:height},(_,r)=>Array.from({length:width},(_,c)=>{
      const k=`${row+r}:${col+c}`,value=sh.rows[row+r-1]?.[col+c-1]??'';
      if(kind==='f')return sh.forms[k]||'';
      if(kind==='format')return sh.formats[k]||'General';
      return kind==='shown'?(sh.forms[k]?'':String(value)):value;
    }));
    const write=(values,kind)=>{if(sh.fail?.({row,col,values,kind}))throw Error('falha de escrita simulada');values.forEach((line,r)=>line.forEach((value,c)=>{
      const k=`${row+r}:${col+c}`;sh.rows[row+r-1]||=[];
      if(kind==='format')sh.formats[k]=value;
      else if(kind==='f'||typeof value==='string'&&value.startsWith('=')){sh.forms[k]=value;sh.rows[row+r-1][col+c-1]='';}
      else{sh.rows[row+r-1][col+c-1]=value;delete sh.forms[k];}
    }));};
    return {getValues:()=>collect('value'),getDisplayValues:()=>collect('shown'),getFormulas:()=>collect('f'),getFormulasR1C1:()=>collect('f'),getNumberFormats:()=>collect('format'),
      getFormula:()=>collect('f')[0][0],getValue:()=>collect('value')[0][0],getDisplayValue:()=>collect('shown')[0][0],getNumberFormat:()=>collect('format')[0][0],
      setValues(v){write(v);return this;},setValue(v){write([[v]]);return this;},setFormulasR1C1(v){write(v,'f');return this;},setFormula(v){write([[v]],'f');return this;},
      setNumberFormats(v){write(v,'format');return this;},setNumberFormat(v){write(Array.from({length:height},()=>Array(width).fill(v)),'format');return this;},
      clearContent(){write(Array.from({length:height},()=>Array(width).fill('')));},getA1Notation:()=>`${row}:${col}`};
  }
}
function utilities(){return {
  formatDate(d,_tz,pattern){const parts={};for(const p of new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(d))parts[p.type]=p.value;
    const date=`${parts.year}-${parts.month}-${parts.day}`,time=`${parts.hour}:${parts.minute}`;
    if(pattern==='yyyy-MM-dd')return date;if(pattern==='HH:mm:ss')return `${time}:${parts.second}`;if(pattern==='yyyy-MM-dd HH:mm')return `${date} ${time}`;if(pattern==="yyyy-MM-dd'T'HH:mm")return `${date}T${time}`;return `${parts.day}/${parts.month}/${parts.year} ${time}`;
  },parseDate:s=>new Date(s.replace(' ','T')+':00-03:00')};}
function testWeeklyAndChecklist(){
  const csv=new Sheet('CSV',[['PROTOCOLO'],[]]),ac=new Sheet('ACOMPANHAMENTO',Array.from({length:5},()=>[]));
  csv.rows[1][2]='VALOR EXPANDIDO';ac.rows[4][1]='FINANCEIRO';ac.forms['4:30']='=RC[-1]*2';
  const cache=new Map(),context=vm.createContext({console,Date,Utilities:utilities(),SpreadsheetApp:{flush(){}},CacheService:{getScriptCache:()=>({get:k=>cache.get(k),put:(k,v)=>cache.set(k,v)})},
    planCsvLayout_:()=>({sh:csv}),getProgramSheet_:()=>ac,csvCarretasFormula_:r=>`=IFERROR(M${r};"")`,csvFrotistaFormula_:r=>`=IFERROR(J${r}&M${r};"")`});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../AppsScript/ProgramacaoSemanal.gs'),'utf8'),context);
  context.__csv=csv;context.__ac=ac;vm.runInContext('planCsvLayout_=()=>({sh:__csv});getProgramSheet_=()=>__ac;',context);
  const eta=new Date('2026-10-23T08:00:00-03:00'),rec={protocol:'PETL900',origin:'A',destinations:['B'],tipologia:'3/4'};
  const saved=context.planFillCsv_(rec,2,eta,[new Date('2026-10-23T12:00:00-03:00')]);
  assert.equal(csv.rows[1][2],'VALOR EXPANDIDO');assert.equal(csv.rows[1][11],'3/4');assert(csv.forms['2:11'].includes('J2&M2'));
  context.planRestore_(saved);assert.equal(csv.rows[1][0],'');assert.equal(csv.rows[1][2],'VALOR EXPANDIDO');
  context.planFillAcomp_(rec,6);assert.equal(ac.rows[4][1],'FINANCEIRO');assert.equal(ac.rows[5][0],'PETL900');
  ac.rows[7]=['PETL903'];ac.rows[7][28]='Ag. programação';
  context.getHeaderMap_=()=>({});context.headerIdx_=()=>28;
  context.planFillAcomp_({...rec,protocol:'PETL903'},8);
  assert.equal(ac.rows[7][0],'PETL903','linha reservada conserva seu protocolo');
  assert.equal(ac.rows[7][28],'Ag. programação','status da reserva permanece intacto');
  assert.equal(ac.forms['6:30']||'',''); // modelo linha4 está fora do início financeiro autorizado (linha5)
  ac.forms['5:30']='=RC[-1]*2';context.planFillAcomp_({...rec,protocol:'PETL901'},7);assert.equal(ac.forms['7:30'],'=RC[-1]*2');
  const large=new Sheet('ACOMPANHAMENTO',[],4000);assert.equal(context.planEmptyRow_(large,5,1),5);assert(large.calls.every(c=>c.height<=100));
  const cancelAc=new Sheet('ACOMPANHAMENTO',Array.from({length:5},()=>[]));cancelAc.rows[4]=['PETL902','PROGRAMADO'];
  const cancelRow=['extra-1','PETL902','2026-10-23','EXTRA','A','B','TRUCK','','Operador','AGUARDANDO_CONFIRMACAO',eta,'','',''];
  const cancelLog=new Sheet('LOG',[Array(14).fill(''),cancelRow]);let sourceWrites=0,sourceStatus='PROGRAMADO',rawMonitor=[];
  context.planLog_=()=>cancelLog;context.getProgramSheet_=()=>cancelAc;context.sanitizeOperator_=x=>x;
  context.LockService={getScriptLock:()=>({waitLock(){},releaseLock(){}})};
  context.getEffectiveMonitorTrips_=()=>[{protocol:'PETL902',status:'PROGRAMADO'}];context.getMonitorTrips_=()=>rawMonitor;
  context.getHeaderMap_=()=>({});context.headerIdx_=()=>1;context.findProgramTripByProtocol_=()=>({protocol:'PETL902',status:'PROGRAMADO'});
  context.isProgrammedStatus_=s=>s==='PROGRAMADO';context.isFleetAssigned_=()=>false;context.PETLOVE_CFG={CANCEL_STATUS:'CANCELADO'};
  context.writeSourceStatus_=(_p,next)=>{sourceWrites++;sourceStatus=next;};
  context.cancelarProgramacaoPetLove({key:'extra-1',operator:'Operador'});
  assert.equal(sourceWrites,0,'source-only não tenta escrever protocolo inexistente no MONITORAMENTO');assert.equal(cancelAc.rows[4][1],'CANCELADO');assert.equal(cancelLog.rows[1][9],'CANCELADA');
  rawMonitor=[{protocol:'PETL902',status:'PROGRAMADO'}];cancelAc.rows[4][1]='PROGRAMADO';cancelLog.rows[1]=cancelRow.slice();cancelLog.rows[1][9]='AGUARDANDO_CONFIRMACAO';
  let failOnce=true;cancelLog.fail=({row,col})=>{if(row===2&&col===9&&failOnce){failOnce=false;return true;}return false;};
  assert.throws(()=>context.cancelarProgramacaoPetLove({key:'extra-1',operator:'Operador'}),/falha de escrita simulada/);
  assert.equal(sourceStatus,'PROGRAMADO');assert.equal(cancelAc.rows[4][1],'PROGRAMADO');assert.equal(cancelLog.rows[1][9],'AGUARDANDO_CONFIRMACAO');
  const head=['DATA','PROTOCOLO','OBSERVACAO','OPERADOR','ALTERADO_EM'],sh=new Sheet('OBS',[head,['2026-10-23','PETL1','mudança recente','A',eta],['2026-10-23','PETL2','antiga B','B',eta]]);
  class FixedDate extends Date{constructor(...args){super(...(args.length?args:['2026-10-23T10:00:00-03:00']));}}
  const ss={getSheetByName:()=>sh},ctx=vm.createContext({console,Date:FixedDate,Utilities:utilities(),getSpreadsheet_:()=>ss,sanitizeOperator_:x=>x,
    getMonitorTrips_:()=>[{protocol:'PETL1',status:'EM ANDAMENTO D1'},{protocol:'PETL2',status:'EM ANDAMENTO D1'}],isActiveStatus_:()=>true,LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../AppsScript/ChecklistObservacoes.gs'),'utf8'),ctx);
  assert.throws(()=>ctx.salvarObservacoesChecklistPetLove({operator:'A',day:'2026-10-23',notas:{PETL1:'sobrescrever'},originalNotas:{PETL1:'antiga A'}}),/CONFLITO/);
  ctx.salvarObservacoesChecklistPetLove({operator:'B',day:'2026-10-23',notas:{PETL2:'nova B'},originalNotas:{PETL2:'antiga B'}});
  assert.equal(sh.rows[1][2],'mudança recente');assert.equal(sh.rows[2][2],'nova B');
  ctx.salvarObservacoesChecklistPetLove({operator:'B',notas:{PETL2:''},originalNotas:{PETL2:'nova B'}});assert.equal(sh.rows[2][2],'');assert.equal(sh.rows[1][2],'mudança recente');
  assert.throws(()=>ctx.salvarObservacoesChecklistPetLove({operator:'B',day:'2026-10-22',notas:{}}),/dia/);
  console.log('Programação em blocos preserva fórmulas/financeiro e rollback; checklist mescla diferenças e recusa conflitos.');
}
async function testPolling(){
  const state={getFiscalState:()=>({day:'2026-10-23',cursor:8})},now=()=>new Date('2026-10-23T10:00:00-03:00');
  let requests=0;
  const coordinator=new RobotPollCoordinator({config:{},state,now,deps:{request:async(_cfg,mode,_log,params)=>{assert.equal(mode,'robot_poll');requests++;await Promise.resolve();return {ok:true,manual:{ok:true,data:params.claim==='1'?{id:'j1',protocol:'P'}:null},fiscal:{ok:true,cursor:8,data:[],hasMore:false}};}}});
  const [fiscal,job]=await Promise.all([coordinator.fiscal({}, {afterRow:8,limit:200},()=>{}),coordinator.claim({},()=>{})]);
  assert.equal(requests,1);assert.equal(job.data.id,'j1');assert.equal(fiscal.cursor,8);assert.equal((await coordinator.claim({},()=>{})).data,null);coordinator.jobDone(job.data);
  let attempts=0;const ids=[];
  const retry=new RobotPollCoordinator({config:{},state,now,deps:{request:async(_c,_m,_l,p)=>{ids.push(p.requestId);if(!attempts++)throw Error('timeout');return {ok:true,manual:{ok:true,data:null},fiscal:{ok:true,cursor:8,data:[]}};}}});
  await assert.rejects(()=>retry.poll(),/timeout/);await retry.poll();assert.equal(ids[0],ids[1]);
  let legacy=0;const old=new RobotPollCoordinator({config:{},state,now,deps:{request:async()=>{throw Error('unknown_api');},claim:async()=>{legacy++;return {ok:true,data:null};}}});
  await old.claim({},()=>{});assert.equal(old.enabled,false);assert.equal(legacy,1);
  let version=0;const partialIds=[];const partial=new RobotPollCoordinator({config:{},state,now,deps:{request:async(_c,_m,_l,p)=>{partialIds.push(p.requestId);return {ok:true,manual:version++?{ok:true,data:null}:{ok:false,error:'temporária'},fiscal:{ok:true,cursor:8,data:[]}};}}});
  const data=await partial.fiscal({}, {afterRow:8},()=>{});assert.equal(data.cursor,8);await assert.rejects(()=>partial.claim({},()=>{}),/temporária/);await partial.poll({force:true});assert.equal(partialIds[0],partialIds[1]);
  const offsets=[],requestIds=[];
  const manualFailure=new RobotPollCoordinator({config:{},state,now,deps:{request:async(_c,_m,_l,p)=>{offsets.push(p.afterRow);requestIds.push(p.requestId);return {ok:true,manual:{ok:false,error:'fila indisponível'},fiscal:{ok:true,cursor:Number(p.afterRow)+1,data:[]}};}}});
  for(let cursor=1;cursor<=3;cursor++){const response=await manualFailure.fiscal({}, {afterRow:cursor},()=>{});assert.equal(response.cursor,cursor+1);}
  assert.deepEqual(offsets,[1,2,3]);assert.equal(new Set(requestIds).size,1,'recupera claim com mesmo id sem congelar cursor fiscal');
  console.log('Consulta combinada compartilha chamadas, recupera mesmo requestId e suporta Web App anterior/falhas parciais.');
}
async function testStateAndFiscal(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'root-state-')),file=path.join(dir,'state.json');
  try{
    const st=new StateStore(file);let writes=0;const rename=fs.renameSync;fs.renameSync=(...args)=>{writes++;return rename(...args);};
    try{st.batch(()=>{st.setRouteStage('P1','ABC1D23',1);st.setRouteStage('P2','ABC1D24',2);});assert.equal(writes,1);st.setRouteStage('P1','ABC1D23',1);assert.equal(writes,1);}finally{fs.renameSync=rename;}
    st.reserveReport('test','P1');assert(new StateStore(file).reportDeliveryUncertain('test','P1'));st.finishReportDelivery('test','P1','pre_send_failed');assert.equal(st.reportDeliveryUncertain('test','P1'),false);
    st.reserveBrkRequest('2026-10-23_1050',['ABC1D23'],{ausenciaConfirmada:['ABC1D23'],protocolosPorPlaca:{ABC1D23:['P1']}});
    assert(st.wasBrkAbsenceRequested('2026-10-23','P1','ABC1D23'));st.finishBrkRequest('2026-10-23_1050',['ABC1D23'],{status:'pre_send_failed'});assert.equal(st.wasBrkAbsenceRequested('2026-10-23','P1','ABC1D23'),false);
    st.resetFiscalDay('2026-10-23');st.upsertFiscalAlert({id:'F',row:2,eventType:'FINALIZAR',hasEvidence:false,status:'pending',recordedAt:'2026-10-23T14:59:00-03:00'});
    let sends=0;const fiscal=new FiscalAlertMonitor({config:{},state:st,now:()=>new Date('2026-10-23T15:01:00-03:00'),whatsappPage:{},deps:{list:async()=>{throw Error('não capturar após15h');},sendAlert:async(_p,_g,payload)=>{payload.antesDoEnvio();sends++;return true;}}});
    await fiscal.tick();assert.equal(sends,1);await fiscal.tick();assert.equal(sends,1);
    console.log('Estado agrupa gravações, mantém reservas duráveis e fiscal conclui pendências até15h05.');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
(async()=>{testWeeklyAndChecklist();await testPolling();await testStateAndFiscal();})().catch(error=>{console.error(error);process.exitCode=1;});
