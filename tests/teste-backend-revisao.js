'use strict';
// Somente VM e memória: não abre navegador, rede, planilhas ou WhatsApp.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../AppsScript/Code.gs'),'utf8');
class Sheet {
  constructor(name,rows=[]){this.name=name;this.rows=rows.map(r=>r.slice());this.reads=0;this.writes=0;this.styles=0;this.capacity=100;this.columns=50;this.fail=null;}
  getName(){return this.name;}getLastRow(){return this.rows.length;}getLastColumn(){return Math.max(1,...this.rows.map(r=>r.length));}
  getMaxRows(){return this.capacity;}getMaxColumns(){return this.columns;}
  insertRowsAfter(_at,n){this.capacity+=n;}insertColumnsAfter(_at,n){this.columns+=n;}
  setFrozenRows(){this.styles++;}setColumnWidth(){this.styles++;}setColumnWidths(){this.styles++;}
  appendRow(row){this.getRange(this.rows.length+1,1,1,row.length).setValues([row]);}
  deleteRow(row){this.rows.splice(row-1,1);}
  getRange(row,col,n=1,w=1){
    const sh=this;if(typeof row==='string'){row=1;col=1;n=sh.capacity;w=2;}
    const range={getValues(){sh.reads++;return Array.from({length:n},(_,r)=>Array.from({length:w},(_,c)=>sh.rows[row+r-1]?.[col+c-1]??''));},
      getDisplayValues(){return this.getValues().map(r=>r.map(v=>v instanceof Date?v.toISOString():String(v??'')));},
      getValue(){return this.getValues()[0][0];},getDisplayValue(){return this.getDisplayValues()[0][0];},getFormula(){return '';},
      getA1Notation(){return `${row}:${col}`;},setNumberFormat(){sh.styles++;return this;},
      setValues(values){if(sh.fail&&sh.fail({row,col,n,w,values})){sh.fail=null;throw Error('falha simulada '+sh.name);}sh.writes++;for(let r=0;r<values.length;r++){while(sh.rows.length<row+r)sh.rows.push([]);for(let c=0;c<values[r].length;c++)sh.rows[row+r-1][col+c-1]=values[r][c];}return this;},
      setValue(v){return this.setValues([[v]]);},clearContent(){return this.setValues(Array.from({length:n},()=>Array(w).fill('')));},
      setBackground(){sh.styles++;return this;},setFontColor(){sh.styles++;return this;},setFontWeight(){sh.styles++;return this;}};return range;
  }
}
function environment(){
  const properties={},cache=new Map(),sheets={},metrics=[];let uuid=0,locked=false;
  const props={getProperties:()=>({...properties}),getProperty:k=>properties[k]??null,setProperty(k,v){properties[k]=String(v);return this;},deleteProperty(k){delete properties[k];return this;}};
  const ss={getSheetByName:n=>sheets[n]||null,insertSheet:n=>(sheets[n]=new Sheet(n)),getSpreadsheetTimeZone:()=> 'America/Recife'};
  const RealDate=Date;class Clock extends RealDate{constructor(...args){super(...(args.length?args:['2026-10-23T11:30:00Z']));}static now(){return new Clock().getTime();}}
  const userLock={waitLock(){},tryLock(){return true;},releaseLock(){}};
  const ctx={console:{log:x=>metrics.push(x),warn(){},error(){}},Date:Clock,Utilities:{getUuid:()=>`uuid-${++uuid}`,sleep(){},base64Decode:s=>Array.from(Buffer.from(s,'base64')),
    formatDate(d,tz,pattern){const p={};for(const part of new Intl.DateTimeFormat('en-GB',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(d))p[part.type]=part.value;
      if(pattern==='yyyy-MM-dd HH:mm:ss')return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
      if(pattern==='dd/MM HH:mm:ss')return `${p.day}/${p.month} ${p.hour}:${p.minute}:${p.second}`;
      if(pattern==='yyyy-MM-dd')return `${p.year}-${p.month}-${p.day}`;return d.toISOString();}},
    PropertiesService:{getScriptProperties:()=>props},CacheService:{getScriptCache:()=>({get:k=>cache.get(k)||null,put:(k,v)=>cache.set(k,v),remove:k=>cache.delete(k)})},
    LockService:{getUserLock:()=>userLock,getScriptLock:()=>({waitLock(){locked=true;},releaseLock(){locked=false;}})},SpreadsheetApp:{flush(){},openById:()=>ss}};
  vm.createContext(ctx);vm.runInContext(source,ctx);ctx.getSpreadsheet_=()=>ss;
  return {ctx,ss,sheets,props,properties,cache,metrics,isLocked:()=>locked,seed(name,headers,rows=[]){sheets[name]=new Sheet(name,[Array.from(headers),...rows]);return sheets[name];},constant:name=>vm.runInContext(name,ctx)};
}
const fixture=()=>({protocol:'PETL1',status:'EM ANDAMENTO D1',driver:'MOTORISTA TESTE',cpf:'111.222.333-44',plate:'ABC1D23',trailer1:'-',trailer2:'-',tipologia:'TRUCK',frotista:'FROTA',origin:'PE',destinations:['AL'],etaDates:[],etaDisplays:[],dataColetaDate:new Date('2026-10-23T03:00Z')});
function testSchemaMemo(){const e=environment(),c=e.ctx;const headers=e.constant('EVENT_HEADERS');const sh=e.seed('EVENTOS_OPERACAO',headers,[]);
  c.getEvents_(e.ss);c.getEvents_(e.ss);assert.equal(sh.writes,0);assert.equal(sh.styles,0);assert.equal(sh.reads,1,'cabeçalho validado uma vez e nenhum dado quando vazio');
  const row=Array(headers.length).fill('');row[0]='e1';row[4]='PETL1';row[18]='SIM';sh.rows.push(row);c.invalidateOperationMemo_();c.getEvents_(e.ss);c.getAuditEvents_(e.ss);
  assert.equal(sh.reads,3,'cabeçalho e histórico compartilhados entre consulta e auditoria');assert.equal(sh.styles,0);
  for(const [name,h]of [['SM_OPERACAO',e.constant('SM_HEADERS')],['PROGRAMACAO_OPERACAO',e.constant('PROGRAM_OP_HEADERS')]]){const sheet=e.seed(name,h);(name==='SM_OPERACAO'?c.getLatestSmMap_:c.getProgramCommentsMap_)(e.ss);assert.equal(sheet.writes,0);assert.equal(sheet.styles,0);}
  console.log('OK leitura sem formatação, cabeçalho preservado e eventos compartilhados por execução.');
}
function testRevision(){const {ctx:c}=environment(),t=fixture();const old=c.tripRevision_(t);c.assertTripRevision_(t,{expectedRevision:old});assert.throws(()=>c.assertTripRevision_({...t,status:'NO DESTINO 1'},{expectedRevision:old}),/CONFLITO_REVISAO/);c.touchTripRevision_(t.protocol);assert.throws(()=>c.assertTripRevision_(t,{expectedRevision:old}),/CONFLITO_REVISAO/);console.log('OK revisão rejeita mudança externa e segunda gravação concorrente.');}
function testDeltaAndPagination(){const e=environment(),c=e.ctx,t=fixture();c.getProgramSourceId_=()=>'';c.getEvents_=()=>[];c.getLatestSmMap_=()=>({});c.getProgramCommentsMap_=()=>({});c.getOpenTransfers_=()=>({});c.formatDateTime_=d=>d.toISOString();
  const active=c.getOperationTripDelta_('PETL1',t);assert(active.trip.revision);assert.equal(active.trip.revision,active.revision);assert.equal(active.programmedTrip,null);
  const programmed=c.getOperationTripDelta_('PETL1',{...t,status:'AG. PROGRAMAÇÃO'});assert(programmed.programmedTrip.revision);assert.equal(programmed.programmedTrip.revision,programmed.revision);assert.equal(programmed.trip,null);
  const removed=c.getOperationTripDelta_('PETL1',{...t,status:'FINALIZADO'});assert.equal(removed.trip,null);assert.equal(removed.programmedTrip,null);
  c.getHistoricalTrips_=()=>[t];c.managerTripEligible_=()=>true;c.managerRouteSummary_=()=>({protocol:'PETL1'});c.getAuditEvents_=()=>Array.from({length:75},(_,i)=>({id:'ev-'+i,protocol:'PETL1',eventAtMs:i,eventAt:new Date(2026,9,23,0,i),eventType:'TEST',valid:true}));
  const first=c.getManagerTripDetails({protocol:'PETL1',page:1,pageSize:50});const second=c.getManagerTripDetails({protocol:'PETL1',page:2,pageSize:50});assert.equal(first.events.length,50);assert.equal(first.events[0].id,'ev-25');assert.equal(first.events[49].id,'ev-74');assert.equal(second.events[0].id,'ev-0');assert.equal(second.events.length,25);assert.equal(first.pagination.total,75);
  console.log('OK deltas ativos/programados removidos têm revisão consistente; dossiê pagina últimos eventos sem mudar ordem da página.');
}
function testDateWindow(){const e=environment(),c=e.ctx;const rows=Array.from({length:1000},(_,i)=>[String(i),new c.Date(i<500?'2025-01-01T03:00Z':i<520?'2026-10-23T03:00Z':'2027-01-01T03:00Z')]);const sh=e.seed('HISTORICO',['ID','DATA'],rows);
  const selected=c.rowsForDateWindow_(sh,1,2,1,new c.Date('2026-10-23T00:00Z'),new c.Date('2026-10-24T00:00Z'));assert.equal(selected.rows.length,20);assert.equal(selected.first,502);assert.equal(sh.reads,2,'coluna de datas e só janela delimitada, sem baixar mil linhas completas');
  console.log('OK consultas por período localizam janela por coluna de datas e leem apenas o bloco necessário.');
}
function configureMutation(e){const c=e.ctx,t=fixture();c.findMonitorTripBasicByProtocol_=()=>t;c.getOpenTransfer_=()=>null;c.getEvents_=()=>[];c.parseClientDateTime_=()=>new Date('2026-10-23T11:00Z');c.formatDateTime_=d=>d.toISOString();c.r2Config_=()=>({ready:true});c.evidenceStatsFromSheet_=()=>({activeBytes:0,activeCount:0});c.getOperationTripDelta_=(_p,trip)=>({protocol:trip.protocol,trip,programmedTrip:null,revision:c.tripRevision_(trip),updatedAt:'now'});return t;}
function testEvidenceAndMutation(){const e=environment(),c=e.ctx,t=configureMutation(e);let uploaded=0,deleted=0,persisted=0;
  c.r2PutObject_=()=>{assert(!e.isLocked(),'upload deve ocorrer antes do ScriptLock');uploaded++;};c.r2DeleteObject_=()=>{assert(!e.isLocked(),'limpeza remota deve ocorrer depois de liberar ScriptLock');deleted++;};c.cleanupEvidenceStorage_=()=>{throw Error('não pode limpar histórico no hotpath');};
  c.persistEventAndStatus_=(_ss,_trip,_old,next)=>{assert(e.isLocked());persisted++;t.status=next;};
  const photo={name:'foto.jpg',mime:'image/jpeg',dataBase64:Buffer.from('foto de teste').toString('base64')};
  const payload={protocol:'PETL1',operator:'Operador',eventAt:'now',eventType:'CHEGADA_DESTINO',stage:1,evidences:[photo,photo],expectedRevision:c.tripRevision_(t)};
  const result=c.recordEvent(payload);assert.equal(uploaded,2);assert.equal(persisted,1);assert.equal(result.operationDelta.trip.status,'NO DESTINO 1');assert.equal(Object.keys(e.properties).filter(k=>k.startsWith('petlove.evidence.pending.')).length,0);assert.equal(deleted,0);
  const old=c.tripRevision_(t);t.status='EM ANDAMENTO D1';c.r2PutObject_=()=>{uploaded++;t.status='CANCELADO';};
  assert.throws(()=>c.recordEvent({...payload,expectedRevision:c.tripRevision_(t),evidences:[photo]}),/CONFLITO_REVISAO/);assert.equal(persisted,1);assert.equal(deleted,1,'upload órfão apagado quando revisão mudou antes do commit');assert.notEqual(old,c.tripRevision_(t));
  console.log('OK lote de fotos fora lock, sem limpeza hotpath, delta confirmado e rollback órfão no conflito.');
}
function testPernoiteAndApproval(){const e=environment(),c=e.ctx,t=configureMutation(e),rows=[];
  c.parseClientDateTime_=v=>new Date(v);c.prepareTripEvidence_=p=>({stored:[],revision:p.expectedRevision});
  c.persistEventAndStatus_=(_ss,_trip,_current,next,row)=>{rows.push(row);t.status=next;};
  c.formatDateTime_=d=>d.toISOString();
  const rev=()=>c.tripRevision_(t);
  assert.throws(()=>c.updateStatusManual({protocol:'PETL1',operator:'Igor',eventAt:'2026-10-23T08:00',newStatus:'PERNOITE',reason:'Pausa',expectedRevision:rev()}),/Informe a data e hora previstas/);
  c.updateStatusManual({protocol:'PETL1',operator:'Igor',eventAt:'2026-10-23T08:00',newStatus:'PERNOITE',restartAt:'2026-10-24T07:00',reason:'Pausa',expectedRevision:rev()});
  assert.equal(rows.length,1);assert.equal(rows[0][30].toISOString(),'2026-10-24T10:00:00.000Z');
  c.updateStatusManual({protocol:'PETL1',operator:'Igor',eventAt:'2026-10-23T09:00',newStatus:'PERNOITE',restartAt:'2026-10-24T08:00',reason:'Previsão corrigida',expectedRevision:rev()});
  assert.equal(rows.length,2);assert.equal(rows[1][30].toISOString(),'2026-10-24T11:00:00.000Z');
  const events=rows.map((r,i)=>({protocol:'PETL1',newStatus:r[13],previousStatus:r[12],eventType:r[9],restartAt:r[30],recordedAt:new Date(`2026-10-23T1${i}:00:00Z`),eventAtMs:r[1].getTime()}));
  assert.equal(c.latestPernoiteRestart_('PETL1','PERNOITE',events).toISOString(),'2026-10-24T11:00:00.000Z');
  assert.equal(c.retornoPausa_('PERNOITE',events,1).status,'EM ANDAMENTO D1');
  t.status='EM ANDAMENTO D1';c.getEvents_=()=>[];
  const id='a'.repeat(64),payload={protocol:'PETL1',eventType:'CHEGADA_DESTINO',stage:1,eventAt:'2026-10-23T10:00',operator:'Igor',approvalId:id,
    expectedRevision:rev(),expectedPlate:'ABC1D23',expectedStatus:'EM ANDAMENTO D1',expectedBase:'AL'};
  c.recordEvent(payload);assert.equal(rows.length,3);assert.equal(rows[2][15],'APROVACAO_HUMANA:'+id);
  c.getEvents_=()=>[{id:'prior',protocol:'PETL1',newStatus:'NO DESTINO 1',source:'APROVACAO_HUMANA:'+id}];
  const again=c.recordEvent(payload);assert.equal(again.alreadyApplied,true);assert.equal(rows.length,3);
  const departureId='b'.repeat(64);t.status='NO DESTINO 1';t.destinations=['AL','BA'];c.getEvents_=()=>[];
  const departure={protocol:'PETL1',eventType:'SAIDA_DESTINO',stage:1,eventAt:'2026-10-23T11:00',operator:'Igor',approvalId:departureId,
    expectedRevision:rev(),expectedPlate:'ABC1D23',expectedStatus:'NO DESTINO 1',expectedBase:'AL'};
  c.recordEvent(departure);assert.equal(rows.length,4);assert.equal(rows[3][9],'SAIDA_DESTINO');assert.equal(rows[3][13],'EM ANDAMENTO D2');
  t.status='NO DESTINO 2';
  assert.throws(()=>c.recordEvent({...departure,approvalId:'c'.repeat(64),stage:2,expectedRevision:rev(),expectedStatus:'NO DESTINO 2',expectedBase:'BA'}),/última base/);
  console.log('OK pernoite exige previsão e aprovações humanas de chegada/saída são seguras e idempotentes.');
}
function testUndoRollback(){const e=environment(),c=e.ctx,t=configureMutation(e);const h=e.constant('EVENT_HEADERS'),r=Array(h.length).fill('');r[0]='event-1';r[4]='PETL1';r[9]='CHEGADA_DESTINO';r[12]='EM ANDAMENTO D1';r[13]='NO DESTINO 1';r[18]='SIM';const sh=e.seed('EVENTOS_OPERACAO',h,[r]);c.getEventRows_=()=>sh.rows.slice(1);c.ensureEventsSheet_=()=>sh;c.writeSourceStatus_=()=>{throw Error('planilha indisponível');};assert.throws(()=>c.undoLastEvent({protocol:'PETL1',operator:'Operador',expectedRevision:c.tripRevision_(t)}),/planilha indisponível/);assert.equal(sh.rows[1][18],'SIM');assert.equal(sh.rows[1][19],'');console.log('OK falha ao desfazer restaura validade e auditoria original.');}
function testPollReplay(){const e=environment(),c=e.ctx;const header=e.constant('MANUAL_REPORT_HEADERS');const sh=e.seed('SOLICITACOES_REPORT',header,[['id-1',new c.Date(),'PETL1','ABC1D23','Operador','PENDENTE','','','',''],['id-2',new c.Date(),'PETL2','XYZ9Z99','Operador','PENDENTE','','','','']]);
  c.findMonitorTripBasicByProtocol_=p=>({protocol:p,status:'EM ANDAMENTO D1',plate:p==='PETL1'?'ABC1D23':'XYZ9Z99'});c.getOpenTransfer_=()=>null;c.getRobotFiscalAlerts_=()=>({ok:true,cursor:30,data:[],hasMore:false});
  const a=c.robotPoll_({requestId:'poll-1',busy:'0',claim:'1',fiscal:'1'});assert.equal(a.manual.data.id,'id-1');const b=c.robotPoll_({requestId:'poll-1',busy:'0',claim:'1',fiscal:'1'});assert.equal(b.manual.data.claimToken,a.manual.data.claimToken);assert.equal(sh.rows[2][5],'PENDENTE');
  const busy=c.robotPoll_({busy:'1',claim:'0',fiscal:'0',afterRow:30});assert.equal(busy.manual.data,null);assert.equal(busy.fiscal.cursor,30);
  c.finishManualReport_({id:'id-1',claimToken:a.manual.data.claimToken,status:'ENVIADO'});assert.equal(c.robotPoll_({requestId:'poll-1'}).manual.data,null,'retry do request concluído não reserva outro pedido');
  c.finishManualReport_({id:'id-1',claimToken:a.manual.data.claimToken,status:'ENVIADO'});const next=c.claimManualReport_('poll-2');assert.equal(next.data.id,'id-2');
  c.finishManualReport_({id:'id-2',claimToken:next.data.claimToken,status:'ENVIADO'});c.claimManualReport_();const reads=sh.reads;c.claimManualReport_();assert.equal(sh.reads,reads,'hint de fila vazia evita nova leitura');
  console.log('OK robot_poll, controle busy/fiscal, claim idempotente durável e hint vazio com rescan.');
}
function testMeliRecovery(){for(const failure of ['MELI_CANCELAMENTOS','MELI_ROTAS','MELI_COLETAS']){const e=environment(),c=e.ctx;const cfg=e.constant('MELI_CFG');const old=['route-1','COD','PE','AL',new Date('2026-10-24T03:00Z'),'pending','','','C','TRUCK',new Date('2026-10-22T03:00Z'),'','',''];
    e.seed('MELI_ROTAS',cfg.CURRENT_HEADERS,[old]);e.seed('MELI_CANCELAMENTOS',cfg.CANCEL_HEADERS);e.seed('MELI_COLETAS',cfg.RUN_HEADERS);
    e.sheets[failure].fail=({row})=>row>=2;const payload={collectionId:'coleta-1',routes:[{route_id:'route-1',status:'canceled',origin:'PE',destination:'AL',code:'COD'}]};
    assert.throws(()=>c.ingestMeliSnapshot_(payload),/falha simulada/);assert.equal(e.sheets.MELI_COMMIT.rows[1][6],'PREPARED');
    const recovered=c.ingestMeliSnapshot_(payload);assert(recovered.ok);assert.equal(e.sheets.MELI_ROTAS.rows[1][5],'canceled');assert.equal(e.sheets.MELI_CANCELAMENTOS.rows.length,2,'somente um episódio após falha parcial/retry');assert.equal(e.sheets.MELI_COLETAS.rows.length,2);assert.equal(e.sheets.MELI_COMMIT.rows[1][6],'COMMITTED');
    c.ingestMeliSnapshot_(payload);assert.equal(e.sheets.MELI_CANCELAMENTOS.rows.length,2);assert.equal(e.sheets.MELI_COLETAS.rows.length,2);
  }console.log('OK MELI recupera falha no histórico, snapshot e log sem perder nem duplicar cancelamento.');}
function testTransfer(){for(const kind of ['motorista','veiculo','ambos']){const e=environment(),c=e.ctx,t=configureMutation(e);let saved=0,rollback=0;const driver={row:2,name:'NOVO MOTORISTA',cpf:'222.333.444-55',frotista:'FROTA'};
    c.prepareTripEvidence_=()=>({stored:[],revision:c.tripRevision_(t)});c.transferResumePlan_=()=>({stage:1});c.findDriverByCpf_=cpf=>({...driver,cpf});c.ensureDriverPlateRecord_=()=>({row:3});c.rollbackDriverPlateRecord_=()=>rollback++;
    c.writeCsvAllocation_=(...args)=>{assert.equal(args.length,7);assert(args[6].row===2);saved++;return {ref:{c:{}},snapshot:{}};};c.persistEventAndStatus_=()=>{};c.ensureTransferSheet_=()=>new Sheet('TRANSFER',[[]]);c.formatDateTime_=d=>d.toISOString();
    const result=c.startTransfer({protocol:'PETL1',operator:'Operador',brokenAt:'now',reason:'Quebra',swapDriver:kind!=='veiculo',swapVehicle:kind!=='motorista',cpf:driver.cpf,driver:driver.name,plate:'XYZ9Z99',tipologia:'TRUCK',evidences:[{name:'foto'}]});assert(result.ok);assert.equal(saved,1);assert.equal(rollback,0);
    c.writeCsvAllocation_=()=>{throw Error('CSV falhou');};assert.throws(()=>c.startTransfer({protocol:'PETL1',operator:'Operador',brokenAt:'now',reason:'Quebra',swapDriver:true,cpf:driver.cpf,driver:driver.name,evidences:[{name:'foto'}]}),/CSV falhou/);assert.equal(rollback,1);
  }console.log('OK transbordo só motorista, só veículo e ambos passam cadastro e revertem CPF+placa quando falha.');}
for(const test of [testSchemaMemo,testRevision,testDeltaAndPagination,testDateWindow,testEvidenceAndMutation,testPernoiteAndApproval,testUndoRollback,testPollReplay,testMeliRecovery,testTransfer])test();
