'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');

const context=vm.createContext({console,Date,Utilities:{
  getUuid(){return 'teste-uuid';},
  formatDate(date,_zone,pattern){const d=new Date(date),iso=d.toISOString();if(pattern==='yyyy-MM-dd')return iso.slice(0,10);if(pattern==='yyyy-MM-dd HH:mm')return iso.slice(0,10)+' '+iso.slice(11,16);if(pattern==="yyyy-MM-dd'T'HH:mm")return iso.slice(0,16);return `${iso.slice(8,10)}/${iso.slice(5,7)}/${iso.slice(0,4)} ${iso.slice(11,16)}`;},
  parseDate(text){const match=/^(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d)$/.exec(text);return match?new Date(`${match[3]}-${match[2]}-${match[1]}T${match[4]}:00Z`):new Date(text.replace(' ','T')+'Z');}
}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../AppsScript/ProgramacaoSemanal.gs'),'utf8'),context);
const createdAt=new Date('2026-11-10T15:40:46Z');
const fleetEvent=(eventType,at,source='DASHBOARD_FROTAS')=>({protocol:'PETL195',eventType,source,recordedAt:new Date(at)});
const allocation=fleetEvent('ALOCACAO_FROTA','2026-11-10T15:42:57Z');
const undone=fleetEvent('DESFAZER_ALOCACAO_FROTA','2026-11-10T18:34:52Z');
assert.doesNotThrow(()=>context.planAssertOnlyUndoneFleetEvents_('PETL195',createdAt,[allocation,undone]),'alocação já desfeita não impede corrigir o cadastro');
assert.doesNotThrow(()=>context.planAssertOnlyUndoneFleetEvents_('PETL195',createdAt,[fleetEvent('SAIDA_ORIGEM','2026-11-09T18:00:00Z'),allocation,undone]),'evento de uma viagem anterior com o mesmo protocolo não contamina o cadastro novo');
assert.throws(()=>context.planAssertOnlyUndoneFleetEvents_('PETL195',createdAt,[allocation]),/alocação sem desfazimento/);
assert.throws(()=>context.planAssertOnlyUndoneFleetEvents_('PETL195',createdAt,[undone]),/histórico de alocação está incompleto/);
assert.throws(()=>context.planAssertOnlyUndoneFleetEvents_('PETL195',createdAt,[allocation,undone,fleetEvent('CHEGADA_DESTINO','2026-11-10T19:00:00Z','DASHBOARD')]),/evento operacional/);
assert.equal(context.planAcompServiceFormula_(42,false),'=SEERRO(PROCX(A42;CSV!A:A;CSV!C:C);"")', 'viagem comum mantém a fórmula original de serviço');
assert.equal(context.planAcompServiceFormula_(42,true),'=SEERRO("[REV] "&PROCX(A42;CSV!A:A;CSV!C:C);"")', 'somente a reversa recebe prefixo no serviço');

const placeholders=new Map();
for(let n=149;n<=160;n++)placeholders.set('PETL'+n,[{row:n-126,real:false}]);
for(let n=165;n<=177;n++)placeholders.set('PETL'+n,[{row:n-126,real:false}]);
placeholders.set('PETL161',[{row:35,real:true}]);
context.planAcompIndex_=()=>placeholders;
context.planLog_=()=>({});
let logs=[];
context.planLogs_=()=>logs;
const records=[{protocol:'PETL148',origin:'PetLog/PE',destinations:['PetLog12/AL'],coleta:new Date('2026-10-24T00:00:00Z')},
  {protocol:'PETL161',origin:'PetLog/MG',destinations:['PetLog/PE'],coleta:new Date('2026-10-25T00:00:00Z')}];
assert.equal(context.planNextProtocol_(records),'PETL149','usa a primeira reserva vazia, mesmo com PETL161 real');
context.planAcompIndex_=()=>new Map([['PETL161',[{row:35,real:true}]]]);
assert.equal(context.planNextProtocol_(records),'PETL149','encontra lacuna numérica mesmo sem linha reservada');
context.planAcompIndex_=()=>placeholders;
logs=[{row:2,v:['FIXA:2026-10-25:SUL','PETL149','2026-10-25','SUL','','','','','', 'CONFIRMADA']}];
assert.equal(context.planNextProtocol_(records),'PETL150','não reutiliza protocolo já reservado no controle');
logs=[{row:2,v:['EXTRA:desfeita','PETL149','','','','','','','Igor','DESFEITA']}];
assert.equal(context.planNextProtocol_(records),'PETL149','cadastro desfeito libera o mesmo protocolo');
const tuesday=context.consultarModelosDiaPetLove({coleta:'2026-11-10'});
assert.deepEqual(Array.from(tuesday.modelos.map(x=>x.modelo)),['SUL','NORTE'],'terça mostra só os dois modelos fixos');
assert.equal(context.consultarModelosDiaPetLove({coleta:'2026-11-14'}).modelos.length,0,'sábado não inventa rota fixa');
context.planSafeOperator_=x=>x;
context.LockService={getScriptLock:()=>({waitLock(){},releaseLock(){}})};
context.planCsvRecords_=()=>[];
let fixedInput;
context.planWriteOne_=input=>{fixedInput=input;return {protocol:'PETL195',skipped:false};};
const fixed={coleta:'2026-11-10',modelo:'NORTE',operator:'Igor',origin:'PetLog/PE',destinations:['PetLog10/PB','PetLog14/CE'],tipologia:'Truck',etaOrigem:'2026-11-10T22:30',etas:['2026-11-11T06:00','2026-11-12T06:00']};
assert.equal(context.cadastrarViagemFixaPetLove(fixed).protocol,'PETL195');
assert.equal(fixedInput.direction,'NORTE');
assert.throws(()=>context.cadastrarViagemFixaPetLove({...fixed,destinations:['PetLog10/PB']}),/rota fixa foi alterada/);
assert.throws(()=>context.cadastrarViagemFixaPetLove({...fixed,etaOrigem:'2026-11-11T22:30'}),/dia selecionado/);
const actualTail=[161,162,163,164].map(n=>({protocol:'PETL'+n,origin:'PetLog/MG',destinations:['PetLog/PE']}));
logs=Array.from({length:12},(_,i)=>({row:i+2,v:['FIXA:'+i,'PETL'+(149+i)]}));
assert.equal(context.planNextProtocol_([records[0],...actualTail]),'PETL165','respeita 149–160 reservados e 161–164 reais');
logs=[{row:2,v:['FIXA:2026-10-25:SUL','PETL149','2026-10-25','SUL','','','','','', 'CONFIRMADA']}];
context.planHistoricalEtas_=(_o,dests)=>dests.map(()=>({datetime:'2026-10-26T07:00'}));
let preview=context.planPreviewRows_('2026-10-25',records,logs,placeholders);
assert.equal(preview[0].status,'INCOMPLETA','confirmação sem CSV não é programação completa');
const csv163={protocol:'PETL163',origin:'PetLog/PE',destinations:['PetLog12/AL','PetLog17/SE','PetLog07/BA'],tipologia:'Truck',coleta:new Date('2026-10-25T00:00:00Z')};
preview=context.planPreviewRows_('2026-10-25',[...records,csv163],logs,placeholders);
assert.equal(preview[0].status,'CONFLITO_ROTA','viagem extra na mesma data e rota bloqueia duplicação da fixa');
assert.match(preview[0].alerta,/PETL163/);
assert.deepEqual(Array.from(context.planSavedEtas_(new Date('2026-10-30T06:00:00Z'),1)),['2026-10-30T06:00']);
const csv149={protocol:'PETL149',origin:'PetLog/PE',destinations:['PetLog12/AL','PetLog17/SE','PetLog07/BA'],
  tipologia:'Truck',coleta:new Date('2026-10-25T00:00:00Z'),eta:new Date('2026-10-25T22:30:00Z'),etas:[new Date('2026-10-26T07:00:00Z'),new Date('2026-10-26T13:00:00Z'),new Date('2026-10-27T06:00:00Z')]};
preview=context.planPreviewRows_('2026-10-25',[...records,csv149],logs,placeholders);
assert.equal(preview[0].status,'INCOMPLETA','CSV real sem ACOMPANHAMENTO real precisa de reparo');
placeholders.set('PETL149',[{row:23,real:false},{row:60,real:true}]);
preview=context.planPreviewRows_('2026-10-25',[...records,csv149],logs,placeholders);
assert.equal(preview[0].status,'CONFIRMADA','não gera segunda viagem quando há registro real em outra linha');
assert.equal(preview[0].deslocada,true);
assert.match(preview[0].alerta,/linha 60/);
placeholders.set('PETL149',[{row:23,real:false},{row:60,real:true},{row:70,real:true}]);
preview=context.planPreviewRows_('2026-10-25',[...records,csv149],logs,placeholders);
assert.equal(preview[0].status,'DUPLICADA','dois registros reais exigem conferência');

const csvRows=Array.from({length:5},()=>Array(28).fill(''));
csvRows[1][0]='PETL150';
const sh={getMaxRows:()=>5,getLastColumn:()=>28,getRange(row,col,height,width){return {
  getDisplayValues:()=>Array.from({length:height},(_,r)=>Array.from({length:width},(_,c)=>csvRows[row+r-1]?.[col+c-1]||'')),
  getFormulas:()=>Array.from({length:height},()=>Array(width).fill(''))
};}};
assert.equal(context.planSafeCsvRow_(sh,false,'PETL150').row,2,'preenche reserva CSV no lugar');
csvRows[1][3]='PetLog/MG';
assert.throws(()=>context.planSafeCsvRow_(sh,false,'PETL150'),/contém dados/,'não sobrescreve CSV ocupado');

logs=[{row:2,v:['FIXA:2026-10-29:SUL','PETL157','','','','','','','','AGUARDANDO_CONFIRMACAO']}];
assert.equal(context.planConfirmFixedWeek_({},'2026-10-25','Igor',[]),0,'não tenta confirmar viagem pendente antes do lote de reparo');

let repairs=0,writes=0;
context.planWeekStart_=()=> '2026-10-25';
context.planSafeOperator_=x=>x;
context.LockService={getScriptLock:()=>({waitLock(){},releaseLock(){}})};
context.planCsvRecords_=()=>[];
context.planLog_=()=>({});
context.planLogs_=()=>[{row:2,v:['k','PETL149']}];
context.planPreviewRows_=()=>[{key:'k',status:'INCOMPLETA',etas:['2026-10-26T07:00']},{key:'n',status:'NOVA',etas:['2026-10-26T07:00']}];
context.planRepairOne_=()=>{repairs++;return {protocol:'PETL149',repaired:true};};
context.planWriteOne_=()=>{writes++;return {protocol:'PETL150',skipped:false};};
context.planConfirmFixedWeek_=()=>0;
const result=context.gerarProgramacaoSemanalPetLove({semana:'2026-10-25',operator:'Igor',batchSize:3});
assert.equal(result.ok,true);
assert.equal(result.repaired.length,1);
assert.equal(result.created.length,1);
assert.equal(repairs,1);assert.equal(writes,1);

const sourceRows=Array.from({length:62},()=>Array(5).fill(''));
sourceRows[22][0]='PETL149';sourceRows[59][0]='PETL149';sourceRows[59][3]='PetLog/PE';sourceRows[59][4]='PetLog12/AL';
const sourceSheet={getLastRow:()=>sourceRows.length,getLastColumn:()=>5,getRange(row,col,height=1,width=1){return {
  getDisplayValues:()=>Array.from({length:height},(_,r)=>sourceRows[row+r-1].slice(col-1,col-1+width)),
  getValues:()=>Array.from({length:height},(_,r)=>sourceRows[row+r-1].slice(col-1,col-1+width))
};}};
const codeContext=vm.createContext({console,Date});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../AppsScript/Code.gs'),'utf8'),codeContext);
const staleProgram={
  protocol:'PETL195',status:'Ag. programação',service:'[REV] PetLog/MG - PetLog/PE',origin:'PetLog/MG',destinations:['PetLog/PE','','',''],
  tipologia:'Bitrem',dataColetaDate:new Date('2026-11-11T00:00:00Z'),dataColetaDisplay:'11/11/2026',
  etaOrigemDate:new Date('2026-11-11T18:00:00Z'),etaOrigemDisplay:'11/11/2026 18:00',etaDates:[new Date('2026-11-15T14:00:00Z')],etaDisplays:['15/11/2026 14:00']
};
const reusedProgram={
  protocol:'PETL195',service:'PetLog/MG - PetLog/PE',origin:'PetLog/MG',destinations:['PetLog/PE','','',''],
  tipologia:'Bitrem',dataColetaDate:new Date('2026-11-17T00:00:00Z'),dataColetaDisplay:'17/11/2026',
  etaOrigemDate:new Date('2026-11-17T15:00:00Z'),etaOrigemDisplay:'17/11/2026 15:00',etaDates:[new Date('2026-11-21T15:00:00Z')],etaDisplays:['21/11/2026 15:00']
};
const mergedReused=codeContext.mergeProgramTrip_(staleProgram,reusedProgram);
assert.equal(mergedReused.status,'Ag. programação','mantém o estado operacional do MONITORAMENTO');
assert.equal(mergedReused.service,'PetLog/MG - PetLog/PE','a rota atual substitui a rota antiga do protocolo reutilizado');
assert.equal(mergedReused.dataColetaDisplay,'17/11/2026','a coleta atual substitui a data antiga do protocolo reutilizado');
assert.equal(mergedReused.etaOrigemDisplay,'17/11/2026 15:00','a ETA atual não herda o cadastro desfeito');
assert.equal(mergedReused.etaDisplays[0],'21/11/2026 15:00');
codeContext.getProgramSheet_=()=>sourceSheet;
codeContext.getHeaderMap_=()=>({});
codeContext.requiredSourceColumns_=()=>({protocol:0,origin:3,dest1:4});
codeContext.perfCacheGetJson_=()=>null;
codeContext.perfCachePutJson_=()=>{};
codeContext.tripFromRowData_=(_raw,display)=>({protocol:display[0],origin:display[3]});
assert.equal(codeContext.findProgramTripByProtocol_('PETL149').origin,'PetLog/PE','busca operacional usa a viagem real, não a primeira reserva vazia');

const acompRows=Array.from({length:8},()=>Array(48).fill(''));
const acompFormulas=Array.from({length:8},()=>Array(48).fill(''));
acompRows[4][3]='PetLog/PE'; // Linha 5 tem rota operacional.
acompRows[5][27]='Lançamento do financeiro'; // AB6 não pode deslocar a viagem.
const acompSheet={
  getMaxRows:()=>8,getLastColumn:()=>48,
  getRange(row,col,height=1,width=1){return {
    getDisplayValues:()=>Array.from({length:height},(_,r)=>acompRows[row+r-1].slice(col-1,col-1+width)),
    getFormulas:()=>Array.from({length:height},(_,r)=>acompFormulas[row+r-1].slice(col-1,col-1+width)),
    getFormulasR1C1:()=>Array.from({length:height},()=>Array(width).fill('')),
    setValue(value){acompRows[row-1][col-1]=value;}
  };},
  insertRowsAfter(){throw Error('Não deveria acrescentar linha ao fim');}
};
context.planSlotHint_=()=>8; // Um índice antigo aponta para baixo da lacuna real.
context.planAcompIndex_=()=>new Map();
assert.equal(context.planEmptyRow_(acompSheet,5,1),6,'AB e um índice antigo não podem deslocar a linha operacional');
acompRows[5][0]='PETL165';
context.getProgramSheet_=()=>acompSheet;
context.getHeaderMap_=()=>({});
context.headerIdx_=()=>10;
context.planReadRow_=(_sh,row,width)=>({
  values:acompRows[row-1].slice(0,width),shown:acompRows[row-1].slice(0,width),
  formulas:Array(width).fill(''),formats:Array(width).fill('')
});
const acompWrites=[];
context.planSparseWrite_=(_sh,row,updates)=>{
  acompWrites.push(updates);
  for(const [col,value] of Object.entries(updates)){
    if(typeof value==='string'&&value.startsWith('='))acompFormulas[row-1][Number(col)-1]=value;
  }
};
context.planValidarFormulasNovas_=()=>{};
assert.doesNotThrow(()=>context.planFillAcomp_({protocol:'PETL165'},6),
  'a reserva com AB financeira deve aceitar fórmulas e protocolo sem apagar AB');
assert.equal(acompRows[5][27],'Lançamento do financeiro');
assert.ok(acompWrites.every(updates=>Object.keys(updates).every(col=>Number(col)<28)),
  'a gravação operacional não deve escrever em AB ou à direita');
acompWrites.length=0;
assert.doesNotThrow(()=>context.planFillAcomp_({protocol:'PETL165',reversa:true},6));
assert.match(acompWrites[0][3], /\[REV\]/, 'a fórmula da rota marcada chega à escrita da ACOMPANHAMENTO');
let savedExtra;
context.Utilities.getUuid=()=> 'teste-reversa';
context.planWriteOne_=(input)=>{savedExtra=input;return {protocol:'PETL999'};};
context.cadastrarViagemExtraPetLove({operator:'Igor',reversa:true});
assert.equal(savedExtra.direction,'EXTRA_REVERSA', 'cadastro marca a viagem reversa no controle');
assert.equal(savedExtra.reversa,true, 'cadastro transmite o marcador para a fórmula da ACOMPANHAMENTO');
console.log('Programação: lacunas, reservas, registros incompletos e duplicados verificados.');
