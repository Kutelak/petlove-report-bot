const PETLOVE_CFG = Object.freeze({
  MONITOR_SOURCE_ID: 'COLE_AQUI_ID_PLANILHA_MONITORAMENTO',
  MONITOR_SOURCE_SHEET: 'MONITORAMENTO',
  MONITOR_HEADER_ROW: 4,
  PROGRAM_SOURCE_SHEET: 'ACOMPANHAMENTO',
  PROGRAM_HEADER_ROW: 4,
  PROGRAM_CSV_SHEET: 'CSV',
  DRIVER_MASTER_SHEET: 'LEVANTAMENTO',
  FLEET_OWNER_SHEET: 'BASE FROTISTA',
  FINALIZED_SOURCE_SHEET: 'FONTE_FINALIZADAS',
  BASES_SOURCE_SHEET: 'FONTE_BASES',
  DRIVERS_SOURCE_SHEET: 'FONTE_MOTORISTAS',
  EVENTS_SHEET: 'EVENTOS_OPERACAO',
  TRANSFER_SHEET: 'TRANSBORDOS_OPERACAO',
  SM_SHEET: 'SM_OPERACAO',
  PROGRAM_OP_SHEET: 'PROGRAMACAO_OPERACAO',
  APP_TITLE: 'PetLove | Torre Operacional',
  PROGRAMMED_STATUS: 'AG. PROGRAMAÇÃO',
  FINAL_STATUS: 'FINALIZADO',
  CANCEL_STATUS: 'CANCELADO',
  ACTIVE_PREFIXES: ['EM ANDAMENTO', 'NO DESTINO', 'POSTO FISCAL'],
  ACTIVE_EXACT: ['NA ORIGEM', 'AG DESCARGA', 'PERNOITE', 'PERMITE', 'PARADO', 'AG APRESENTACAO', 'AG. APRESENTACAO'],
  AUXILIARY_STATUSES: ['NA ORIGEM', 'PERNOITE', 'PERMITE', 'PARADO', 'AG. APRESENTAÇÃO'],
  STABILITY_VERSION: '3.2.0-revisao-20261023'
});

const R2_POLICY = Object.freeze({
  RETENTION_DAYS: 31,
  WARNING_BYTES: 7 * 1024 * 1024 * 1024,
  HARD_LIMIT_BYTES: 8 * 1024 * 1024 * 1024,
  CLEANUP_TARGET_BYTES: 7 * 1024 * 1024 * 1024,
  MAX_EVIDENCES_PER_EVENT: 6,
  MAX_ORIGINAL_BYTES: 15 * 1024 * 1024,
  MAX_COMPRESSED_BYTES: 1400 * 1024,
  MAX_DIMENSION: 1600,
  JPEG_QUALITY: 0.82,
  VIEW_URL_EXPIRES_SECONDS: 10 * 60,
  PROVIDER: 'CLOUDFLARE_R2',
  DEFAULT_PREFIX: 'petlove-evidencias'
});



// Pedidos manuais: solicitações por protocolo, sem acionar todos os veículos do ciclo.
// A planilha registra o estado e permite auditoria mesmo se o robô for reiniciado.
const MANUAL_REPORT_SHEET = 'SOLICITACOES_REPORT';
const MANUAL_REPORT_HEADERS = ['ID','SOLICITADO_EM','PROTOCOLO','PLACA','OPERADOR','STATUS','INICIADO_EM','ENCERRADO_EM','DETALHE','CLAIM_TOKEN'];
const MANUAL_REPORT_TZ = 'America/Recife';

// Padrão corporativo 24/7; a propriedade false conserva a janela anterior.
function continuousOperation_() {
  return PropertiesService.getScriptProperties().getProperty('PETLOVE_OPERACAO_CONTINUA') !== 'false';
}

function manualReportClock_(d) {
  const value = Utilities.formatDate(d, MANUAL_REPORT_TZ, 'yyyy-MM-dd HH:mm:ss');
  const [day, hour] = value.split(' ');
  return {day, hour, weekday: new Date(day + 'T12:00:00Z').getUTCDay()};
}
function manualReportInWindow_(d) {
  if(continuousOperation_())return d instanceof Date && !isNaN(d);
  const clock = manualReportClock_(d);
  return clock.weekday !== 0 && clock.hour >= '07:00:00' && clock.hour < '15:00:00';
}
function manualReportBeforeCutoff_(d) {
  if(continuousOperation_())return d instanceof Date && !isNaN(d);
  const clock = manualReportClock_(d);
  return clock.weekday !== 0 && clock.hour < '15:05:00';
}
function manualReportSheet_(create) {
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(MANUAL_REPORT_SHEET);
  if (!sheet && create) {
    sheet = ss.insertSheet(MANUAL_REPORT_SHEET);
    sheet.getRange(1,1,1,MANUAL_REPORT_HEADERS.length).setValues([MANUAL_REPORT_HEADERS]);
    sheet.setFrozenRows(1);
  }
  if (sheet) {
    const headers = sheet.getRange(1,1,1,MANUAL_REPORT_HEADERS.length).getDisplayValues()[0];
    if (headers.some((h,i)=>h!==MANUAL_REPORT_HEADERS[i])) throw new Error('Cabeçalho de SOLICITACOES_REPORT foi alterado. Corrija antes de continuar.');
  }
  return sheet;
}
function manualReportRows_(sheet, max) {
  if (!sheet || sheet.getLastRow() < 2) return [];
  const last=sheet.getLastRow();
  const first=Math.max(2, last - (max || 400) + 1);
  return sheet.getRange(first,1,last-first+1,10).getValues().map((x,i)=>({row:first+i,vals:x}));
}
function manualReportPublic_(r) {
  const v=r.vals;
  let status=String(v[5]||'');
  let detail=String(v[8]||'');
  const now=new Date();
  if (status==='PENDENTE' && !manualReportBeforeCutoff_(now)) {
    status='EXPIRADO';detail='Solicitação não iniciada antes do encerramento do expediente.';
  }
  if (status==='PROCESSANDO' && v[6] instanceof Date && now-v[6]>30*60000) {
    status='INCERTO';detail='Sem confirmação do robô. Confira o grupo antes de solicitar novamente.';
  }
  return {id:String(v[0]||''),protocol:String(v[2]||''),plate:String(v[3]||''),operator:String(v[4]||''),status,requestedAt:v[1] instanceof Date ? Utilities.formatDate(v[1],MANUAL_REPORT_TZ,'dd/MM HH:mm:ss'):'',detail};
}
function getManualReportStatuses() {
  const out={};
  const rows=manualReportRows_(manualReportSheet_(false),300);
  const today=manualReportClock_(new Date()).day;
  rows.forEach(r=>{
    const d=r.vals[1];
    if (!(d instanceof Date) || manualReportClock_(d).day!==today) return;
    out[String(r.vals[2]||'')]=manualReportPublic_(r);
  });
  let beat='';try{beat=CacheService.getScriptCache().get('petlove.manual.heartbeat');}catch(_){/* Cache opcional */}
  let robot={online:false,mode:'SEM_SINAL'};
  if(beat){try{robot={online:true,...JSON.parse(beat)};}catch(_){}}
  return {ok:true,requests:out,enabled:manualReportInWindow_(new Date()),robot};
}
function atualizarHeartbeatPedidosManuais_(p){
  const busy=String(p.busy||'')==='1';
  const mode=busy?'EM_CICLO':'LIVRE';
  CacheService.getScriptCache().put('petlove.manual.heartbeat',JSON.stringify({mode,at:new Date().toISOString()}),90);
  return {ok:true};
}
function signalManualQueue_(){PropertiesService.getScriptProperties().setProperty('petlove.manual.queueRevision',Utilities.getUuid());CacheService.getScriptCache().remove('petlove.manual.empty');}
function manualQueueHint_(){
  const revision=PropertiesService.getScriptProperties().getProperty('petlove.manual.queueRevision')||'legacy';
  let hint=null;try{hint=JSON.parse(CacheService.getScriptCache().get('petlove.manual.empty')||'null');}catch(_){}
  return {revision,empty:!!hint&&hint.revision===revision&&Date.now()-hint.scannedAt<60000};
}
function rememberManualQueueEmpty_(revision){CacheService.getScriptCache().put('petlove.manual.empty',JSON.stringify({revision,scannedAt:Date.now()}),60);}
function robotPoll_(p){
  const began=Date.now(),result={ok:true,heartbeat:atualizarHeartbeatPedidosManuais_(p)};
  try{result.fiscal=String(p.fiscal)==='0'?{ok:true,data:[],cursor:Number(p.afterRow)||1,hasMore:false,skipped:true}:getRobotFiscalAlerts_(p);}catch(e){result.fiscal={ok:false,error:String(e.message||e)};}
  try{result.manual=String(p.busy||'')==='1'||String(p.claim)==='0'?{ok:true,data:null,busy:true}:claimManualReport_(String(p.requestId||''));}catch(e){result.manual={ok:false,error:String(e.message||e)};}
  performanceMark_('robot.poll',began);return result;
}
/**
 * PetLove v1.9.10b — bloqueio por modulo.
 *
 * ScriptLock e compartilhado por TODOS os modulos, inclusive uploads de evidencias,
 * programacao e operacoes. Um modulo lento estava impedindo pedidos e MELI.
 * Este lease usa um UserLock APENAS durante get/set da propriedade; o trabalho
 * efetivo roda fora desse bloqueio, permitindo fila manual e MELI em paralelo.
 *
 * REQUISITO: Web App implantado como "Executar como: Eu" (proprietario).
 * Assim as chamadas do Web App e os triggers compartilham o mesmo UserLock.
 * O lease expira caso a execucao termine abruptamente.
 */
function petloveScopedLock_(scope) {
  const allowed = {manual: 120000, meli: 360000};
  if (!Object.prototype.hasOwnProperty.call(allowed, scope)) {
    throw new Error('Escopo de bloqueio desconhecido.');
  }
  const propKey = 'petlove.scoped-lease.' + scope;
  const ttlMs = allowed[scope];
  const props = PropertiesService.getScriptProperties();
  const token = Utilities.getUuid();
  let held = false;

  function guard_(callback, timeoutMs) {
    const gate = LockService.getUserLock();
    if (!gate.tryLock(timeoutMs)) return { acquired: false };
    try { return { acquired: true, result: callback() }; }
    finally { gate.releaseLock(); }
  }

  return {
    waitLock: function(timeoutMs) {
      if (held) return;
      const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
      while (true) {
        const found = guard_(function() {
          let prev = null;
          try { prev = JSON.parse(props.getProperty(propKey) || 'null'); }
          catch (_) { prev = null; }
          const now = Date.now();
          if (prev && Number(prev.expiresAt) > now) return false;
          props.setProperty(propKey, JSON.stringify({token:token, expiresAt:now+ttlMs}));
          return true;
        }, 1200);
        if (found.acquired && found.result === true) { held = true; return; }
        if (Date.now() >= deadline) {
          throw new Error('Modulo ' + scope.toUpperCase() + ' ocupado por outra execucao. Aguarde e tente novamente.');
        }
        Utilities.sleep(250);
      }
    },
    releaseLock: function() {
      if (!held) return;
      // A verificacao de token impede uma execucao antiga de soltar outro lease.
      const result = guard_(function() {
        let prev = null;
        try { prev = JSON.parse(props.getProperty(propKey) || 'null'); }
        catch (_) { prev = null; }
        if (prev && prev.token === token) props.deleteProperty(propKey);
      }, 2500);
      if (result.acquired) held = false;
    }
  };
}

function requestManualReport(payload) {
  payload=payload||{};
  const operator=sanitizeOperator_(payload.operator);
  const protocol=String(payload.protocol||'').trim();
  if (!operator || operator==='NÃO INFORMADO') throw new Error('Informe o operador.');
  if (!protocol) throw new Error('Selecione uma viagem.');
  const lock=petloveScopedLock_('manual'); lock.waitLock(20000);
  try {
    const now=new Date();
    if (!manualReportInWindow_(now)) throw new Error('Atualização manual permitida somente de segunda a sábado, das 07:00 às 15:00.');
    const trip=findMonitorTripBasicByProtocol_(protocol);
    if (!trip || !isActiveStatus_(trip.status)) throw new Error('Esta viagem não está ativa. Atualize o dashboard.');
    if (getOpenTransfer_(getSpreadsheet_(),protocol)) throw new Error('Transbordo aberto. Conclua o transbordo antes de solicitar relatório.');
    const plate=normalizePlateInput_(trip.plate);
    if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate)) throw new Error('Placa inválida no MONITORAMENTO.');
    const sh=manualReportSheet_(true);
    const today=manualReportClock_(now).day;
    for (const r of manualReportRows_(sh,300).reverse()) {
      const v=r.vals;
      if (v[2]!==protocol || !(v[1] instanceof Date) || (!continuousOperation_()&&manualReportClock_(v[1]).day!==today)) continue;
      const status=String(v[5]);
      if (['PENDENTE','PROCESSANDO'].includes(status)) {
        const timeoutMs=status==='PENDENTE'?8*60*60000:30*60000;
        const since=status==='PENDENTE'?v[1]:(v[6] instanceof Date?v[6]:v[1]);
        if (now.getTime()-since.getTime()<timeoutMs) {
          throw new Error('Já existe solicitação aguardando ou em execução para esta viagem.');
        }
        sh.getRange(r.row,6,1,4).setValues([['INCERTO',v[6]||'',now,'Solicitação antiga sem confirmação. Verifique no grupo antes de solicitar novamente.']]);
      }
      break;
    }
    const id=Utilities.getUuid();
    sh.appendRow([id,now,protocol,plate,operator,'PENDENTE','','','','']);
    signalManualQueue_();
    return {ok:true,id,protocol,plate,status:'PENDENTE',message:`${protocol}: relatório solicitado e colocado na fila.`};
  } finally {lock.releaseLock();}
}
function claimManualReport_(requestId) {
  const hint=manualQueueHint_();
  if(hint.empty)return {ok:true,data:null,hinted:true};
  const lock=petloveScopedLock_('manual'); lock.waitLock(20000);
  try {
    const now=new Date(),sh=manualReportSheet_(false);
    if (!sh || !manualReportBeforeCutoff_(now)) return {ok:true,data:null};
    const all=manualReportRows_(sh,400);
    const requestSuffix=requestId?'~'+revisionDigest_(String(requestId).slice(0,200)):'';
    if(requestSuffix){const prior=all.find(r=>String(r.vals[9]||'').endsWith(requestSuffix));if(prior)return {ok:true,replayed:true,data:prior.vals[5]==='PROCESSANDO'?{id:String(prior.vals[0]),protocol:String(prior.vals[2]),plate:String(prior.vals[3]),claimToken:String(prior.vals[9])}:null};}
    const today=manualReportClock_(now).day;
    for (const r of all) {
      const v=r.vals;
      if (v[5]!=='PROCESSANDO') continue;
      const start=v[6] instanceof Date?v[6]:v[1];
      if (start instanceof Date && now-start>30*60000) {
        sh.getRange(r.row,6,1,4).setValues([['INCERTO',v[6]||'',now,'Execução sem confirmação. Verifique o grupo antes de repetir.']]);
      } else return {ok:true,data:null};
    }
    for (const r of all) {
      const v=r.vals;
      if (v[5]!=='PENDENTE') continue;
      if (!(v[1] instanceof Date) || !manualReportInWindow_(v[1]) || (!continuousOperation_()&&manualReportClock_(v[1]).day!==today) || now-v[1]>8*60*60000) {
        sh.getRange(r.row,6,1,4).setValues([['EXPIRADO','',now,'Prazo para iniciar o pedido encerrado.']]);
        continue;
      }
      const trip=findMonitorTripBasicByProtocol_(String(v[2]));
      if (!trip || !isActiveStatus_(trip.status) || normalizePlateInput_(trip.plate)!==String(v[3]) || getOpenTransfer_(getSpreadsheet_(),String(v[2]))) {
        sh.getRange(r.row,6,1,4).setValues([['CANCELADO','',now,'Viagem encerrada ou placa alterada antes da execução.']]);
        continue;
      }
      const token=Utilities.getUuid()+requestSuffix;
      sh.getRange(r.row,6,1,5).setValues([['PROCESSANDO',now,'','',token]]);
      return {ok:true,data:{id:String(v[0]),protocol:String(v[2]),plate:String(v[3]),claimToken:token}};
    }
    rememberManualQueueEmpty_(hint.revision);
    return {ok:true,data:null};
  } finally {lock.releaseLock();}
}
function finishManualReport_(p) {
  const id=String(p.id||''),token=String(p.claimToken||'');
  const status=String(p.status||'').toUpperCase();
  if (!id || !token || !['ENVIADO','FALHOU','INCERTO','CANCELADO'].includes(status)) throw new Error('Confirmação de pedido inválida.');
  const lock=petloveScopedLock_('manual'); lock.waitLock(20000);
  try {
    const sh=manualReportSheet_(false);
    if (!sh) throw new Error('Fila de solicitações indisponível.');
    const row=manualReportRows_(sh,400).find(r=>String(r.vals[0])===id);
    if (!row) throw new Error('Pedido não encontrado.');
    if (String(row.vals[5])===status && String(row.vals[9])===token) return {ok:true};
    if (row.vals[5]!=='PROCESSANDO' || row.vals[9]!==token) throw new Error('Pedido não está em processamento por esta execução.');
    sh.getRange(row.row,6,1,4).setValues([[status,row.vals[6],new Date(),String(p.detail||'').slice(0,300)]]);
    signalManualQueue_();
    return {ok:true};
  } finally {lock.releaseLock();}
}

const PERF_CFG = Object.freeze({
  DRIVER_CACHE_SECONDS: 300,
  FLEET_OWNER_CACHE_SECONDS: 300,
  BASE_CACHE_SECONDS: 600,
  FLEET_SYNC_THROTTLE_SECONDS: 45,
  CACHE_PREFIX: 'petlove-v285:'
});

let __memoSpreadsheet = null;
let __memoMonitorSheet = null;
let __memoProgramWorkbook = null;
// Estas memórias duram somente a execução Apps Script. Estado operacional nunca
// é servido de CacheService; cada escrita invalida os dados que ela modificou.
let __domainMemo = Object.create(null);
let __tripVersionMemo = null;
const PETLOVE_SCHEMA_VERSION_ = '2026-10-review-1';

function invalidateOperationMemo_() { __domainMemo = Object.create(null); }
function performanceMark_(name, began, extra) {
  console.log(JSON.stringify({metric:'petlove.performance',name,ms:Date.now()-began,...(extra||{})}));
}
function memoDomain_(key, read) {
  if (!Object.prototype.hasOwnProperty.call(__domainMemo,key)) __domainMemo[key]=read();
  return __domainMemo[key];
}
function revisionDigest_(value) {
  const s=JSON.stringify(value);let a=2166136261,b=2246822519;
  for(let i=0;i<s.length;i++){a=Math.imul(a^s.charCodeAt(i),16777619);b=Math.imul(b^s.charCodeAt(i),3266489917);}
  return (a>>>0).toString(16)+(b>>>0).toString(16);
}
function tripVersionTokens_() {
  if(!__tripVersionMemo) __tripVersionMemo=PropertiesService.getScriptProperties().getProperties();
  return __tripVersionMemo;
}
function tripRevision_(value) {
  let t=value;
  if(typeof value==='string'){
    t=findMonitorTripBasicByProtocol_(value);
    if(!t&&getProgramSourceId_(false)){
      const source=findProgramTripByProtocol_(value);
      if(source)t=fleetTripWithCsvAssignment_(applyBaseAddresses_({...source,status:source.status||PETLOVE_CFG.PROGRAMMED_STATUS},getBasesIndex_()),fleetAllocationSourceIndex_());
    }
  }
  if(!t)return '';
  return revisionDigest_([t.protocol,t.status,t.cargaDt,t.driver,t.cpf,t.plate,t.trailer1,t.trailer2,t.frotista,t.tipologia,
    t.origin,t.destinations,t.dataColetaDate,t.etaOrigemDate,t.etaDates,
    tripVersionTokens_()['petlove.trip.revision.'+t.protocol]||'']);
}
function assertTripRevision_(trip,payload) {
  const expected=String((payload||{}).expectedRevision||(payload||{}).revision||'');
  if(expected&&expected!==tripRevision_(trip))throw Error('CONFLITO_REVISAO: esta viagem foi alterada por outra pessoa. Atualize a tela antes de salvar.');
}
function touchTripRevision_(protocol) {
  const token=Utilities.getUuid(),key='petlove.trip.revision.'+protocol;
  PropertiesService.getScriptProperties().setProperty(key,token);
  tripVersionTokens_()[key]=token;
  invalidateOperationMemo_();
  return token;
}

function ensureDomainSheet_(ss,name,headers,setup) {
  const key='schema:'+name;
  if(__domainMemo[key]&&!setup)return __domainMemo[key];
  let sh=ss.getSheetByName(name),created=false,migrated=false;
  if(!sh){sh=ss.insertSheet(name);created=true;}
  if(sh.getMaxColumns()<headers.length)sh.insertColumnsAfter(sh.getMaxColumns(),headers.length-sh.getMaxColumns());
  const width=Math.max(1,sh.getLastColumn());
  const current=created?[]:sh.getRange(1,1,1,Math.max(width,headers.length)).getDisplayValues()[0];
  for(let i=0;i<headers.length;i++)if(current[i]&&String(current[i]).trim()!==headers[i])throw Error('Cabeçalho inesperado em '+name+', coluna '+(i+1)+'. Revise o esquema antes de continuar.');
  if(created||headers.some((h,i)=>current[i]!==h)){
    sh.getRange(1,1,1,headers.length).setValues([headers]);migrated=true;
  }
  if(created||migrated||setup){
    styleHeader_(sh,headers.length);sh.setFrozenRows(1);
    PropertiesService.getScriptProperties().setProperty('petlove.schema.'+name,PETLOVE_SCHEMA_VERSION_);
  }
  __domainMemo[key]=sh;return sh;
}

function perfCacheGetJson_(key) {
  try {
    const raw = CacheService.getScriptCache().get(PERF_CFG.CACHE_PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}
function perfCachePutJson_(key, value, seconds) {
  try { CacheService.getScriptCache().put(PERF_CFG.CACHE_PREFIX + key, JSON.stringify(value), seconds); } catch (_) {}
}
function perfCacheDelete_(...keys) {
  try {
    const cache = CacheService.getScriptCache();
    keys.filter(Boolean).forEach(k => cache.remove(PERF_CFG.CACHE_PREFIX + k));
  } catch (_) {}
}

const EVENT_HEADERS = [
  'ID_EVENTO', 'DATA_HORA_EVENTO', 'REGISTRADO_EM', 'OPERADOR',
  'PROTOCOLO', 'CARGA_DT', 'CAVALO', 'MOTORISTA', 'SERVICO',
  'TIPO_EVENTO', 'ETAPA', 'BASE', 'STATUS_ANTERIOR', 'STATUS_NOVO',
  'OBSERVACAO', 'ORIGEM_REGISTRO', 'FROTISTA', 'TIPOLOGIA',
  'VALIDO', 'ANULADO_EM', 'ANULADO_POR',
  'EVIDENCIA_ID', 'EVIDENCIA_STATUS', 'EVIDENCIA_PROVIDER', 'EVIDENCIA_OBJECT_KEY',
  'EVIDENCIA_NOME_ORIGINAL', 'EVIDENCIA_MIME', 'EVIDENCIA_BYTES', 'EVIDENCIA_REGISTRADA_EM',
  'EVIDENCIAS_JSON', 'REINICIO_PREVISTO'
];

const SM_HEADERS = ['PROTOCOLO', 'SM', 'REGISTRADO_EM', 'OPERADOR'];
const PROGRAM_OP_HEADERS = ['ID_REGISTRO', 'PROTOCOLO', 'COMENTARIO', 'REGISTRADO_EM', 'OPERADOR'];

function runtimeAccess_(required) {
  const props = PropertiesService.getScriptProperties();
  const cfg = {
    dashboardKey: String(props.getProperty('PETLOVE_DASHBOARD_KEY') || '').trim(),
    apiToken: String(props.getProperty('PETLOVE_API_TOKEN') || '').trim()
  };
  if (required && (!cfg.dashboardKey || !cfg.apiToken)) {
    throw new Error('Configuração de acesso incompleta. Execute configurarSeguranca() pelo editor do projeto.');
  }
  return cfg;
}

function assertAdminContext_() {
  try {
    const ui = SpreadsheetApp.getUi();
    if (!ui) throw new Error('UI indisponível');
    return ui;
  } catch (_) {
    throw new Error('Operação administrativa indisponível neste contexto.');
  }
}

function configurarSeguranca() {
  const ui = assertAdminContext_();
  const props = PropertiesService.getScriptProperties();

  const dash = ui.prompt(
    'Configuração de acesso',
    'Cole somente a chave que aparece depois de ?key= no link atual do dashboard.',
    ui.ButtonSet.OK_CANCEL
  );
  if (dash.getSelectedButton() !== ui.Button.OK) return { ok: false, cancelled: true };
  const dashboardKey = String(dash.getResponseText() || '').trim();
  if (dashboardKey.length < 24) throw new Error('Chave do dashboard inválida.');

  const api = ui.prompt(
    'Configuração de acesso',
    'Cole o apiToken atual que está no config.js do robô local.',
    ui.ButtonSet.OK_CANCEL
  );
  if (api.getSelectedButton() !== ui.Button.OK) return { ok: false, cancelled: true };
  const apiToken = String(api.getResponseText() || '').trim();
  if (apiToken.length < 24) throw new Error('Token da integração inválido.');

  props.setProperty('PETLOVE_DASHBOARD_KEY', dashboardKey);
  props.setProperty('PETLOVE_API_TOKEN', apiToken);
  ui.alert('Configuração de acesso salva nas propriedades privadas do projeto.');
  return { ok: true };
}


function extractSpreadsheetId_(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  return m ? m[1] : s;
}

function getProgramSourceId_(required) {
  const id = String(PropertiesService.getScriptProperties().getProperty('PETLOVE_PROGRAM_SOURCE_ID') || '').trim();
  if (required && !id) throw new Error('Fonte de programação ainda não configurada.');
  return id;
}

function getProgramSheet_() {
  const ss = getProgramWorkbook_();
  const sheet = ss.getSheetByName(PETLOVE_CFG.PROGRAM_SOURCE_SHEET);
  if (!sheet) throw new Error('A programação ainda não está disponível.');
  return sheet;
}

function configurarFrotas() {
  const ui = assertAdminContext_();
  const resposta = ui.prompt(
    'Configurar Frotas',
    'Cole a URL da planilha de programação que contém ACOMPANHAMENTO, CSV, LEVANTAMENTO e BASE FROTISTA.',
    ui.ButtonSet.OK_CANCEL
  );
  if (resposta.getSelectedButton() !== ui.Button.OK) return { ok:false, cancelled:true };

  const id = extractSpreadsheetId_(resposta.getResponseText());
  if (!id || id.length < 20) throw new Error('Planilha de programação inválida.');

  const source = SpreadsheetApp.openById(id);
  [PETLOVE_CFG.PROGRAM_SOURCE_SHEET, PETLOVE_CFG.PROGRAM_CSV_SHEET, PETLOVE_CFG.DRIVER_MASTER_SHEET, PETLOVE_CFG.FLEET_OWNER_SHEET]
    .forEach(name => {
      if (!source.getSheetByName(name)) throw new Error(`A aba ${name} não foi encontrada nessa planilha.`);
    });
  const sheet = source.getSheetByName(PETLOVE_CFG.PROGRAM_SOURCE_SHEET);
  const map = getHeaderMap_(sheet, PETLOVE_CFG.PROGRAM_HEADER_ROW);
  requiredSourceColumns_(map);
  validateFleetSourceStructure_(source);

  PropertiesService.getScriptProperties().setProperty('PETLOVE_PROGRAM_SOURCE_ID', id);
  instalarGatilhoFrotas_();
  const sync = sincronizarProgramacaoFrotas();
  ui.alert(`Frotas configurado. ${sync.inserted || 0} viagem(ns) nova(s) sincronizada(s).`);
  return { ok:true, inserted:sync.inserted || 0 };
}

function instalarGatilhoFrotas_() {
  const handler = 'sincronizarProgramacaoFrotas';
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === handler)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger(handler).timeBased().everyMinutes(5).create();
  return true;
}


function getProgramWorkbook_() {
  if (__memoProgramWorkbook) return __memoProgramWorkbook;
  __memoProgramWorkbook = SpreadsheetApp.openById(getProgramSourceId_(true));
  return __memoProgramWorkbook;
}

function getProgramAuxSheet_(name) {
  const sheet = getProgramWorkbook_().getSheetByName(name);
  if (!sheet) throw new Error(`A aba ${name} não foi encontrada na base operacional.`);
  return sheet;
}

function findHeaderRow_(sheet, requiredGroups, maxRows) {
  const rows = Math.min(Number(maxRows || 12), Math.max(1, sheet.getLastRow()));
  const cols = Math.max(1, sheet.getLastColumn());
  const values = sheet.getRange(1, 1, rows, cols).getDisplayValues();
  for (let r = 0; r < values.length; r++) {
    const map = {};
    values[r].forEach((v, i) => { if (String(v || '').trim()) map[normalizeHeader_(v)] = i; });
    const ok = requiredGroups.every(group => group.some(h => map[normalizeHeader_(h)] != null));
    if (ok) return { row:r + 1, map };
  }
  throw new Error(`Cabeçalho esperado não encontrado na aba ${sheet.getName()}.`);
}

function headerIdx_(map, names, required) {
  for (const name of names) {
    const idx = map[normalizeHeader_(name)];
    if (idx != null) return idx;
  }
  if (required) throw new Error(`Cabeçalho obrigatório não encontrado: ${names.join(' / ')}`);
  return -1;
}

function csvStructure_(workbook) {
  const sheet = workbook ? workbook.getSheetByName(PETLOVE_CFG.PROGRAM_CSV_SHEET) : getProgramAuxSheet_(PETLOVE_CFG.PROGRAM_CSV_SHEET);
  if (!sheet) throw new Error(`A aba ${PETLOVE_CFG.PROGRAM_CSV_SHEET} não foi encontrada na base operacional.`);
  const h = findHeaderRow_(sheet, [['PROTOCOLO'], ['CPF'], ['CAVALO']], 12);
  const m = h.map;
  return { sheet, headerRow:h.row, c:{
    protocol:headerIdx_(m,['PROTOCOLO'],true),
    driver:headerIdx_(m,['MOTORISTA'],false),
    cpf:headerIdx_(m,['CPF'],true),
    frotista:headerIdx_(m,['FROTISTA'],false),
    tipologia:headerIdx_(m,['TIPOLOGIA'],false),
    cavalo:headerIdx_(m,['CAVALO'],true),
    carreta1:headerIdx_(m,['CARRETA'],false),
    carreta2:headerIdx_(m,['CARRETA 2'],false),
    cargaDt:headerIdx_(m,['CARGA DT','CAGA DT'],false)
  }};
}

function driverStructure_(workbook) {
  const sheet = workbook ? workbook.getSheetByName(PETLOVE_CFG.DRIVER_MASTER_SHEET) : getProgramAuxSheet_(PETLOVE_CFG.DRIVER_MASTER_SHEET);
  if (!sheet) throw new Error(`A aba ${PETLOVE_CFG.DRIVER_MASTER_SHEET} não foi encontrada na base operacional.`);
  const h = findHeaderRow_(sheet, [['MOTORISTA'],['CPF'],['PERFIL'],['CAVALO']], 12);
  const m = h.map;
  return { sheet, headerRow:h.row, c:{
    name:headerIdx_(m,['MOTORISTA'],true), cpf:headerIdx_(m,['CPF'],true), profile:headerIdx_(m,['PERFIL'],true),
    cavalo:headerIdx_(m,['CAVALO'],true), carreta1:headerIdx_(m,['CARRETA'],false), carreta2:headerIdx_(m,['CARRETA 2'],false),
    anoCavalo:headerIdx_(m,['ANO CAVALO'],false), anoCarreta1:headerIdx_(m,['ANO CARRETA'],false), anoCarreta2:headerIdx_(m,['ANO CARRETA 2'],false),
    contato:headerIdx_(m,['CONTATO'],false), frotista:headerIdx_(m,['PATRÃO/FROTISTA','PATRAO/FROTISTA'],true),
    intermediario:headerIdx_(m,['INTERMEDIARIO','INTERMEDIÁRIO'],false), banco:headerIdx_(m,['BANCO'],false),
    agencia:headerIdx_(m,['AG.','AG','AGENCIA','AGÊNCIA'],false), conta:headerIdx_(m,['C/C','CC','CONTA'],false),
    titular:headerIdx_(m,['TITULAR'],false), pix:headerIdx_(m,['PIX'],false), tag:headerIdx_(m,['NUMERO DA TAG','NÚMERO DA TAG'],false)
  }};
}

function fleetOwnerStructure_(workbook) {
  const sheet = workbook ? workbook.getSheetByName(PETLOVE_CFG.FLEET_OWNER_SHEET) : getProgramAuxSheet_(PETLOVE_CFG.FLEET_OWNER_SHEET);
  if (!sheet) throw new Error(`A aba ${PETLOVE_CFG.FLEET_OWNER_SHEET} não foi encontrada na base operacional.`);
  const h = findHeaderRow_(sheet, [['PATRÃO/FROTISTA','PATRAO/FROTISTA']], 12);
  const m = h.map;
  return { sheet, headerRow:h.row, c:{
    name:headerIdx_(m,['PATRÃO/FROTISTA','PATRAO/FROTISTA'],true), contato:headerIdx_(m,['CONTATO'],false),
    link:headerIdx_(m,['LINK'],false), document:headerIdx_(m,['CPF/CNPJ','CPF CNPJ'],false), banco:headerIdx_(m,['BANCO'],false),
    agencia:headerIdx_(m,['AG.','AG','AGENCIA','AGÊNCIA'],false), conta:headerIdx_(m,['C/C','CC','CONTA'],false),
    titular:headerIdx_(m,['TITULAR'],false), pix:headerIdx_(m,['PIX'],false)
  }};
}

function validateFleetSourceStructure_(ss) {
  csvStructure_(ss); driverStructure_(ss); fleetOwnerStructure_(ss);
  return true;
}

function normalizeCpfDigits_(v) { return String(v || '').replace(/\D/g,'').slice(0,11); }
function normalizeNameKey_(v) { return normalizeHeader_(v).replace(/\s+/g,' ').trim(); }

function readDriverCatalog_() {
  const cached = perfCacheGetJson_('drivers');
  if (Array.isArray(cached)) return cached;
  const st = driverStructure_();
  const last = st.sheet.getLastRow();
  if (last <= st.headerRow) return [];
  const rows = st.sheet.getRange(st.headerRow + 1, 1, last - st.headerRow, st.sheet.getLastColumn()).getDisplayValues();
  const out = rows.map((r, i) => ({
    row:st.headerRow + 1 + i,
    name:String(r[st.c.name] || '').trim(), cpf:String(r[st.c.cpf] || '').trim(), profile:String(r[st.c.profile] || '').trim(),
    cavalo:String(r[st.c.cavalo] || '').trim(), carreta1:st.c.carreta1>=0?String(r[st.c.carreta1]||'').trim():'',
    carreta2:st.c.carreta2>=0?String(r[st.c.carreta2]||'').trim():'', frotista:String(r[st.c.frotista] || '').trim()
  })).filter(x => realValue_(x.name) && realValue_(x.cpf) && normalizeCpfDigits_(x.cpf).length === 11);
  perfCachePutJson_('drivers', out, PERF_CFG.DRIVER_CACHE_SECONDS);
  return out;
}

function readFleetOwners_() {
  const cached = perfCacheGetJson_('fleetOwners');
  if (Array.isArray(cached)) return cached;
  const st = fleetOwnerStructure_();
  const last = st.sheet.getLastRow();
  if (last <= st.headerRow) return [];
  const vals = st.sheet.getRange(st.headerRow + 1, 1, last - st.headerRow, st.sheet.getLastColumn()).getDisplayValues();
  const out = vals.map((r,i)=>({
    row:st.headerRow+1+i, name:String(r[st.c.name]||'').trim(), contato:st.c.contato>=0?String(r[st.c.contato]||'').trim():'',
    link:st.c.link>=0?String(r[st.c.link]||'').trim():'', document:st.c.document>=0?String(r[st.c.document]||'').trim():'',
    banco:st.c.banco>=0?String(r[st.c.banco]||'').trim():'', agencia:st.c.agencia>=0?String(r[st.c.agencia]||'').trim():'',
    conta:st.c.conta>=0?String(r[st.c.conta]||'').trim():'', titular:st.c.titular>=0?String(r[st.c.titular]||'').trim():'',
    pix:st.c.pix>=0?String(r[st.c.pix]||'').trim():''
  })).filter(x=>realValue_(x.name));
  perfCachePutJson_('fleetOwners', out, PERF_CFG.FLEET_OWNER_CACHE_SECONDS);
  return out;
}

/**
 * A formula da CSV procura J em LEVANTAMENTO!B:B com igualdade de TIPO.
 * Uma matricula numerica com mascara 000.000.000-00 NAO corresponde
 * a um CPF textual com pontos, mesmo que o usuario veja o mesmo numero.
 * Capturamos o valor nativo de B e seu formato SEM mudar o cadastro.
 */
function fleetCpfSourceValue_(driverRec) {
  const st=driverStructure_();
  const row=Number(driverRec && driverRec.row);
  if (!Number.isInteger(row) || row<=st.headerRow) {
    throw new Error('Cadastro de motorista sem linha de referencia. Atualize Frotas e tente novamente.');
  }
  const cell=st.sheet.getRange(row,st.c.cpf+1);
  const shown=String(cell.getDisplayValue()||'').trim();
  if (normalizeCpfDigits_(shown)!==normalizeCpfDigits_(driverRec.cpf)) {
    throw new Error('O CPF do cadastro mudou desde que o Frotas foi aberto. Atualize a pagina antes de alocar.');
  }
  const value=cell.getValue();
  if (value instanceof Date || (typeof value!=='string' && typeof value!=='number') || String(value).trim()==='') {
    throw new Error('CPF do LEVANTAMENTO tem formato invalido. Corrija o cadastro antes de alocar.');
  }
  return {value,format:cell.getNumberFormat()||'@',shown};
}

function findDriverByCpf_(cpf) {
  const digits=normalizeCpfDigits_(cpf);
  return readDriverCatalog_().find(d=>normalizeCpfDigits_(d.cpf)===digits) || null;
}

function findDriverByKey_(key) {
  const k=String(key||'').trim();
  if (!k) return null;
  return readDriverCatalog_().find(d=>normalizeCpfDigits_(d.cpf)===normalizeCpfDigits_(k) || normalizeNameKey_(d.name)===normalizeNameKey_(k)) || null;
}

function uniqueDriversByCpf_() {
  const seen=new Set();
  return readDriverCatalog_().filter(d=>{
    const cpf=normalizeCpfDigits_(d.cpf);
    if(seen.has(cpf)) return false;
    seen.add(cpf);
    return true;
  });
}

function findFleetOwnerByName_(name) {
  const k=normalizeNameKey_(name);
  return readFleetOwners_().find(f=>normalizeNameKey_(f.name)===k) || null;
}

function findRowByValue_(sheet, headerRow, colIndex, value) {
  const last=sheet.getLastRow();
  if (last<=headerRow) return -1;
  const vals=sheet.getRange(headerRow+1,colIndex+1,last-headerRow,1).getDisplayValues();
  const target=String(value||'').trim();
  const idx=vals.findIndex(r=>String(r[0]||'').trim()===target);
  return idx<0?-1:headerRow+1+idx;
}

function findCsvRowRef_(protocol) {
  const s=csvStructure_();
  const row=findRowByValue_(s.sheet,s.headerRow,s.c.protocol,protocol);
  if(row<0) throw new Error(`O protocolo ${protocol} não foi localizado na base de programação.`);
  return {...s,row};
}

function setIfColumn_(row, idx, value) { if (idx>=0) row[idx]=value; }

function appendDriverRecord_(data, ownerData) {
  const s=driverStructure_();
  if(findDriverByCpf_(data.cpf)) throw new Error('Já existe motorista cadastrado com este CPF.');
  const row=new Array(s.sheet.getLastColumn()).fill('');
  setIfColumn_(row,s.c.name,data.name);setIfColumn_(row,s.c.cpf,data.cpf);setIfColumn_(row,s.c.profile,data.profile);
  setIfColumn_(row,s.c.cavalo,data.cavalo);setIfColumn_(row,s.c.carreta1,data.carreta1||'-');setIfColumn_(row,s.c.carreta2,data.carreta2||'-');
  setIfColumn_(row,s.c.anoCavalo,data.anoCavalo||'');setIfColumn_(row,s.c.anoCarreta1,data.anoCarreta1||'');setIfColumn_(row,s.c.anoCarreta2,data.anoCarreta2||'');
  setIfColumn_(row,s.c.contato,data.contato||'');setIfColumn_(row,s.c.frotista,data.frotista);setIfColumn_(row,s.c.intermediario,data.intermediario||'');
  setIfColumn_(row,s.c.tag,data.tag||'');
  const dest=s.sheet.getLastRow()+1;
  const isAutonomous=normalizeNameKey_(data.frotista)==='AUTONOMO';
  let autonomousSheet=null, autonomousRow=0;
  try {
    if(isAutonomous) {
      autonomousSheet=sourceAuxSheet_(getProgramWorkbook_(),AUTONOMOUS_BANK_SHEET_,AUTONOMOUS_BANK_HEADERS_,true);
      if(findOverrideRow_(autonomousSheet,data.cpf)>0) throw new Error('Já existem dados bancários de autônomo para este CPF.');
      autonomousRow=autonomousSheet.getLastRow()+1;
      autonomousSheet.getRange(autonomousRow,1,1,AUTONOMOUS_BANK_HEADERS_.length).setValues([[
        data.cpf,ownerData.banco,ownerData.agencia,ownerData.conta,ownerData.titular,ownerData.pix
      ]]);
    }
    // O formulário preenche A:L e R. M:Q pertencem ao PROCX do banco.
    s.sheet.getRange(dest,1,1,12).setValues([row.slice(0,12)]);
    if(s.c.tag>=0) s.sheet.getRange(dest,s.c.tag+1).setValue(data.tag||'');
    const formula=isAutonomous
      ? `=SEERRO(PROCX(B${dest};'${AUTONOMOUS_BANK_SHEET_}'!A:A;'${AUTONOMOUS_BANK_SHEET_}'!B:F);SEERRO(PROCX(K${dest};'BASE FROTISTA'!A:A;'BASE FROTISTA'!E:I);""))`
      : `=SEERRO(PROCX(K${dest};'BASE FROTISTA'!A:A;'BASE FROTISTA'!E:I);"")`;
    s.sheet.getRange(dest,13).setFormula(formula);
    SpreadsheetApp.flush();
    perfCacheDelete_('drivers');
    return dest;
  } catch(err) {
    let failed='';
    try {if(s.sheet.getLastRow()>=dest && String(s.sheet.getRange(dest,s.c.cpf+1).getDisplayValue())===data.cpf) s.sheet.deleteRow(dest);}catch(e){failed+=' LEVANTAMENTO: '+e.message;}
    try {if(autonomousRow && autonomousSheet && String(autonomousSheet.getRange(autonomousRow,1).getDisplayValue())===data.cpf) autonomousSheet.deleteRow(autonomousRow);}catch(e){failed+=' BANCOS_AUTONOMOS: '+e.message;}
    throw new Error(String(err.message||err)+(failed?' ALERTA: reversão incompleta:'+failed:''));
  }
}

// O Frotas pode alocar um motorista já cadastrado em outro cavalo. A fórmula
// do frotista usa a placa da viagem; por isso cada par CPF + cavalo precisa
// ter sua própria linha no LEVANTAMENTO.
function ensureDriverPlateRecord_(driverRec, cavalo, carreta1, carreta2, profile) {
  const st=driverStructure_(),sh=st.sheet;
  const cpf=normalizeCpfDigits_(driverRec.cpf),plate=normalizePlateInput_(cavalo);
  const last=sh.getLastRow();
  if(last>st.headerRow) {
    const rows=sh.getRange(st.headerRow+1,1,last-st.headerRow,Math.max(st.c.cpf,st.c.cavalo)+1).getDisplayValues();
    if(rows.some(r=>normalizeCpfDigits_(r[st.c.cpf])===cpf && normalizePlateInput_(r[st.c.cavalo])===plate)) return null;
  }
  const sourceRow=Number(driverRec.row);
  if(!Number.isInteger(sourceRow)||sourceRow<=st.headerRow||sourceRow>last)
    throw new Error('Cadastro do motorista mudou. Atualize o Frotas e tente novamente.');
  const source=sh.getRange(sourceRow,1,1,12).getValues()[0];
  if(normalizeCpfDigits_(source[st.c.cpf])!==cpf)
    throw new Error('CPF do motorista mudou no LEVANTAMENTO. Atualize o Frotas.');
  const owner=String(source[st.c.frotista]||'').trim();
  if(!realValue_(owner)) throw new Error('Motorista sem frotista no LEVANTAMENTO. Corrija o cadastro antes de alocar.');
  const dest=last+1;
  if(dest>sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(),1);
  const row=source.slice();
  row[st.c.profile]=String(profile||driverRec.profile||'').trim().toUpperCase();
  row[st.c.cavalo]=plate;
  if(st.c.carreta1>=0) row[st.c.carreta1]=carreta1||'-';
  if(st.c.carreta2>=0) row[st.c.carreta2]=carreta2||'-';
  for(const col of [st.c.anoCavalo,st.c.anoCarreta1,st.c.anoCarreta2]) if(col>=0) row[col]='';
  try {
    sh.getRange(dest,1,1,12).setValues([row]);
    sh.getRange(dest,st.c.cpf+1).setNumberFormat(sh.getRange(sourceRow,st.c.cpf+1).getNumberFormat());
    if(st.c.tag>=0) sh.getRange(dest,st.c.tag+1).clearContent();
    const formula=normalizeNameKey_(owner)==='AUTONOMO'
      ? `=SEERRO(PROCX(B${dest};'${AUTONOMOUS_BANK_SHEET_}'!A:A;'${AUTONOMOUS_BANK_SHEET_}'!B:F);SEERRO(PROCX(K${dest};'BASE FROTISTA'!A:A;'BASE FROTISTA'!E:I);""))`
      : `=SEERRO(PROCX(K${dest};'BASE FROTISTA'!A:A;'BASE FROTISTA'!E:I);"")`;
    sh.getRange(dest,13).setFormula(formula);
    SpreadsheetApp.flush();
    perfCacheDelete_('drivers');
    return {sheet:sh,row:dest,cpf,plate};
  } catch(err) {
    try {if(normalizeCpfDigits_(sh.getRange(dest,st.c.cpf+1).getDisplayValue())===cpf) sh.deleteRow(dest);} catch(_) {}
    throw err;
  }
}

function rollbackDriverPlateRecord_(record) {
  if(!record) return;
  const st=driverStructure_(),sh=st.sheet;
  if(record.row>sh.getLastRow() ||
     normalizeCpfDigits_(sh.getRange(record.row,st.c.cpf+1).getDisplayValue())!==record.cpf ||
     normalizePlateInput_(sh.getRange(record.row,st.c.cavalo+1).getDisplayValue())!==record.plate)
    throw new Error('Não foi possível identificar a nova linha do LEVANTAMENTO para reversão.');
  sh.deleteRow(record.row);
  perfCacheDelete_('drivers');
}

function appendFleetOwner_(data) {
  const s=fleetOwnerStructure_();
  if(findFleetOwnerByName_(data.name)) throw new Error('Já existe um frotista com este nome.');
  const row=new Array(s.sheet.getLastColumn()).fill('');
  setIfColumn_(row,s.c.name,data.name); setIfColumn_(row,s.c.contato,data.contato); setIfColumn_(row,s.c.link,data.link||'');
  setIfColumn_(row,s.c.document,data.document); setIfColumn_(row,s.c.banco,data.banco); setIfColumn_(row,s.c.agencia,data.agencia);
  setIfColumn_(row,s.c.conta,data.conta); setIfColumn_(row,s.c.titular,data.titular); setIfColumn_(row,s.c.pix,data.pix);
  const dest=s.sheet.getLastRow()+1;
  s.sheet.getRange(dest,1,1,row.length).setValues([row]);
  perfCacheDelete_('fleetOwners');
  return dest;
}

function readRowCells_(sheet, row, indices) {
  const valid = [...new Set((indices || []).filter(i => i >= 0))].sort((a,b)=>a-b);
  if (!valid.length) return {};
  const min = valid[0], max = valid[valid.length - 1];
  const vals = sheet.getRange(row, min + 1, 1, max - min + 1).getValues()[0];
  const out = {};
  valid.forEach(i => { out[i] = vals[i - min]; });
  return out;
}
function writeRowCells_(sheet, row, pairs) {
  const list = (pairs || []).filter(x => x && x.idx >= 0).sort((a,b)=>a.idx-b.idx);
  if (!list.length) return;
  assertNoComputedFieldWrite_(sheet, list.map(x=>x.idx));
  let group = [];
  const flushGroup = () => {
    if (!group.length) return;
    const start = group[0].idx;
    sheet.getRange(row, start + 1, 1, group.length).setValues([group.map(x=>x.value)]);
    group = [];
  };
  list.forEach(item => {
    if (!group.length || item.idx === group[group.length - 1].idx + 1) group.push(item);
    else { flushGroup(); group.push(item); }
  });
  flushGroup();
}

function clearRowCells_(sheet,row,indices) {
  const valid = [...new Set((indices || []).filter(i=>i>=0))];
  assertNoComputedFieldWrite_(sheet, valid);
  const a1 = valid.map(i => sheet.getRange(row, i + 1).getA1Notation());
  if (a1.length) sheet.getRangeList(a1).clearContent();
}

// Proteção estrutural: apenas A/K são editáveis no MONITORAMENTO.
// Na CSV, o dashboard altera somente J (CPF) e M (CAVALO);
// as carretas N:O são calculadas por fórmula e não recebem setValues().
function assertNoComputedFieldWrite_(sheet, indices) {
  const name = String(sheet.getName() || '').toUpperCase();
  const allow = name === PETLOVE_CFG.MONITOR_SOURCE_SHEET ? [0,10] :
    name === PETLOVE_CFG.PROGRAM_CSV_SHEET ? [9,12] : null;
  if (allow && (indices || []).some(i=>!allow.includes(i))) {
    throw new Error(`Escrita impedida em ${name}: campo calculado por fórmula. Edite apenas as colunas autorizadas.`);
  }
  if (name === PETLOVE_CFG.DRIVER_MASTER_SHEET && (indices || []).some(i=>i>=12 && i<=16)) {
    throw new Error('Escrita impedida no LEVANTAMENTO M:Q: campos preenchidos por fórmula.');
  }
}

const FLEET_ROUTE_SHEET_ = 'FROTA_POR_VIAGEM';
const FLEET_ROUTE_HEADERS_ = ['PROTOCOLO','CARRETA','CARRETA 2','ATUALIZADO_EM','OPERADOR'];
const AUTONOMOUS_BANK_SHEET_ = 'BANCOS_AUTONOMOS';
const AUTONOMOUS_BANK_HEADERS_ = ['CPF','BANCO','AGENCIA','CONTA','TITULAR','PIX'];

function sourceAuxSheet_(workbook, name, headers, create) {
  let sh = workbook.getSheetByName(name);
  if (!sh && create) {
    sh = workbook.insertSheet(name);
    sh.getRange(1,1,1,headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  }
  if (sh) {
    const got = sh.getRange(1,1,1,headers.length).getDisplayValues()[0];
    if (headers.some((h,i)=>got[i]!==h)) throw new Error(`Cabeçalho da aba ${name} diferente do esperado. Não alterei os dados.`);
  }
  return sh;
}

function fleetRouteSheet_(create) {
  return sourceAuxSheet_(getProgramWorkbook_(),FLEET_ROUTE_SHEET_,FLEET_ROUTE_HEADERS_,create);
}

function findOverrideRow_(sheet, key) {
  if (!sheet || sheet.getLastRow()<2) return -1;
  const found = sheet.getRange(2,1,sheet.getLastRow()-1,1).getDisplayValues();
  const pos = found.findIndex(r=>String(r[0]||'').trim()===String(key||'').trim());
  return pos<0?-1:pos+2;
}

function csvCarretasFormula_(row) {
  // A busca por protocolo prevalece sobre o padrão do LEVANTAMENTO.
  // Resulta em DUAS colunas: N e O. Nunca escrever em O separadamente.
  return `=IFERROR(XLOOKUP(A${row};'${FLEET_ROUTE_SHEET_}'!A:A;'${FLEET_ROUTE_SHEET_}'!B:C);IFERROR(XLOOKUP(M${row};LEVANTAMENTO!D:D;LEVANTAMENTO!E:F);""))`;
}

function csvFrotistaFormula_(row) {
  // A placa sozinha pode pertencer a outro motorista em uma viagem antiga.
  return `=IFERROR(INDEX(FILTER(LEVANTAMENTO!K$2:K;LEVANTAMENTO!B$2:B=J${row};TRIM(LEVANTAMENTO!D$2:D)=M${row});1);"xXx")`;
}

function inspectCsvCarretas_(ref) {
  if (ref.c.carreta1 < 0 || ref.c.carreta2 < 0 || ref.c.cpf<0 || ref.c.cavalo<0) {
    throw new Error('A CSV precisa ter CPF, CAVALO, CARRETA e CARRETA 2.');
  }
  const anchor = ref.sheet.getRange(ref.row,ref.c.carreta1+1);
  const second = ref.sheet.getRange(ref.row,ref.c.carreta2+1);
  const oldFormula=anchor.getFormula();
  const oldValue=anchor.getDisplayValue();
  if (!oldFormula && oldValue) {
    throw new Error(`CSV!${anchor.getA1Notation()} contém valor fixo em vez de PROCX. Corrija a fórmula antiga antes de alterar a viagem.`);
  }
  if (oldFormula && !/PROCX|XLOOKUP/i.test(oldFormula)) {
    throw new Error(`CSV!${anchor.getA1Notation()} contém fórmula desconhecida. Interrompi para protegê-la.`);
  }
  if (oldFormula && /^#REF!/i.test(oldValue)) {
    throw new Error(`CSV!${anchor.getA1Notation()} já mostra #REF!. Verifique se há dados fixos bloqueando a expansão em O.`);
  }
  // Quando N é fórmula expansível, o valor visual em O é legítimo.
  // Quando N está vazia, um valor fixo em O é um bloqueio e não deve ser apagado.
  if (!oldFormula && second.getDisplayValue()) {
    throw new Error(`CSV!${second.getA1Notation()} está preenchida sem fórmula expansível em N. Corrija antes de continuar.`);
  }
  if (second.getFormula()) {
    throw new Error(`CSV!${second.getA1Notation()} contém fórmula individual, diferente do modelo N:O informado. Revise manualmente.`);
  }
  const cpfCell=ref.sheet.getRange(ref.row,ref.c.cpf+1);
  const plateCell=ref.sheet.getRange(ref.row,ref.c.cavalo+1);
  if (cpfCell.getFormula() || plateCell.getFormula()) {
    throw new Error('CPF ou CAVALO da CSV agora contém fórmula. Não sobrescrevi: confirme o layout.');
  }
  return { anchor,oldFormula,cpfCell,plateCell };
}

function snapshotCsvFleet_(ref) {
  const state=inspectCsvCarretas_(ref);
  const aux=fleetRouteSheet_(false);
  const overrideRow=findOverrideRow_(aux,ref.sheet.getRange(ref.row,ref.c.protocol+1).getDisplayValue());
  const typeCell = ref.c.tipologia>=0 ? ref.sheet.getRange(ref.row,ref.c.tipologia+1) : null;
  const driverCell=ref.c.driver>=0?ref.sheet.getRange(ref.row,ref.c.driver+1):null;
  const ownerCell=ref.c.frotista>=0?ref.sheet.getRange(ref.row,ref.c.frotista+1):null;
  return {ref, oldCpf:state.cpfCell.getValue(),oldPlate:state.plateCell.getValue(),
    oldCpfFormat:state.cpfCell.getNumberFormat(),
    oldDriverFormula:driverCell?driverCell.getFormula():'', oldDriverValue:driverCell?driverCell.getValue():'',
    driverFormulaTouched:false,
    oldOwnerFormula:ownerCell?ownerCell.getFormula():'',oldOwnerValue:ownerCell?ownerCell.getValue():'',
    ownerFormulaTouched:false,
    oldTipologia:typeCell?typeCell.getValue():'', oldTipologiaFormula:typeCell?typeCell.getFormula():'',
    oldTipologiaFormat:typeCell?typeCell.getNumberFormat():'',
    tipologiaTouched:false,
    oldFormula:state.oldFormula,oldNDisplay:state.anchor.getDisplayValue(),
    hadAux:!!aux,overrideRow,overrideValues:overrideRow>0?aux.getRange(overrideRow,1,1,FLEET_ROUTE_HEADERS_.length).getValues()[0]:null};
}

function restoreCsvFleetSnapshot_(snapshot) {
  const {ref}=snapshot;
  if (snapshot.tipologiaTouched && ref.c.tipologia>=0) {
    const cell=ref.sheet.getRange(ref.row,ref.c.tipologia+1);
    if (snapshot.oldTipologiaFormat) cell.setNumberFormat(snapshot.oldTipologiaFormat);
    if (snapshot.oldTipologiaFormula) cell.setFormula(snapshot.oldTipologiaFormula);
    else cell.setValue(snapshot.oldTipologia);
  }
  const aux=fleetRouteSheet_(false);
  if (aux) {
    const protocol=String(ref.sheet.getRange(ref.row,ref.c.protocol+1).getDisplayValue()||'').trim();
    const pos=findOverrideRow_(aux,protocol);
    if (snapshot.overrideValues) {
      const target=pos>0?pos:aux.getLastRow()+1;
      aux.getRange(target,1,1,FLEET_ROUTE_HEADERS_.length).setValues([snapshot.overrideValues]);
    } else if (pos>0) aux.deleteRow(pos);
  }
  const cpfRestore=ref.sheet.getRange(ref.row,ref.c.cpf+1);
  if (snapshot.oldCpfFormat) cpfRestore.setNumberFormat(snapshot.oldCpfFormat);
  cpfRestore.setValue(snapshot.oldCpf);
  if (snapshot.driverFormulaTouched && ref.c.driver>=0) {
    const cell=ref.sheet.getRange(ref.row,ref.c.driver+1);
    if (snapshot.oldDriverFormula) cell.setFormula(snapshot.oldDriverFormula);
    else cell.setValue(snapshot.oldDriverValue);
  }
  if (snapshot.ownerFormulaTouched && ref.c.frotista>=0) {
    const cell=ref.sheet.getRange(ref.row,ref.c.frotista+1);
    if(snapshot.oldOwnerFormula) cell.setFormula(snapshot.oldOwnerFormula);
    else cell.setValue(snapshot.oldOwnerValue);
  }
  ref.sheet.getRange(ref.row,ref.c.cavalo+1).setValue(snapshot.oldPlate);
  const n=ref.sheet.getRange(ref.row,ref.c.carreta1+1);
  if (snapshot.oldFormula) n.setFormula(snapshot.oldFormula);
  else n.clearContent();
  SpreadsheetApp.flush();
  delete __domainMemo.assignments;delete __domainMemo.effectiveTrips;
}

/** Confere a CSV efetivamente gravada, antes de confirmar a alocacao no dashboard. */
function verifyCsvFleetAllocation_(ref,snapshot,cpfSource,driverRec,plate) {
  if (!cpfSource || !driverRec) throw new Error('Confirmacao da alocacao sem cadastro de motorista.');
  const cpfCell=ref.sheet.getRange(ref.row,ref.c.cpf+1);
  const plateCell=ref.sheet.getRange(ref.row,ref.c.cavalo+1);
  if (String(cpfCell.getValue())!==String(cpfSource.value)) {
    throw new Error('A CSV nao manteve o CPF na coluna J. A alocacao foi interrompida.');
  }
  if (normalizePlateInput_(plateCell.getDisplayValue())!==normalizePlateInput_(plate)) {
    throw new Error('A CSV nao manteve a placa na coluna M. A alocacao foi interrompida.');
  }
  if (ref.c.driver<0) throw new Error('A coluna MOTORISTA nao foi localizada na CSV.');
  if (ref.c.frotista<0) throw new Error('A coluna FROTISTA nao foi localizada na CSV.');
  const driverCell=ref.sheet.getRange(ref.row,ref.c.driver+1);
  const existingFormula=String(driverCell.getFormula()||'');
  if (!existingFormula) {
    // O modelo da CSV usa I calculada a partir de J. Restaurar so se I VAZIA.
    if (String(driverCell.getDisplayValue()||'').trim()) {
      throw new Error('CSV!I'+ref.row+' tem nome fixo sem PROCX. Nao sobrescrevi esse dado.');
    }
    snapshot.driverFormulaTouched=true;
    driverCell.setFormula('=IFERROR(XLOOKUP(J'+ref.row+';LEVANTAMENTO!B:B;LEVANTAMENTO!A:A);"")');
  } else if (!/PROCX|XLOOKUP/i.test(existingFormula)) {
    throw new Error('CSV!I'+ref.row+' contem uma formula diferente do modelo PROCX; nao sobrescrevi.');
  }
  const ownerCell=ref.sheet.getRange(ref.row,ref.c.frotista+1);
  const ownerFormula=String(ownerCell.getFormula()||'');
  if(!ownerFormula && String(ownerCell.getDisplayValue()||'').trim() &&
     String(ownerCell.getDisplayValue()||'').trim()!=='xXx')
    throw new Error('CSV!K'+ref.row+' contém um frotista fixo. Não sobrescrevi esse dado.');
  if(ownerFormula && !/PROCX|XLOOKUP|FILTER/i.test(ownerFormula))
    throw new Error('CSV!K'+ref.row+' contém uma fórmula desconhecida. Não sobrescrevi.');
  snapshot.ownerFormulaTouched=true;
  ownerCell.setFormula(csvFrotistaFormula_(ref.row));
  // A expansao do ACOMPANHAMENTO e do MONITORAMENTO pode levar minutos;
  // a confirmacao imediata deve conferir a fonte CSV, nao essas copias.
  for (let retry=0;retry<8;retry++) {
    SpreadsheetApp.flush();
    const shown=String(driverCell.getDisplayValue()||'').trim();
    const owner=String(ownerCell.getDisplayValue()||'').trim();
    if (normalizeNameKey_(shown)===normalizeNameKey_(driverRec.name) &&
        normalizeNameKey_(owner)===normalizeNameKey_(driverRec.frotista)) return true;
    if (retry<7) Utilities.sleep(500);
  }
  const found=String(driverCell.getDisplayValue()||'').trim();
  if (/^#/.test(found)) {
    throw new Error('CSV!I'+ref.row+' apresentou '+found+' na formula do motorista. A alocacao foi revertida.');
  }
  if (normalizeNameKey_(found)===normalizeNameKey_(driverRec.name))
    throw new Error('CPF e placa chegaram a CSV, mas CSV!K'+ref.row+' não encontrou o frotista do par CPF + placa no LEVANTAMENTO. A alocação foi revertida.');
  throw new Error('CPF e placa chegaram a CSV, mas o PROCX de MOTORISTA na linha '+ref.row+
    ' nao encontrou '+driverRec.name+'. Verifique o CPF em LEVANTAMENTO!B; a alocacao foi revertida.');
}

function updateCsvFleet_(protocol, cpf, cavalo, carreta1, carreta2, operator, clear, driverRec, cpfSource, tipologia) {
  const ref=findCsvRowRef_(protocol);
  const snapshot=snapshotCsvFleet_(ref);
  try {
    const aux=fleetRouteSheet_(true);
    const prior=findOverrideRow_(aux,protocol);
    if (clear) {
      if (prior>0) aux.deleteRow(prior);
    } else {
      const row=prior>0?prior:aux.getLastRow()+1;
      aux.getRange(row,1,1,FLEET_ROUTE_HEADERS_.length).setValues([[
        protocol,carreta1||'-',carreta2||'-',new Date(),String(operator||'').trim()
      ]]);
    }
    if(!clear&&tipologia){
      if(ref.c.tipologia<0)throw new Error('CSV sem coluna TIPOLOGIA: não é possível confirmar ou alterar o perfil.');
      const typeCell=ref.sheet.getRange(ref.row,ref.c.tipologia+1);
      if(normalizeHeader_(typeCell.getDisplayValue())!==normalizeHeader_(tipologia)){
        if(typeCell.getFormula())throw new Error('A tipologia da CSV contém fórmula. Não alterei o perfil para proteger a planilha.');
        snapshot.tipologiaTouched=true;
        typeCell.setNumberFormat('@');
        typeCell.setValue(tipologia);
        SpreadsheetApp.flush();
        if(normalizeHeader_(typeCell.getDisplayValue())!==normalizeHeader_(tipologia))throw new Error('Não foi possível confirmar o novo perfil na CSV.');
      }
    }
    // N continua sendo ancora da formula expansivel N:O.
    ref.sheet.getRange(ref.row,ref.c.carreta1+1).setFormula(csvCarretasFormula_(ref.row));
    if (!clear && cpfSource) {
      // CPF em J precisa ter o MESMO tipo (numero/texto) que LEVANTAMENTO!B.
      // Uma mascara numerica nao e o mesmo que uma string '000.000.000-00'.
      ref.sheet.getRange(ref.row,ref.c.cpf+1).setNumberFormat(cpfSource.format);
    }
    if (clear) {
      clearRowCells_(ref.sheet,ref.row,[ref.c.cpf,ref.c.cavalo]);
    } else {
      writeRowCells_(ref.sheet,ref.row,[{idx:ref.c.cpf,value:cpf},{idx:ref.c.cavalo,value:cavalo}]);
    }
    SpreadsheetApp.flush();
    delete __domainMemo.assignments;delete __domainMemo.effectiveTrips;
    const actual=ref.sheet.getRange(ref.row,ref.c.carreta1+1).getDisplayValue();
    if (/^#REF!/i.test(actual)) throw new Error(`A fórmula de CSV!N${ref.row} não conseguiu expandir em O. Nenhuma célula de resultado deve conter dados fixos.`);
    if (!clear) verifyCsvFleetAllocation_(ref,snapshot,cpfSource,driverRec,cavalo);
    return {ref,snapshot};
  } catch (err) {
    let rollback='';
    try {restoreCsvFleetSnapshot_(snapshot);} catch(e){rollback=' ALERTA: rollback CSV incompleto: '+e.message;}
    throw new Error(String(err.message||err)+rollback);
  }
}

function writeCsvAllocation_(protocol, cpf, cavalo, carreta1, carreta2, operator, driverRec, tipologia) {
  formatCpfInput_(cpf); // valida o CPF recebido sem alterar seu tipo de armazenamento
  const cpfSource=fleetCpfSourceValue_(driverRec);
  const validCpf=cpfSource.value;
  const validCavalo=assertPlateInput_(cavalo,'Placa do cavalo');
  const validCarreta=value => {
    const v=String(value||'').trim();
    return !v || v==='-' ? '-' : assertPlateInput_(v,'Placa da carreta');
  };
  return updateCsvFleet_(protocol,validCpf,validCavalo,validCarreta(carreta1),validCarreta(carreta2),operator,false,driverRec,cpfSource,tipologia);
}

function clearCsvAllocation_(protocol) {
  return updateCsvFleet_(protocol,'','','','','',true);
}

// Auditoria sem modificar planilhas; execute antes de tentar restaurar dados já danificados.
function diagnosticarFormulasFrotas() {
  assertAdminContext_();
  const csv=csvStructure_(),mon=getMonitorSheet_();
  const problems=[];
  const lc=csv.sheet.getLastRow(),lm=mon.getLastRow();
  if (lc>csv.headerRow) {
    const rows=csv.sheet.getRange(csv.headerRow+1,1,lc-csv.headerRow,Math.max(csv.c.carreta1,csv.c.carreta2,csv.c.protocol)+1);
    const forms=rows.getFormulas(),display=rows.getDisplayValues();
    forms.forEach((r,i)=>{
      if (!display[i][csv.c.protocol]) return;
      const row=csv.headerRow+i+1;
      if (!r[csv.c.carreta1] || /^#REF!/i.test(display[i][csv.c.carreta1]))
        problems.push(`CSV!N${row}: fórmula ausente ou expansão bloqueada (${display[i][csv.c.protocol]})`);
    });
  }
  if (lm>PETLOVE_CFG.MONITOR_HEADER_ROW) {
    const count=lm-PETLOVE_CFG.MONITOR_HEADER_ROW;
    const ids=mon.getRange(PETLOVE_CFG.MONITOR_HEADER_ROW+1,1,count,1).getDisplayValues();
    const fo=mon.getRange(PETLOVE_CFG.MONITOR_HEADER_ROW+1,13,count,1).getFormulas();
    const d=mon.getRange(PETLOVE_CFG.MONITOR_HEADER_ROW+1,13,count,1).getDisplayValues();
    ids.forEach((r,i)=>{
      if(!r[0])return;
      if(!fo[i][0] || /^#REF!/i.test(d[i][0]))
        problems.push(`MONITORAMENTO!M${i+PETLOVE_CFG.MONITOR_HEADER_ROW+1}: PROCX ausente ou bloqueado (${r[0]})`);
    });
  }
  console.log(JSON.stringify(problems,null,2));
  return {ok:true,total:problems.length,problems:problems.slice(0,100),truncated:problems.length>100};
}


function formatFleetOwnerPayload_(p) {
  const name=String(p.name||'').trim().replace(/\s+/g,' ').toUpperCase();
  if(!name) throw new Error('Informe o nome do frotista.');
  const out={name, contato:String(p.contato||'').replace(/\D/g,''), link:String(p.link||'').trim(), document:String(p.document||'').trim(),
    banco:String(p.banco||'').trim().toUpperCase(), agencia:String(p.agencia||'').trim(), conta:String(p.conta||'').trim(),
    titular:String(p.titular||'').trim().toUpperCase(), pix:String(p.pix||'').trim()};
  ['contato','document','banco','agencia','conta','titular','pix'].forEach(k=>{if(!out[k]) throw new Error(`Preencha o campo ${k} do novo frotista.`);});
  return out;
}

function validarFrotasV27() {
  const ui=assertAdminContext_();
  const ss=getProgramWorkbook_(); validateFleetSourceStructure_(ss);
  ui.alert('Estrutura do Frotas validada: CSV, LEVANTAMENTO e BASE FROTISTA estão disponíveis.');
  return {ok:true};
}

function getProgramTrips_() {
  return memoDomain_('programTrips',()=>readTripsFromSheet_(getProgramSheet_(), PETLOVE_CFG.PROGRAM_HEADER_ROW, false));
}

function findProgramTripByProtocol_(protocol) {
  const sheet = getProgramSheet_();
  const map = getHeaderMap_(sheet, PETLOVE_CFG.PROGRAM_HEADER_ROW);
  const c = requiredSourceColumns_(map);
  const cacheKey = `programRow:${String(protocol || '').trim()}`;
  let row = -1;
  const cached = perfCacheGetJson_(cacheKey);
  if (cached && Number(cached.row) > PETLOVE_CFG.PROGRAM_HEADER_ROW) {
    const candidate = Number(cached.row);
    const check = sheet.getRange(candidate, 1, 1, Math.max(c.protocol,c.origin,c.dest1)+1).getDisplayValues()[0];
    if (String(check[c.protocol] || '').trim() === protocol && realValue_(check[c.origin]) && realValue_(check[c.dest1])) row = candidate;
    else perfCacheDelete_(cacheKey);
  }
  if (row < 0) {
    const lastRow = sheet.getLastRow();
    if (lastRow <= PETLOVE_CFG.PROGRAM_HEADER_ROW) return null;
    const vals = sheet.getRange(PETLOVE_CFG.PROGRAM_HEADER_ROW + 1, 1, lastRow - PETLOVE_CFG.PROGRAM_HEADER_ROW, Math.max(c.protocol,c.origin,c.dest1)+1).getDisplayValues();
    const matches=vals.map((r,i)=>String(r[c.protocol]||'').trim()===protocol?{row:PETLOVE_CFG.PROGRAM_HEADER_ROW+1+i,real:realValue_(r[c.origin])&&realValue_(r[c.dest1])}:null).filter(Boolean);
    if (!matches.length) return null;
    const real=matches.filter(x=>x.real);
    row=(real[0]||matches[0]).row;
    perfCachePutJson_(cacheKey, {row}, 600);
  }
  const range = sheet.getRange(row, 1, 1, sheet.getLastColumn());
  return tripFromRowData_(range.getValues()[0], range.getDisplayValues()[0], c);
}

function realValue_(value) {
  const s = String(value == null ? '' : value).trim();
  // Erros do Google Sheets NÃO são valores operacionais preenchidos.
  return !!s && s !== '-' && !/^#(?:REF!|N\/A|N\/D|VALUE!|VALOR!|ERROR!|ERRO!|DIV\/0!|NAME\?|NOME\?|NUM!|NULL!)/i.test(s);
}

function fleetRequirements_(tipologia) {
  const t = normalizeHeader_(tipologia);
  if (t.includes('BITREM') || t.includes('RODOTREM')) return { cavalo:true, carreta1:true, carreta2:true, type:t };
  if (t.includes('CARRETA') || t === '9 EIXOS') return { cavalo:true, carreta1:true, carreta2:false, type:t };
  if (t === '3/4' || t.includes('TRUCK') || t.includes('TOCO')) return { cavalo:true, carreta1:false, carreta2:false, type:t || 'RIGIDO' };
  return { cavalo:true, carreta1:false, carreta2:false, optionalTrailers:true, type:t || 'OUTRO' };
}

function fleetAllocationProfile_(value) {
  const key=normalizeHeader_(value);
  const allowed={'3/4':'3/4','TOCO':'Toco','TRUCK':'Truck','CARRETA':'Carreta','BITREM':'Bitrem','RODOTREM':'Rodotrem','9 EIXOS':'9 eixos'};
  if(!allowed[key]) throw new Error('Selecione um perfil válido para a alocação.');
  return allowed[key];
}

function isFleetAssigned_(trip) {
  if (!trip || !realValue_(trip.driver) || !realValue_(trip.cpf) || !realValue_(trip.plate)) return false;
  const req = fleetRequirements_(trip.tipologia);
  if (req.carreta1 && !realValue_(trip.trailer1)) return false;
  if (req.carreta2 && !realValue_(trip.trailer2)) return false;
  return true;
}

function normalizePlateInput_(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function assertPlateInput_(value, label) {
  const plate = normalizePlateInput_(value);
  if (!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate)) {
    throw new Error(`${label} inválida. Informe uma placa brasileira com 7 caracteres.`);
  }
  return plate;
}

function formatCpfInput_(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length !== 11) throw new Error('CPF inválido. Informe os 11 dígitos.');
  return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
}

// 3/4 pode ser interpretado como 03/04 e exposto como 46115 no IMPORTRANGE.
// Esta normalização só reconhece o serial conhecido; a correção permanente
// dos registros da CSV fica em corrigirTipologiaTresQuartosPetLove().
function tipologiaExibicaoFrotas_(value) {
  const v = String(value == null ? '' : value).trim();
  return v === '46115' ? '3/4' : v;
}

function mergeProgramTrip_(monitorTrip, sourceTrip) {
  if (!sourceTrip) return monitorTrip;
  // ACOMPANHAMENTO/CSV é a fonte atual da programação. Isso é especialmente
  // importante quando um cadastro é desfeito e o mesmo protocolo é reutilizado:
  // o MONITORAMENTO pode ainda conter a rota e as datas do cadastro anterior.
  const pickSource = (sourceValue, monitorValue) => realValue_(sourceValue) ? sourceValue : monitorValue;
  const mergeList = (sourceList, monitorList) => {
    const source = sourceList || [], monitor = monitorList || [];
    const size = Math.max(source.length, monitor.length, 4);
    return Array.from({length:size}, (_,i) => pickSource(source[i], monitor[i]));
  };
  return {
    ...monitorTrip,
    cargaDt: pickSource(sourceTrip.cargaDt, monitorTrip.cargaDt),
    service: pickSource(sourceTrip.service, monitorTrip.service),
    origin: pickSource(sourceTrip.origin, monitorTrip.origin),
    destinations: mergeList(sourceTrip.destinations, monitorTrip.destinations),
    frotista: pickSource(sourceTrip.frotista, monitorTrip.frotista),
    tipologia: tipologiaExibicaoFrotas_(pickSource(sourceTrip.tipologia, monitorTrip.tipologia)),
    dataColetaDate: sourceTrip.dataColetaDate || monitorTrip.dataColetaDate,
    etaOrigemDate: sourceTrip.etaOrigemDate || monitorTrip.etaOrigemDate,
    cptDate: sourceTrip.cptDate || monitorTrip.cptDate,
    etaDates: mergeList(sourceTrip.etaDates, monitorTrip.etaDates).map(x => x || null),
    dataColetaDisplay: pickSource(sourceTrip.dataColetaDisplay, monitorTrip.dataColetaDisplay),
    etaOrigemDisplay: pickSource(sourceTrip.etaOrigemDisplay, monitorTrip.etaOrigemDisplay),
    cptDisplay: pickSource(sourceTrip.cptDisplay, monitorTrip.cptDisplay),
    etaDisplays: mergeList(sourceTrip.etaDisplays, monitorTrip.etaDisplays),
    enderecoOrigem: pickSource(sourceTrip.enderecoOrigem, monitorTrip.enderecoOrigem),
    destinationAddresses: mergeList(sourceTrip.destinationAddresses, monitorTrip.destinationAddresses)
  };
}

/** Remove somente o marcador criado pela sincronização da programação.
 * As demais colunas do MONITORAMENTO (inclusive fórmulas) são preservadas.
 */
function clearProgrammedMonitorPlaceholder_(protocol) {
  const wanted = String(protocol || '').trim().toUpperCase();
  const sheet = getMonitorSheet_();
  const c = requiredSourceColumns_(getHeaderMap_(sheet, PETLOVE_CFG.MONITOR_HEADER_ROW));
  const first = PETLOVE_CFG.MONITOR_HEADER_ROW + 1, last = sheet.getLastRow();
  if (last < first) throw new Error(`MONITORAMENTO: ${wanted} não foi localizado para desfazer.`);
  const width = sheet.getLastColumn();
  const shown = sheet.getRange(first, 1, last - first + 1, width).getDisplayValues();
  const eligible = [];
  shown.forEach((row, i) => {
    if (String(row[c.protocol] || '').trim().toUpperCase() !== wanted) return;
    if (!isProgrammedStatus_(row[c.sourceStatus])) return;
    if (realValue_(row[c.driver]) || realValue_(row[c.plate])) return;
    eligible.push(first + i);
  });
  if (eligible.length !== 1) {
    throw new Error(`MONITORAMENTO: esperado um marcador programado de ${wanted}; encontrados ${eligible.length}.`);
  }
  const row = eligible[0];
  const protocolCell = sheet.getRange(row, c.protocol + 1);
  const statusCell = sheet.getRange(row, c.sourceStatus + 1);
  if (protocolCell.getFormula() || statusCell.getFormula()) {
    throw new Error(`MONITORAMENTO: ${wanted} usa fórmula no protocolo ou status; exclusão bloqueada.`);
  }
  const snapshot = {
    sheet, row,
    protocolColumn:c.protocol + 1, statusColumn:c.sourceStatus + 1,
    protocolValue:protocolCell.getValue(), statusValue:statusCell.getValue()
  };
  try {
    // Status primeiro: a linha nunca fica visível como viagem sem estado definido.
    statusCell.clearContent();
    protocolCell.clearContent();
  } catch (error) {
    // Se a segunda escrita falhar, o próprio helper restaura a primeira antes
    // de devolver o erro; o chamador ainda não recebeu o snapshot neste ponto.
    try { statusCell.setValue(snapshot.statusValue); } catch (_) {}
    try { protocolCell.setValue(snapshot.protocolValue); } catch (_) {}
    throw error;
  }
  delete __domainMemo.monitorTrips;
  delete __domainMemo.effectiveTrips;
  return snapshot;
}

function restoreProgrammedMonitorPlaceholder_(snapshot) {
  if (!snapshot) return;
  snapshot.sheet.getRange(snapshot.row, snapshot.statusColumn).setValue(snapshot.statusValue);
  snapshot.sheet.getRange(snapshot.row, snapshot.protocolColumn).setValue(snapshot.protocolValue);
  delete __domainMemo.monitorTrips;
  delete __domainMemo.effectiveTrips;
}

function appendProtocolsToMonitor_(protocols) {
  const list = [...new Set((protocols || []).map(x => String(x || '').trim()).filter(Boolean))];
  if (!list.length) return 0;

  const sheet = getMonitorSheet_();
  const map = getHeaderMap_(sheet, PETLOVE_CFG.MONITOR_HEADER_ROW);
  const c = requiredSourceColumns_(map);
  if (c.sourceStatus < 0) throw new Error('MONITORAMENTO: coluna Status não encontrada. Não será inserido protocolo sem status.');

  const start = PETLOVE_CFG.MONITOR_HEADER_ROW + 1;
  const maxRows = sheet.getMaxRows();
  const values = sheet.getRange(start, c.protocol + 1, Math.max(1, maxRows - PETLOVE_CFG.MONITOR_HEADER_ROW), 1).getDisplayValues();
  let last = -1;
  for (let i = 0; i < values.length; i++) if (String(values[i][0] || '').trim()) last = i;
  const row = start + last + 1;

  const neededLast = row + list.length - 1;
  if (neededLast > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), neededLast - sheet.getMaxRows());

  // Pré-valida TODOS os destinos antes de escrever qualquer protocolo.
  // O Status (K) é o único campo operacional preenchido junto do Protocolo (A).
  // Não sobrescrever fórmulas, status existentes, nem dados da PROGRAMAÇÃO.
  const statuses = [];
  for (let i = 0; i < list.length; i++) {
    const r = row + i;
    const protocolCell = sheet.getRange(r, c.protocol + 1);
    const statusCell = sheet.getRange(r, c.sourceStatus + 1);
    if (protocolCell.getFormula() || String(protocolCell.getDisplayValue() || '').trim()) {
      throw new Error(`MONITORAMENTO!A${r}: destino ocupado. Nenhuma viagem foi adicionada.`);
    }
    if (statusCell.getFormula()) {
      throw new Error(`MONITORAMENTO!K${r}: há fórmula na coluna Status. Nenhuma viagem foi adicionada.`);
    }
    const existingStatus = String(statusCell.getDisplayValue() || '').trim();
    if (existingStatus && !isProgrammedStatus_(existingStatus)) {
      throw new Error(`MONITORAMENTO!K${r}: status já preenchido (${existingStatus}). Não sobrescrever.`);
    }
    statuses.push([existingStatus || statusForSourceSheet_(PETLOVE_CFG.PROGRAMMED_STATUS, statusCell)]);
  }

  // Grava K ANTES de A: a viagem jamais fica visível sem seu status inicial.
  // Uma falha de validação bloqueia a inserção do protocolo.
  sheet.getRange(row, c.sourceStatus + 1, list.length, 1).setValues(statuses);
  sheet.getRange(row, c.protocol + 1, list.length, 1).setValues(list.map(x => [x]));
  SpreadsheetApp.flush();
  return list.length;
}

function sincronizarProgramacaoFrotas() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sourceTrips = getProgramTrips_();
    const monitorTrips = getMonitorTrips_();
    const finalized = new Set(getFinalizedTrips_().map(t => t.protocol));
    const existing = new Set(monitorTrips.map(t => t.protocol));
    const today = new Date();
    today.setHours(0,0,0,0);

    const candidates = [];
    const seen = new Set();
    sourceTrips.forEach(t => {
      if (!t.protocol || seen.has(t.protocol) || existing.has(t.protocol) || finalized.has(t.protocol)) return;
      if (realValue_(t.driver)) return;
      if (!t.dataColetaDate || t.dataColetaDate.getTime() < today.getTime()) return;
      const st = normalizeStatusKey_(t.status || t.sourceStatus);
      if (st === 'FINALIZADO' || st === 'CANCELADO') return;
      seen.add(t.protocol);
      candidates.push(t);
    });

    candidates.sort((a,b) => dateMs_(a.dataColetaDate) - dateMs_(b.dataColetaDate));
    const inserted = appendProtocolsToMonitor_(candidates.map(t => t.protocol));
    if(inserted){delete __domainMemo.monitorTrips;delete __domainMemo.effectiveTrips;}
    return { ok:true, inserted, scanned:sourceTrips.length, at:new Date().toISOString() };
  } finally {
    lock.releaseLock();
  }
}

/** Diagnóstico SOMENTE LEITURA: protocolos presentes com Status vazio. */
function diagnosticarStatusVaziosPetLove() {
  assertAdminContext_();
  const sheet = getMonitorSheet_();
  const c = requiredSourceColumns_(getHeaderMap_(sheet, PETLOVE_CFG.MONITOR_HEADER_ROW));
  const first = PETLOVE_CFG.MONITOR_HEADER_ROW + 1;
  const last = sheet.getLastRow();
  if (last < first) return {ok:true,total:0,viagens:[]};
  const rows = sheet.getRange(first, 1, last - first + 1, sheet.getLastColumn()).getDisplayValues();
  const viagens = [];
  rows.forEach((r,i) => {
    const protocol = String(r[c.protocol] || '').trim();
    if (!protocol || String(r[c.sourceStatus] || '').trim()) return;
    const assigned = realValue_(r[c.driver]) && realValue_(r[c.plate]);
    viagens.push({linha:first+i,protocolo:protocol,placa:String(r[c.plate]||''),comMotoristaEPlaca:assigned});
  });
  console.log(JSON.stringify({total:viagens.length,viagens},null,2));
  // Não atribui status às viagens já alocadas: a etapa real precisa ser confirmada.
  return {ok:true,total:viagens.length,viagens};
}

function maybeSyncProgramacaoFrotas_(force) {
  const cache = CacheService.getScriptCache();
  const key = PERF_CFG.CACHE_PREFIX + 'fleetSync';
  if (!force && cache.get(key)) return { ok:true, inserted:0, skipped:true };
  const result = sincronizarProgramacaoFrotas();
  try { cache.put(key, '1', PERF_CFG.FLEET_SYNC_THROTTLE_SECONDS); } catch (_) {}
  return result;
}

/**
 * FROTAS v1.9.10h — lê a alocação na origem, e não em duas cadeias de
 * IMPORTRANGE/PROCX que podem estar atrasadas ou mostrar #NAME?.
 * A tipologia, horários e STATUS operacional continuam vindo do MONITORAMENTO.
 * Somente as colunas operacionais I/J/M da CSV e as carretas da aba auxiliar
 * por protocolo são usadas nesta leitura. Nenhuma célula é alterada.
 */
function fleetAllocationSourceIndex_() {
  if(__domainMemo.assignments)return __domainMemo.assignments;
  const csv=csvStructure_();
  const first=csv.headerRow+1, last=csv.sheet.getLastRow();
  const assignments=Object.create(null);
  if(last>=first) {
    const endCol=Math.max(csv.c.protocol,csv.c.driver,csv.c.cpf,csv.c.cavalo,csv.c.carreta1,csv.c.carreta2,csv.c.frotista)+1;
    const cells=csv.sheet.getRange(first,1,last-first+1,endCol).getDisplayValues();
    for(const r of cells) {
      const protocol=String(r[csv.c.protocol]||'').trim();
      if(!/^PETL\d+$/i.test(protocol)) continue;
      const cpf=String(r[csv.c.cpf]||'').trim();
      const plate=String(r[csv.c.cavalo]||'').trim().toUpperCase();
      // Mesmo sem motorista, a origem da CSV prevalece sobre um cache anterior.
      assignments[protocol]={cpf,plate,frotista:csv.c.frotista>=0?String(r[csv.c.frotista]||'').trim():'',
        driver:csv.c.driver>=0?String(r[csv.c.driver]||'').trim():'',
        trailer1:csv.c.carreta1>=0?String(r[csv.c.carreta1]||'').trim().toUpperCase():'',
        trailer2:csv.c.carreta2>=0?String(r[csv.c.carreta2]||'').trim().toUpperCase():''};
    }
  }
  const aux=fleetRouteSheet_(false);
  if(aux && aux.getLastRow()>=2) {
    const values=aux.getRange(2,1,aux.getLastRow()-1,3).getDisplayValues();
    for(const r of values) {
      const protocol=String(r[0]||'').trim();
      const record=assignments[protocol];
      if(!record) continue;
      // A aba FROTA_POR_VIAGEM guarda as placas informadas pelo operador.
      // Ela tem precedência sobre os resultados calculados nas colunas N:O.
      record.trailer1=String(r[1]||'').trim().toUpperCase();
      record.trailer2=String(r[2]||'').trim().toUpperCase();
    }
  }
  return __domainMemo.assignments = assignments;
}

function fleetTripWithCsvAssignment_(trip, sourceIndex) {
  if(!trip) return trip;
  const src=sourceIndex && sourceIndex[trip.protocol];
  if(!src) return trip; // viagem legada que não esteja presente na CSV.
  // Nunca usar '#NAME?' ou erro de fórmula como placa de carreta.
  const valid=v=>realValue_(v)?String(v).trim():'';
  const cpf=valid(src.cpf), plate=valid(src.plate);
  let driver=valid(src.driver);
  if(cpf && plate && !driver) {
    // Recuperar o nome somente por CPF válido já existente no LEVANTAMENTO.
    // Não inventar alocação quando a origem não tem CPF e placa.
    const found=findDriverByCpf_(cpf);
    if(found) driver=String(found.name||'').trim();
  }
  return {...trip,cpf,plate,driver,frotista:valid(src.frotista)||trip.frotista,
    trailer1:valid(src.trailer1),trailer2:valid(src.trailer2)};
}

/** Diagnóstico exclusivamente de leitura para PETL148. Não mostra CPF. */
function diagnosticarFrotasPetl148Atual() {
  assertAdminContext_();
  const protocol='PETL148';
  const index=fleetAllocationSourceIndex_();
  const src=index[protocol];
  if(!src)return {ok:false,protocol,motivo:'PROTOCOLO_AUSENTE_CSV'};
  const req=fleetRequirements_('Bitrem');
  const normalized=fleetTripWithCsvAssignment_({protocol,tipologia:'Bitrem'},index);
  const original=findMonitorTripByProtocol_(protocol);
  const r={ok:true,protocol,origemCsv:{motorista:realValue_(src.driver),cpf:realValue_(src.cpf),cavalo:realValue_(src.plate),
    carreta1:realValue_(src.trailer1),carreta2:realValue_(src.trailer2)},
    alocacaoCompletaNaOrigem:isFleetAssigned_(normalized),
    monitoramentoEncontrado:!!original,
    monitoramentoReconheceAlocacao:original?isFleetAssigned_(original):false,
    requisitos:req,
    observacao:'Sem CPF, placas, ou nomes sensiveis; somente leitura.'};
  console.log(JSON.stringify(r,null,2));
  return r;
}

/** Somente leitura: mostra por que uma viagem futura sem motorista aparece ou some do Frotas. */
function diagnosticarViagensFrotasOcultas() {
  const source = getProgramTrips_();
  const monitor = getMonitorTrips_();
  const finalized = new Set(getFinalizedTrips_().map(t => t.protocol));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const result = source
    .filter(t => t.protocol && !realValue_(t.driver) && t.dataColetaDate && t.dataColetaDate.getTime() >= today.getTime())
    .map(t => {
      const current = monitor.find(m => m.protocol === t.protocol) || null;
      return {
        protocolo: t.protocol,
        coleta: t.dataColetaDisplay,
        rota: t.route,
        statusMonitoramento: current ? current.status : 'AUSENTE',
        constaFinalizadas: finalized.has(t.protocol),
        visivelNoFrotas: !!(current && isProgrammedStatus_(current.status))
      };
    });
  console.log(JSON.stringify(result, null, 2));
  return result;
}

function getFleetData(payload) {
  const began=Date.now();
  payload = payload || {};
  if (payload.forceSync === true) perfCacheDelete_('drivers','fleetOwners','bases');
  let sync = { ok:true, inserted:0 };
  try { sync = maybeSyncProgramacaoFrotas_(payload.forceSync === true); } catch (e) {
    if (!getProgramSourceId_(false)) throw new Error('A área Frotas ainda não foi configurada.');
    throw e;
  }

  const ss = getSpreadsheet_();
  const monitor = getMonitorTrips_();
  const source = getProgramTrips_();
  const byProtocol = {};
  source.forEach(t => { if (t.protocol) byProtocol[t.protocol] = t; });

  const today = new Date(); today.setHours(0,0,0,0);
  const allocations=fleetAllocationSourceIndex_();
  const future = monitor
    .filter(t => isProgrammedStatus_(t.status))
    .map(t => fleetTripWithCsvAssignment_(mergeProgramTrip_(t, byProtocol[t.protocol]), allocations))
    .filter(t => t.dataColetaDate && t.dataColetaDate.getTime() >= today.getTime());

  const serializeTrip = fleetPublicTrip_;

  const registered = new Set(typeof planLogs_ === 'function' && typeof planLog_ === 'function'
    ? planLogs_(planLog_(false)).filter(x=>['AGUARDANDO_CONFIRMACAO','CONFIRMADA'].includes(String(x.v[9]||''))).map(x=>String(x.v[1]||'')) : []);
  const pending = future.filter(t => !isFleetAssigned_(t)).sort((a,b)=>dateMs_(a.dataColetaDate)-dateMs_(b.dataColetaDate)).map(t=>({ ...serializeTrip(t), canUndoRegistration:registered.has(t.protocol) }));
  const assigned = future.filter(t => isFleetAssigned_(t)).sort((a,b)=>dateMs_(a.dataColetaDate)-dateMs_(b.dataColetaDate)).map(serializeTrip);
  const drivers = uniqueDriversByCpf_().sort((a,b)=>a.name.localeCompare(b.name,'pt-BR')).map(d=>({
    name:d.name, cpf:formatCpfInput_(d.cpf), profile:d.profile, cavalo:d.cavalo, carreta1:d.carreta1, carreta2:d.carreta2, frotista:d.frotista
  }));
  const fleetOwners = readFleetOwners_().map(f=>f.name).filter(Boolean).sort((a,b)=>a.localeCompare(b,'pt-BR'));

  return JSON.parse(JSON.stringify({
    ok:true, updatedAt:formatDateTime_(new Date(),ss), count:pending.length, pending, assigned, drivers, fleetOwners, synced:sync.inserted||0,timings:{totalMs:Date.now()-began}
  }));
}


function compactPostItDateTime_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, getSpreadsheet_().getSpreadsheetTimeZone(), 'dd/MM/yy HH:mm');
  }
  const s = String(value == null ? '' : value).trim();
  if (!s) return '';
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (m) return `${m[1].padStart(2,'0')}/${m[2].padStart(2,'0')}/${m[3].slice(-2)} ${m[4].padStart(2,'0')}:${m[5]}`;
  const m2 = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})\s+(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (m2) return `${m2[1].padStart(2,'0')}/${m2[2].padStart(2,'0')}/${m2[3]} ${m2[4].padStart(2,'0')}:${m2[5]}`;
  return s;
}

function postItDeadline_(value) {
  const raw = String(value == null ? '' : value).trim();
  const key = normalizeHeader_(raw);
  if (!raw || key.includes('CONFIRMAR HORARIO') || /^30\/12\/(?:99|2099)(?:\s|$)/i.test(raw)) return 'CONFIRMAR HORARIOS';
  return compactPostItDateTime_(raw);
}

function postItVehicle_(value) {
  const s = String(value || '').trim().toUpperCase();
  return realValue_(s) ? s : '-';
}

function buildFleetPostItText_(trip) {
  const destinations = (trip.destinations || []).filter(Boolean);
  const originMeta = trip.originMetadata || {};
  const originAddress = String(originMeta.endereco || trip.enderecoOrigem || '').trim() || 'ENDEREÇO NÃO CADASTRADO';
  const originLink = String(originMeta.link || '').trim() || 'LINK NÃO CADASTRADO';
  const routeName = String(trip.service || [trip.origin].concat(destinations).filter(Boolean).join(' - ')).trim();
  const sep = '🚛🚛🚛🚛';
  const lines = [
    `*PROTOCOLO:* ${trip.protocol || '-'}`,
    `*NOME DA ROTA* *-->* ${routeName || '-'}`,
    `*MOTORISTA 1 :* ${String(trip.driver || '-').trim() || '-'}`,
    `*CPF :* ${String(trip.cpf || '-').trim() || '-'}`,
    `*PLACA CAVALO:* ${postItVehicle_(trip.plate)}`,
    `*PLACA CARRETA:* ${postItVehicle_(trip.trailer1)}`,
    `*PLACA CARRETA 2:* ${postItVehicle_(trip.trailer2)}`,
    sep,
    '⏰ *CHEGAR NA ORIGEM PELO MENOS 1 HORA ANTES* ⏰',
    `⏳⏳⏳ *PRAZO DE COLETA* → *${postItDeadline_(trip.etaOrigemDisplay)}*`,
    sep,
    `🚩 *ENDEREÇO DE COLETA* → *${originAddress}*`,
    '📍 *LOCALIZAÇÃO* → COLETA',
    originLink,
    sep,
    `⏳⏳⏳ *PRAZO DE LIBERAÇÃO DE SAÍDA* → *${postItDeadline_(trip.cptDisplay)}*`
  ];

  destinations.forEach((base, idx) => {
    const n = idx + 1;
    const suffix = n === 1 ? '' : ` ${n}`;
    const meta = (trip.baseMetadata || [])[idx] || {};
    const address = String(meta.endereco || (trip.destinationAddresses || [])[idx] || '').trim() || 'ENDEREÇO NÃO CADASTRADO';
    const link = String(meta.link || '').trim() || 'LINK NÃO CADASTRADO';
    lines.push(
      `🏁🏁🏁 *ENDEREÇO DE ENTREGA${suffix}* → *${address}*`,
      `📍 *LOCALIZAÇÃO* → ENTREGA${suffix}`,
      link,
      `⏳⏳⏳ *PRAZO DE ENTREGA${suffix}* → *${postItDeadline_((trip.etaDisplays || [])[idx])}*`
    );
    if (idx < destinations.length - 1) lines.push(sep);
  });

  return lines.join('\n');
}

function getFleetPostIt(payload) {
  payload = typeof payload === 'string' ? { protocol: payload } : (payload || {});
  const protocol = String(payload.protocol || '').trim();
  if (!protocol) throw new Error('Viagem inválida.');

  const monitorTrip = findMonitorTripBasicByProtocol_(protocol);
  if (!monitorTrip) throw new Error('Viagem não encontrada.');
  if (!isProgrammedStatus_(monitorTrip.status)) {
    throw new Error('O POST-IT do Frotas fica disponível somente antes do início da operação.');
  }
  const sourceTrip = findProgramTripByProtocol_(protocol);
  let trip = fleetTripWithCsvAssignment_(mergeProgramTrip_(monitorTrip, sourceTrip),fleetAllocationSourceIndex_());
  if (!isFleetAssigned_(trip)) {
    throw new Error('A viagem ainda não possui motorista e veículo completamente alocados na CSV / FROTA_POR_VIAGEM.');
  }
  trip = applyBaseAddresses_(trip, getBasesIndex_());
  const text = buildFleetPostItText_(trip);
  return { ok: true, protocol, text };
}

function findMonitorRowRef_(protocol) {
  const sheet = getMonitorSheet_();
  const map = getHeaderMap_(sheet, PETLOVE_CFG.MONITOR_HEADER_ROW);
  const c = requiredSourceColumns_(map);
  const cacheKey = `monitorRow:${String(protocol || '').trim()}`;
  const cached = perfCacheGetJson_(cacheKey);
  if (cached && Number(cached.row) > PETLOVE_CFG.MONITOR_HEADER_ROW) {
    const row = Number(cached.row);
    const check = String(sheet.getRange(row, c.protocol + 1).getDisplayValue() || '').trim();
    if (check === protocol) return { sheet, map, c, row };
    perfCacheDelete_(cacheKey);
  }
  const lastRow = sheet.getLastRow();
  if (lastRow <= PETLOVE_CFG.MONITOR_HEADER_ROW) throw new Error('Viagem não encontrada.');
  const vals = sheet.getRange(PETLOVE_CFG.MONITOR_HEADER_ROW + 1, c.protocol + 1, lastRow - PETLOVE_CFG.MONITOR_HEADER_ROW, 1).getDisplayValues();
  const idx = vals.findIndex(r => String(r[0] || '').trim() === protocol);
  if (idx < 0) throw new Error('Viagem não encontrada.');
  const row = PETLOVE_CFG.MONITOR_HEADER_ROW + 1 + idx;
  perfCachePutJson_(cacheKey, {row}, 600);
  return { sheet, map, c, row };
}
function findMonitorTripBasicByProtocol_(protocol) {
  let ref;try{ref=findMonitorRowRef_(protocol);}catch(e){if(String(e.message||e)==='Viagem não encontrada.')return null;throw e;}
  const lastCol = ref.sheet.getLastColumn();
  const range = ref.sheet.getRange(ref.row, 1, 1, lastCol);
  const trip = tripFromRowData_(range.getValues()[0], range.getDisplayValues()[0], ref.c);
  if (!trip) return null;
  const enriched = applyBaseAddresses_(trip, getBasesIndex_());
  if(normalizeStatusKey_(enriched.status)==='POSTO FISCAL'){
    const fiscal=getEvents_(getSpreadsheet_()).filter(e=>e.protocol===protocol&&/^POSTO FISCAL D\d+$/.test(normalizeStatusKey_(e.newStatus))).sort((a,b)=>b.eventAtMs-a.eventAtMs)[0];
    if(fiscal)enriched.status=normalizeStatusDisplay_(fiscal.newStatus);
  }
  // As ações do painel (Saída origem, comentários e ocorrências) precisam
  // reconhecer a MESMA alocação exibida pela lista da Operação/Frotas.
  // O status permanece intocado e sempre vem do MONITORAMENTO.
  const effective=isProgrammedStatus_(enriched.status)&&getProgramSourceId_(false)?mergeProgramTrip_(enriched,findProgramTripByProtocol_(protocol)):enriched;
  return operationTripsWithFleetSource_([effective])[0];
}

// Recuperação conservadora: uma linha antiga pode ter sido criada antes de
// appendProtocolsToMonitor_ passar a inicializar K. Somente corrige K vazia
// DURANTE uma alocação ainda autorizada; nunca substitui um status operacional.
function ensureFleetProgrammedStatus_(protocol, status) {
  if (normalizeStatusKey_(status)) return false;
  writeSourceStatus_(protocol, PETLOVE_CFG.PROGRAMMED_STATUS, '');
  return true;
}

function allocateFleet(payload) {
  payload = payload || {};
  const protocol=String(payload.protocol||'').trim();
  const operator=sanitizeOperator_(payload.operator);
  if(!protocol) throw new Error('Selecione uma viagem.');
  const selectedKey=String(payload.driverKey||'').trim(),typedCpf=String(payload.cpf||'').trim();
  if(!selectedKey&&!typedCpf) throw new Error('Selecione um motorista ou informe o CPF.');
  const bySelect=selectedKey?findDriverByKey_(selectedKey):null;
  const byCpf=typedCpf?findDriverByCpf_(typedCpf):null;
  if(selectedKey&&!bySelect) throw new Error('Motorista selecionado não foi localizado no cadastro.');
  if(typedCpf&&!byCpf) throw new Error('CPF não cadastrado. Use "Cadastrar motorista" antes de realizar a alocação.');
  if(bySelect&&byCpf&&normalizeCpfDigits_(bySelect.cpf)!==normalizeCpfDigits_(byCpf.cpf))
    throw new Error('O motorista selecionado e o CPF informado são diferentes.');
  const driverRec=bySelect||byCpf, driver=String(driverRec.name||'').trim().toUpperCase();
  const cpf=formatCpfInput_(driverRec.cpf);
  const lock=LockService.getScriptLock();lock.waitLock(20000);
  try {
    const monitorTrip=findMonitorTripBasicByProtocol_(protocol);
    if(!monitorTrip) throw new Error('Viagem não encontrada.');
    assertTripRevision_(monitorTrip,payload);
    if(!isProgrammedStatus_(monitorTrip.status)) throw new Error('Esta viagem já entrou em operação e não pode ser alocada pelo Frotas.');
    if(isFleetAssigned_(fleetTripWithCsvAssignment_(monitorTrip,fleetAllocationSourceIndex_()))) throw new Error('Esta viagem já foi alocada na CSV. Atualize a tela.');
    const sourceTrip=findProgramTripByProtocol_(protocol),trip=mergeProgramTrip_(monitorTrip,sourceTrip);
    if(payload.profileConfirmed!==true)throw new Error('Confirme conscientemente o perfil da rota antes de alocar.');
    const originalTipologia=String(trip.tipologia||'').trim();
    if(normalizeHeader_(payload.originalTipologia)!==normalizeHeader_(originalTipologia))throw new Error('O perfil programado mudou desde que o Frotas foi aberto. Atualize a tela.');
    const effectiveTipologia=fleetAllocationProfile_(payload.tipologia);
    const profileChanged=normalizeHeader_(effectiveTipologia)!==normalizeHeader_(originalTipologia);
    if(Boolean(payload.profileChanged)!==profileChanged)throw new Error('A confirmação da alteração de perfil está inconsistente. Revise a escolha.');
    const allocationTrip={...trip,tipologia:effectiveTipologia};
    const req=fleetRequirements_(effectiveTipologia);
    const cavalo=assertPlateInput_(payload.cavalo||driverRec.cavalo,'Placa do cavalo');
    const carreta1=req.carreta1?assertPlateInput_(payload.carreta1||driverRec.carreta1,'Placa da carreta'):'';
    const carreta2=req.carreta2?assertPlateInput_(payload.carreta2||driverRec.carreta2,'Placa da carreta 2'):'';
    // Compatibilidade com protocolos antigos que foram criados sem Status.
    // Não altera a etapa se já houver qualquer status preenchido.
    ensureFleetProgrammedStatus_(protocol, monitorTrip.status);
    // A CSV procura o frotista pelo par CPF + placa. Se o motorista usou
    // outro cavalo antes, cadastra a nova combinação antes da alocação.
    let newPlateRecord=null,csvAction=null;
    try {
      newPlateRecord=ensureDriverPlateRecord_(driverRec,cavalo,carreta1,carreta2,effectiveTipologia);
      csvAction=writeCsvAllocation_(protocol,cpf,cavalo,carreta1,carreta2,operator,driverRec,effectiveTipologia);
      // Retorna sucesso somente se CPF/cavalo e TODAS as carretas obrigatórias
      // estão gravadas nas fontes originais, sem depender do IMPORTRANGE.
      const after=fleetTripWithCsvAssignment_(
        {...allocationTrip,protocol,driver,cpf,plate:cavalo},fleetAllocationSourceIndex_());
      if(!isFleetAssigned_(after)) throw new Error(
        'A alocacao nao ficou completa na CSV / FROTA_POR_VIAGEM. Verifique as placas obrigatorias.');
      const eventSheet=ensureEventsSheet_(getSpreadsheet_());
      eventSheet.appendRow([Utilities.getUuid(),new Date(),new Date(),operator,trip.protocol,trip.cargaDt,cavalo,driver,trip.service,
        'ALOCACAO_FROTA','',trip.origin||'',PETLOVE_CFG.PROGRAMMED_STATUS,PETLOVE_CFG.PROGRAMMED_STATUS,
        `Alocação (${effectiveTipologia}) · Perfil programado: ${originalTipologia||'não informado'}${profileChanged?' · Perfil autorizado na alocação: '+effectiveTipologia:''} · CPF ${cpf} · Frotista ${driverRec.frotista||'-'}.`,'DASHBOARD_FROTAS',driverRec.frotista||'',effectiveTipologia,
        'SIM','','','','','','','','','','']);
    } catch(err) {
      let failed='';
      if(csvAction) try{restoreCsvFleetSnapshot_(csvAction.snapshot);}catch(e){failed+=' ALERTA: não foi possível restaurar CSV: '+e.message;}
      if(newPlateRecord) try{rollbackDriverPlateRecord_(newPlateRecord);}catch(e){failed+=' ALERTA: não foi possível restaurar LEVANTAMENTO: '+e.message;}
      throw new Error(String(err.message||err)+failed);
    }
    const allocatedTrip=applyBaseAddresses_({...allocationTrip,driver,cpf,frotista:driverRec.frotista||'',plate:cavalo,trailer1:carreta1||'-',trailer2:carreta2||'-'},getBasesIndex_());
    return operationMutationResult_({ok:true,protocol,message:`${protocol}: motorista e veículo alocados como ${effectiveTipologia}.${profileChanged?' Perfil atualizado na programação.':''}${newPlateRecord?' Nova placa cadastrada no LEVANTAMENTO.':''}`,postItText:buildFleetPostItText_(allocatedTrip),
      assignedTrip:{protocol:allocatedTrip.protocol,cargaDt:allocatedTrip.cargaDt,service:allocatedTrip.service,origin:allocatedTrip.origin,
        destinations:(allocatedTrip.destinations||[]).filter(Boolean),tipologia:allocatedTrip.tipologia,coleta:allocatedTrip.dataColetaDisplay,
        etaOrigem:allocatedTrip.etaOrigemDisplay,etas:(allocatedTrip.etaDisplays||[]).slice(0,(allocatedTrip.destinations||[]).filter(Boolean).length),
        requirements:fleetRequirements_(allocatedTrip.tipologia),driver,cpf,plate:cavalo,trailer1:carreta1||'',trailer2:carreta2||'',frotista:driverRec.frotista||''}
    },allocatedTrip,true);
  } finally{lock.releaseLock();}
}

/** Somente leitura; nenhum dado de motorista ou CPF e exposto no log. */
function diagnosticarAlocacaoPetl148() {
  assertAdminContext_();
  const protocol='PETL148';
  const s=csvStructure_(),row=findRowByValue_(s.sheet,s.headerRow,s.c.protocol,protocol);
  if (row<0) return {ok:false,protocol,problema:'PROTOCOLO_NAO_ENCONTRADO_CSV'};
  const at=i=>i>=0?s.sheet.getRange(row,i+1):null;
  const cpf=at(s.c.cpf),plate=at(s.c.cavalo),driver=at(s.c.driver),tip=at(s.c.tipologia);
  const shownCpf=cpf?String(cpf.getDisplayValue()||''):'';
  const found=normalizeCpfDigits_(shownCpf).length===11?findDriverByCpf_(shownCpf):null;
  const result={ok:true,protocol,linhaCsv:row,tipologia:tip?String(tip.getDisplayValue()||''):'',
    cpfCsvPreenchido:!!shownCpf.trim(),placaCsvPreenchida:!!(plate&&plate.getDisplayValue()),
    formulaMotoristaExiste:!!(driver&&driver.getFormula()),
    motoristaCsvPreenchido:!!(driver&&realValue_(driver.getDisplayValue())),
    cpfConstaNoLevantamento:!!found,
    cpfComMesmoTipoDoCadastro:null,
    acaoSugerida:''};
  if(found){
    const original=fleetCpfSourceValue_(found);
    result.cpfComMesmoTipoDoCadastro=typeof cpf.getValue()===typeof original.value &&
      String(cpf.getValue())===String(original.value);
  }
  if(!result.cpfCsvPreenchido)result.acaoSugerida='REFAZER_ALOCACAO_APOS_INSTALAR_PATCH';
  else if(!result.cpfConstaNoLevantamento)result.acaoSugerida='CONFERIR_CPF_DO_CADASTRO';
  else if(!result.motoristaCsvPreenchido)result.acaoSugerida='CORRIGIR_TIPO_DO_CPF_E_FORMULA_NA_ALOCACAO';
  else result.acaoSugerida='CSV_COM_MOTORISTA_OK_VERIFICAR_PROPAGACAO';
  console.log(JSON.stringify(result,null,2));
  return result;
}

/**
 * Repara somente a conversao do CPF em PETL148 quando J e M ja existem.
 * Nao faz uma segunda alocacao e nao cria novo evento; nenhuma placa e alterada.
 */
function repararMotoristaPetl148() {
  assertAdminContext_();
  const ref=findCsvRowRef_('PETL148'), sh=ref.sheet, r=ref.row;
  const val=c=>String(sh.getRange(r,c).getDisplayValue()||'').trim();
  if (val(1)!=='PETL148' || val(4)!=='PetLog/MG' || val(5)!=='PetLog/PE' || val(6)!=='PetLog/PE' ||
      normalizeHeader_(val(12))!=='BITREM') {
    throw new Error('PETL148 nao tem a rota/tipologia esperada. Nenhum dado foi alterado.');
  }
  const rawDay=sh.getRange(r,16).getValue();
  const day=rawDay instanceof Date ? Utilities.formatDate(rawDay,'America/Recife','dd/MM/yyyy') : val(16).split(' ')[0];
  if (day!=='21/10/2026') throw new Error('PETL148 nao tem a data de coleta esperada. Nenhum dado foi alterado.');
  const cpfCell=sh.getRange(r,ref.c.cpf+1), plateCell=sh.getRange(r,ref.c.cavalo+1);
  const seenCpf=String(cpfCell.getDisplayValue()||'').trim(), plate=String(plateCell.getDisplayValue()||'').trim();
  if (!seenCpf || !plate) return {ok:false,protocol:'PETL148',message:'CSV sem CPF ou cavalo; repita a alocacao no dashboard apos instalar a correcao.'};
  const driverRec=findDriverByCpf_(seenCpf);
  if (!driverRec) throw new Error('CPF da PETL148 nao encontrado no LEVANTAMENTO. Nenhuma celula foi modificada.');
  const cpfSource=fleetCpfSourceValue_(driverRec);
  const oldCpf=cpfCell.getValue(),oldFmt=cpfCell.getNumberFormat();
  const driverCell=sh.getRange(r,ref.c.driver+1);
  const snapshot={driverFormulaTouched:false};
  const oldFormula=driverCell.getFormula(),oldDriverValue=driverCell.getValue();
  try {
    cpfCell.setNumberFormat(cpfSource.format);
    cpfCell.setValue(cpfSource.value);
    verifyCsvFleetAllocation_(ref,snapshot,cpfSource,driverRec,plate);
    return {ok:true,protocol:'PETL148',linhaCsv:r,motoristaVerificado:true,message:'CPF e formula do motorista conferidos na CSV. Nenhuma placa ou outra viagem foi alterada.'};
  } catch(err) {
    cpfCell.setNumberFormat(oldFmt);cpfCell.setValue(oldCpf);
    if(snapshot.driverFormulaTouched){if(oldFormula)driverCell.setFormula(oldFormula);else driverCell.setValue(oldDriverValue);}
    SpreadsheetApp.flush();
    throw err;
  }
}

function undoFleetAllocation(payload) {
  payload=payload||{};
  const protocol=String(payload.protocol||'').trim(),operator=sanitizeOperator_(payload.operator);
  if(!protocol) throw new Error('Viagem inválida.');
  const lock=LockService.getScriptLock();lock.waitLock(20000);
  try {
    const monitorTrip=findMonitorTripBasicByProtocol_(protocol);
    if(!monitorTrip) throw new Error('Viagem não encontrada.');
    const trip=fleetTripWithCsvAssignment_(monitorTrip,fleetAllocationSourceIndex_());
    assertTripRevision_(trip,payload);
    if(!isProgrammedStatus_(trip.status)) throw new Error('Esta viagem já entrou em operação. A alocação não pode mais ser desfeita pelo Frotas.');
    if(!isFleetAssigned_(trip)) throw new Error('Esta viagem já está sem alocação.');
    const old={driver:trip.driver,cpf:trip.cpf,plate:trip.plate,trailer1:trip.trailer1,trailer2:trip.trailer2,frotista:trip.frotista};
    ensureFleetProgrammedStatus_(protocol, trip.status);
    const csvAction=clearCsvAllocation_(protocol);
    try {
      ensureEventsSheet_(getSpreadsheet_()).appendRow([Utilities.getUuid(),new Date(),new Date(),operator,trip.protocol,trip.cargaDt,'',old.driver,trip.service,
        'DESFAZER_ALOCACAO_FROTA','',trip.origin||'',PETLOVE_CFG.PROGRAMMED_STATUS,PETLOVE_CFG.PROGRAMMED_STATUS,
        `Alocação removida. Motorista anterior: ${old.driver||'-'} · CPF ${old.cpf||'-'} · Cavalo ${old.plate||'-'}.`,'DASHBOARD_FROTAS',old.frotista||'',trip.tipologia,
        'SIM','','','','','','','','','','']);
    } catch(err) {
      let failed='';
      try{restoreCsvFleetSnapshot_(csvAction.snapshot);}catch(e){failed=' ALERTA: não foi possível restaurar CSV: '+e.message;}
      throw new Error(String(err.message||err)+failed);
    }
    return operationMutationResult_({ok:true,protocol,message:`${protocol}: alocação desfeita.`},{...trip,driver:'',cpf:'',plate:'',trailer1:'',trailer2:'',frotista:''},true);
  } finally{lock.releaseLock();}
}

function registerFleetDriver(payload) {
  payload=payload||{};
  const operator=sanitizeOperator_(payload.operator);
  const name=String(payload.name||'').trim().replace(/\s+/g,' ').toUpperCase();
  if(name.split(/\s+/).length<2) throw new Error('Informe o nome completo do motorista.');
  const cpf=formatCpfInput_(payload.cpf);
  const profile=String(payload.profile||'').trim().toUpperCase();
  if(!profile) throw new Error('Selecione o perfil do veículo.');
  const req=fleetRequirements_(profile);
  const cavalo=assertPlateInput_(payload.cavalo,'Placa do cavalo');
  const carreta1=req.carreta1?assertPlateInput_(payload.carreta1,'Placa da carreta'):'';
  const carreta2=req.carreta2?assertPlateInput_(payload.carreta2,'Placa da carreta 2'):'';
  const contato=String(payload.contato||'').replace(/\D/g,'');
  const fMode=String(payload.frotistaMode||'EXISTING').toUpperCase();
  let frotista=String(payload.frotista||'').trim().toUpperCase();
  let owner=null, newOwnerRow=-1;
  const lock=LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if(findDriverByCpf_(cpf)) throw new Error('Já existe motorista cadastrado com este CPF.');
    if(fMode==='NEW') {
      const data=formatFleetOwnerPayload_(payload.newFrotista||{});
      newOwnerRow=appendFleetOwner_(data); frotista=data.name; owner=data;
    } else if(normalizeNameKey_(frotista)==='AUTONOMO') {
      frotista='AUTONOMO';
      owner={banco:String(payload.banco||'').trim().toUpperCase(),agencia:String(payload.agencia||'').trim(),conta:String(payload.conta||'').trim(),
        titular:String(payload.titular||'').trim().toUpperCase(),pix:String(payload.pix||'').trim()};
      ['banco','agencia','conta','titular','pix'].forEach(k=>{if(!owner[k]) throw new Error(`Preencha os dados bancários do autônomo: ${k}.`);});
    } else {
      owner=findFleetOwnerByName_(frotista); if(!owner) throw new Error('Selecione um frotista cadastrado, AUTONOMO ou Novo frotista.');
    }
    try {
      appendDriverRecord_({name,cpf,profile,cavalo,carreta1,carreta2,anoCavalo:String(payload.anoCavalo||'').trim(),
        anoCarreta1:String(payload.anoCarreta1||'').trim(),anoCarreta2:String(payload.anoCarreta2||'').trim(),contato,
        frotista,intermediario:String(payload.intermediario||'').trim().toUpperCase(),tag:String(payload.tag||'').trim()},owner);
      perfCacheDelete_('drivers');
    } catch(err) {
      if(newOwnerRow>0) { try { fleetOwnerStructure_().sheet.deleteRow(newOwnerRow); } catch(_){} }
      throw err;
    }
    return {ok:true,message:`Motorista ${name} cadastrado.`,driver:{name,cpf,profile,cavalo,carreta1,carreta2,frotista},fleetOwner:fMode==='NEW'?frotista:''};
  } finally {lock.releaseLock();}
}

function doGet(e) {
  e = e || { parameter: {} };
  const p = e.parameter || {};

  if (p.api) {
    return handleApi_(p);
  }

  const access = runtimeAccess_(false);
  if (!access.dashboardKey || !safeEqual_(String(p.key || ''), access.dashboardKey)) {
    return HtmlService.createHtmlOutput(
      '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
      '<body style="margin:0;background:#0b0e14;color:#f4f7fb;font-family:Arial,sans-serif;display:grid;place-items:center;min-height:100vh">' +
      '<div style="max-width:520px;padding:32px;border:1px solid #273043;border-radius:18px;background:#121722">' +
      '<h2 style="margin-top:0">Acesso protegido</h2><p>Use o link do dashboard gerado pelo projeto.</p></div></body></html>'
    ).setTitle(PETLOVE_CFG.APP_TITLE);
  }

  const app = String(p.app || '').trim().toLowerCase();
  const templateName = app === 'meli' ? 'Meli' : 'Index';
  const title = app === 'meli' ? 'Mercado Livre | Cancelamentos' : PETLOVE_CFG.APP_TITLE;

  // URLs do Web App principal, não do iframe interno (googleusercontent).
  // Passamos os links ao template para navegação com target="_top".
  const serviceUrl = ScriptApp.getService().getUrl();
  const rootUrl = String(serviceUrl || '').split('?')[0];
  const queryKey = encodeURIComponent(String(p.key || ''));
  const petloveUrl = rootUrl + '?key=' + queryKey;
  const meliUrl = petloveUrl + '&app=meli';
  try {
    const template = HtmlService.createTemplateFromFile(templateName);
    template.petloveUrl = petloveUrl;
    template.meliUrl = meliUrl;
    return template.evaluate()
      .setTitle(title)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  } catch (err) {
    // Evita tela inteiramente branca se Meli.html não tiver sido criado.
    console.error('Falha ao carregar a página ' + templateName + ': ' + err);
    return HtmlService.createHtmlOutput(
      '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"></head>' +
      '<body style="background:#0b0e14;color:#edf1f8;font:16px Arial;padding:40px">' +
      '<h2>Não foi possível abrir este módulo</h2>' +
      '<p>Confira se os arquivos foram salvos e se a implantação recebeu uma nova versão.</p>' +
      '<p><a style="color:#b9a4ff" href="' + petloveUrl.replace(/&/g, '&amp;').replace(/"/g,'&quot;') + '" target="_top">Voltar para PetLove</a></p>' +
      '</body></html>'
    ).setTitle('Módulo indisponível');
  }
}


function getSpreadsheet_() {
  if (__memoSpreadsheet) return __memoSpreadsheet;
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('PETLOVE_SPREADSHEET_ID');
  if (id) { __memoSpreadsheet = SpreadsheetApp.openById(id); return __memoSpreadsheet; }

  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('Planilha operacional ainda não vinculada. Execute setupProjeto() uma vez pelo editor do Apps Script.');
  }

  props.setProperty('PETLOVE_SPREADSHEET_ID', active.getId());
  __memoSpreadsheet = active;
  return __memoSpreadsheet;
}

function setupProjeto() {
  assertAdminContext_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Abra este Apps Script a partir da sua planilha e execute setupProjeto novamente.');
  PropertiesService.getScriptProperties().setProperty('PETLOVE_SPREADSHEET_ID', ss.getId());

  [PETLOVE_CFG.FINALIZED_SOURCE_SHEET, PETLOVE_CFG.BASES_SOURCE_SHEET, PETLOVE_CFG.DRIVERS_SOURCE_SHEET].forEach(name => {
    if (!ss.getSheetByName(name)) throw new Error(`Aba "${name}" não encontrada. Confirme os IMPORTRANGE antes do setup.`);
  });

  // Confere se a planilha externa continua acessível e se os cabeçalhos essenciais existem.
  const monitor = getMonitorSheet_();
  const map = getHeaderMap_(monitor, PETLOVE_CFG.MONITOR_HEADER_ROW);
  requiredSourceColumns_(map);
  ensureEventsSheet_(ss);
  ensureProgramOpsSheet_(ss);
  ensureSmSheet_(ss);
  [PETLOVE_CFG.EVENTS_SHEET,PETLOVE_CFG.PROGRAM_OP_SHEET,PETLOVE_CFG.SM_SHEET].forEach(name=>{const sh=ss.getSheetByName(name);styleHeader_(sh,sh.getLastColumn());sh.setFrozenRows(1);});

  return {
    ok: true,
    sourceSpreadsheetId: PETLOVE_CFG.MONITOR_SOURCE_ID,
    sourceSheet: PETLOVE_CFG.MONITOR_SOURCE_SHEET,
    eventsSheet: PETLOVE_CFG.EVENTS_SHEET,
    message: 'Projeto preparado. O status oficial é lido e atualizado diretamente na aba MONITORAMENTO; horários e auditoria ficam na EVENTOS_OPERACAO.'
  };
}

function configurarUrlPublica() {
  assertAdminContext_();
  const ui = SpreadsheetApp.getUi();
  const resposta = ui.prompt(
    'Configurar URL pública do dashboard',
    'Cole a URL do Aplicativo da Web que termina em /exec. Use a URL exibida em Implantar > Gerenciar implantações > App da Web.',
    ui.ButtonSet.OK_CANCEL
  );

  if (resposta.getSelectedButton() !== ui.Button.OK) {
    return { ok: false, cancelled: true };
  }

  let url = String(resposta.getResponseText() || '').trim();
  url = url.split('?')[0].replace(/\/$/, '');

  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
    throw new Error('URL inválida. Cole a URL pública do App da Web terminada em /exec. Não use /dev.');
  }

  PropertiesService.getScriptProperties().setProperty('PETLOVE_PUBLIC_WEB_APP_URL', url);
  ui.alert('URL pública salva. Agora execute mostrarLinks() para obter o link correto do dashboard.');
  return { ok: true, publicUrl: url };
}

function getPublicWebAppUrl_() {
  const props = PropertiesService.getScriptProperties();
  const saved = String(props.getProperty('PETLOVE_PUBLIC_WEB_APP_URL') || '').trim();
  if (saved) return saved.replace(/\/$/, '');

  // Quando esta função é executada de dentro da implantação pública,
  // getUrl() pode devolver /exec. Quando executada pelo editor, normalmente
  // devolve /dev, que exige acesso ao projeto e NÃO deve ser compartilhado.
  const current = String(ScriptApp.getService().getUrl() || '').trim();
  if (/\/exec(?:\?.*)?$/.test(current)) return current.split('?')[0].replace(/\/$/, '');

  throw new Error(
    'A URL pública /exec ainda não foi cadastrada. Execute configurarUrlPublica() uma vez e cole a URL de Implantar > Gerenciar implantações > App da Web.'
  );
}

function mostrarLinks() {
  const access = runtimeAccess_(true);
  // Esta função é apenas de leitura e também precisa funcionar quando é
  // executada diretamente pelo editor, onde SpreadsheetApp.getUi() não existe.
  const serviceUrl = String(ScriptApp.getService().getUrl() || '').split('?')[0].replace(/\/$/, '');
  let publicUrl = '';
  try { publicUrl = getPublicWebAppUrl_(); } catch (_) {}
  const base = /\/dev$/.test(serviceUrl) ? serviceUrl : (publicUrl || serviceUrl);
  if (!base) throw new Error('O App da Web ainda não possui uma URL disponível.');
  const result = {
    dashboard: `${base}?key=${encodeURIComponent(access.dashboardKey)}`
  };
  if (publicUrl && publicUrl !== base) {
    result.dashboardPublico = `${publicUrl}?key=${encodeURIComponent(access.dashboardKey)}`;
  }
  console.log(JSON.stringify(result, null, 2));
  return result;
}

function migrarEtapa2() {
  assertAdminContext_();
  const ss = getSpreadsheet_();
  const sheet = ensureEventsSheet_(ss);
  return {
    ok: true,
    version: PETLOVE_CFG.STABILITY_VERSION,
    eventsSheet: sheet.getName(),
    columns: EVENT_HEADERS.length,
    evidence: evidenceCapabilities_(),
    message: 'Estrutura operacional preservada.'
  };
}

function migrarEtapa3() {
  assertAdminContext_();
  const ss = getSpreadsheet_();
  const sheet = ensureEventsSheet_(ss);
  return {
    ok: true,
    version: PETLOVE_CFG.STABILITY_VERSION,
    eventsSheet: sheet.getName(),
    columns: EVENT_HEADERS.length,
    evidence: evidenceCapabilities_(),
    message: 'Estrutura de evidências preparada.'
  };
}

function setupEtapa3() {
  assertAdminContext_();
  const ss = getSpreadsheet_();
  ensureEventsSheet_(ss);
  const test = validarR2();
  const trigger = instalarGatilhoEvidencias();
  return {
    ok: true,
    version: PETLOVE_CFG.STABILITY_VERSION,
    r2: test,
    trigger,
    evidence: evidenceCapabilities_(getEvents_(ss)),
    message: 'Serviço de evidências ativado e manutenção automática instalada.'
  };
}

function sincronizarProgramacao() {
  return sincronizarProgramacaoFrotas();
}

/**
 * Operação v1.9.10i: mantém STATUS, datas e etapas do MONITORAMENTO,
 * mas utiliza a MESMA fonte de alocação validada na aba Frotas:
 * CSV (motorista/CPF/cavalo) + FROTA_POR_VIAGEM (carretas).
 * Assim o atraso ou #NAME? no IMPORTRANGE/PROCX não esconde uma
 * viagem que já foi corretamente alocada na origem.
 */
function operationTripsWithFleetSource_(trips) {
  if (!getProgramSourceId_(false)) return trips;
  const assignments = fleetAllocationSourceIndex_();
  return trips.map(trip => {
    if (!trip || (!isProgrammedStatus_(trip.status) && !isActiveStatus_(trip.status))) return trip;
    return fleetTripWithCsvAssignment_(trip, assignments);
  });
}

function getEffectiveMonitorTrips_() {
  return memoDomain_('effectiveTrips',function(){
    const monitor=getMonitorTrips_();
    if(!getProgramSourceId_(false))return monitor;
    const source=getProgramTrips_(),byProtocol=new Map(source.map(t=>[t.protocol,t]));
    const all=monitor.map(t=>isProgrammedStatus_(t.status)?mergeProgramTrip_(t,byProtocol.get(t.protocol)):t);
    const found=new Set(all.map(t=>t.protocol));
    for(const t of source)if(!found.has(t.protocol))all.push(applyBaseAddresses_({...t,status:t.status||PETLOVE_CFG.PROGRAMMED_STATUS},getBasesIndex_()));
    return operationTripsWithFleetSource_(all);
  });
}
function operationProgrammedTrip_(t,commentsMap) {
  const all=(commentsMap||getProgramCommentsMap_(getSpreadsheet_()))[t.protocol]||[];
  const comments=all.slice(-8).map(x=>({id:x.id,text:x.text,at:x.at,operator:x.operator}));
  return {protocol:t.protocol,revision:tripRevision_(t),driver:t.driver,plate:t.plate,
    trailers:[t.trailer1,t.trailer2].filter(realValue_),service:t.service,origin:t.origin,
    routeBases:[{name:t.origin||'',address:(t.originMetadata&&t.originMetadata.endereco)||t.enderecoOrigem||''}]
      .concat((t.destinations||[]).filter(Boolean).map((name,i)=>({name,address:(t.baseMetadata&&t.baseMetadata[i]&&t.baseMetadata[i].endereco)||(t.destinationAddresses||[])[i]||''}))),
    coleta:t.dataColetaDisplay,etaOrigem:t.etaOrigemDisplay,tipologia:t.tipologia,
    destinations:(t.destinations||[]).filter(Boolean),destinationsCount:(t.destinations||[]).filter(Boolean).length,
    comments,commentCount:all.length,latestComment:comments.length?comments[comments.length-1]:null};
}
function fleetPublicTrip_(t) {
  return {protocol:t.protocol,revision:tripRevision_(t),cargaDt:t.cargaDt,service:t.service,origin:t.origin,
    destinations:(t.destinations||[]).filter(Boolean),tipologia:t.tipologia,coleta:t.dataColetaDisplay,
    etaOrigem:t.etaOrigemDisplay,etas:(t.etaDisplays||[]).slice(0,(t.destinations||[]).filter(Boolean).length),
    requirements:fleetRequirements_(t.tipologia),driver:t.driver||'',cpf:t.cpf||'',plate:t.plate||'',
    trailer1:t.trailer1||'',trailer2:t.trailer2||'',frotista:t.frotista||''};
}
function getOperationTripDelta_(protocol,knownTrip) {
  const ss=getSpreadsheet_();let t=knownTrip||findMonitorTripBasicByProtocol_(protocol);
  if(t&&isProgrammedStatus_(t.status)&&getProgramSourceId_(false))t=mergeProgramTrip_(t,findProgramTripByProtocol_(protocol));
  const delta={protocol,trip:null,programmedTrip:null,revision:t?tripRevision_(t):'',updatedAt:formatDateTime_(new Date(),ss)};
  if(t&&isActiveStatus_(t.status))delta.trip={...enrichTrip_(t,getEvents_(ss).filter(e=>e.protocol===protocol).sort((a,b)=>a.eventAtMs-b.eventAtMs)),revision:delta.revision,sm:getLatestSmMap_(ss)[protocol]||null,transfer:getOpenTransfers_(ss)[protocol]||null};
  else if(t&&isProgrammedStatus_(t.status)&&isFleetAssigned_(t))delta.programmedTrip=operationProgrammedTrip_(t);
  return JSON.parse(JSON.stringify(delta));
}
function operationMutationResult_(result,knownTrip,includeFleet) {
  const protocol=result.protocol||(knownTrip&&knownTrip.protocol);if(!protocol)return result;
  try {
    touchTripRevision_(protocol);
    result.operationDelta=getOperationTripDelta_(protocol,knownTrip);
    result.revision=result.operationDelta.revision;
    if(includeFleet){const t=knownTrip||findMonitorTripBasicByProtocol_(protocol),pub=t?fleetPublicTrip_(t):null;
      result.fleetDelta={protocol,revision:result.revision,updatedAt:result.operationDelta.updatedAt,
        pendingTrip:pub&&!isFleetAssigned_(t)?pub:null,assignedTrip:pub&&isFleetAssigned_(t)?pub:null};}
  }catch(e){console.error('DELTA_AFTER_COMMIT',protocol,String(e&&e.message||e));result.refreshRequired=true;}
  return result;
}

/** Diagnóstico somente de consulta para PETL148, sem CPF/nome/placas no log. */
function diagnosticarOperacaoPetl148() {
  assertAdminContext_();
  const protocol='PETL148';
  const monitor=getMonitorTrips_().find(t => t.protocol === protocol) || null;
  const source=fleetAllocationSourceIndex_();
  const sourceTrip=monitor ? fleetTripWithCsvAssignment_(monitor,source) : null;
  const result={
    ok:true,protocolo:protocol,
    encontradoNoMonitoramento:!!monitor,
    statusMonitoramento:monitor ? String(monitor.status||'') : '',
    alocacaoReconhecidaPeloMonitoramento:monitor ? isFleetAssigned_(monitor) : false,
    alocacaoReconhecidaPelaCsv:sourceTrip ? isFleetAssigned_(sourceTrip) : false,
    visivelEmViagensProgramadas:!!sourceTrip && isProgrammedStatus_(monitor.status) && isFleetAssigned_(sourceTrip),
    origemCarretas:source[protocol] ? {
      carreta1:realValue_(source[protocol].trailer1),
      carreta2:realValue_(source[protocol].trailer2)
    } : null,
    aviso:'A função não imprime dados pessoais e não altera planilhas.'
  };
  console.log(JSON.stringify(result,null,2));
  return result;
}

function getOperationData() {
  const began=Date.now();
  const ss = getSpreadsheet_();
  let trips = getMonitorTrips_();
  if (getProgramSourceId_(false)) {
    // Erros ao carregar o ACOMPANHAMENTO não devem impedir a leitura da CSV.
    try {
      const sourceMap = {};
      getProgramTrips_().forEach(t => { if (t.protocol) sourceMap[t.protocol] = t; });
      trips = trips.map(t => isProgrammedStatus_(t.status) ? mergeProgramTrip_(t, sourceMap[t.protocol]) : t);
    } catch (e) {
      console.warn('Operação: ACOMPANHAMENTO indisponível; continuando com as rotas do MONITORAMENTO: ' + (e && e.message || e));
    }
    // Em caso de falha da CSV, não apresentar falsamente '0 viagens programadas'.
    trips = operationTripsWithFleetSource_(trips);
  }
  const events = getEvents_(ss);
  const byProtocol = groupEventsByProtocol_(events);
  const smMap = getLatestSmMap_(ss);
  const programCommentsMap = getProgramCommentsMap_(ss);
  const transfers = getOpenTransfers_(ss);

  const active = trips
    .filter(t => isActiveStatus_(t.status))
    .map(t => Object.assign(enrichTrip_(t, byProtocol[t.protocol] || []), {
      revision:tripRevision_(t),
      sm: smMap[t.protocol] || null,
      transfer: transfers[t.protocol] || null
    }));

  const programmed = trips
    .filter(t => isProgrammedStatus_(t.status) && isFleetAssigned_(t))
    .sort((a, b) => dateMs_(a.dataColetaDate) - dateMs_(b.dataColetaDate))
    .map(t => operationProgrammedTrip_(t,programCommentsMap));

  const payload = {
    ok: true,
    schemaVersion:PETLOVE_SCHEMA_VERSION_,
    updatedAt: formatDateTime_(new Date(), ss),
    counts: {
      active: active.length,
      moving: active.filter(t => /^EM ANDAMENTO/i.test(t.status)).length,
      atDestination: active.filter(t => /^NO DESTINO/i.test(t.status)).length,
      fiscal: active.filter(t => /^POSTO FISCAL/i.test(t.status)).length,
      other: active.filter(t =>
        !/^EM ANDAMENTO/i.test(t.status) &&
        !/^NO DESTINO/i.test(t.status) &&
        !/^POSTO FISCAL/i.test(t.status)
      ).length,
      programmed: programmed.length
    },
    active,
    programmed,
    evidence: evidenceCapabilities_(events),
    manualReports: getManualReportStatuses().requests,
    manualReportWindow: manualReportInWindow_(new Date())
  };

  // google.script.run só deve receber dados serializáveis. Esta barreira impede
  // que um Date ou outro objeto interno adicionado futuramente derrube a tela.
  performanceMark_('operation.load',began,{active:active.length,programmed:programmed.length});
  return JSON.parse(JSON.stringify(payload));
}

function recordEvent(payload) {
  payload = payload || {};
  if (!String(payload.eventAt || '').trim()) throw new Error('Informe a data e hora real da ocorrência.');
  const began=Date.now(),operator=sanitizeOperator_(payload.operator),eventAt=parseClientDateTime_(payload.eventAt),eventId=Utilities.getUuid();
  const prepared=prepareTripEvidence_(payload,String(payload.eventType||'').trim().toUpperCase(),eventAt,operator,eventId);
  const lock=LockService.getScriptLock();let storedEvidences=prepared.stored,committed=false;
  try {
    const waiting=Date.now();lock.waitLock(20000);performanceMark_('operation.lock',waiting);invalidateOperationMemo_();__tripVersionMemo=null;
    const ss = getSpreadsheet_();
    const trip = findMonitorTripBasicByProtocol_(String(payload.protocol || '').trim());
    if (!trip) throw new Error('Protocolo não encontrado na programação importada.');
    const approvalId = String(payload.approvalId || '');
    if (approvalId) {
      const approvedType = String(payload.eventType || '').toUpperCase();
      if (!/^[a-f0-9]{64}$/.test(approvalId) || !['CHEGADA_DESTINO','SAIDA_DESTINO'].includes(approvedType)) throw new Error('Aprovação humana inválida.');
      const prior = getEvents_(ss).find(e => e.source === 'APROVACAO_HUMANA:' + approvalId);
      if (prior) return {ok:true,alreadyApplied:true,eventId:prior.id,protocol:prior.protocol,newStatus:prior.newStatus,
        message:approvedType === 'SAIDA_DESTINO' ? 'Esta saída já foi registrada anteriormente.' : 'Esta chegada já foi registrada anteriormente.'};
      if (!payload.expectedRevision || !payload.expectedPlate || !payload.expectedStatus || !payload.expectedBase) throw new Error('Prévia da aprovação incompleta. Atualize a tela.');
      if (normalizePlateInput_(trip.plate) !== normalizePlateInput_(payload.expectedPlate) ||
          normalizeStatusKey_(trip.status) !== normalizeStatusKey_(payload.expectedStatus) ||
          String(trip.destinations[Number(payload.stage)-1] || '').trim() !== String(payload.expectedBase).trim()) {
        throw new Error('Viagem, placa, etapa ou base mudou desde a conferência. Atualize a prévia.');
      }
    }
    assertTripRevision_(trip,{expectedRevision:prepared.revision});

    const eventType = String(payload.eventType || '').trim().toUpperCase();
    const transferOpen = getOpenTransfer_(ss, trip.protocol);
    if (transferOpen && eventType !== 'CANCELAR') throw new Error('Há um transbordo aberto nesta rota. Conclua o transbordo antes de registrar novas mudanças de status.');
    let currentStatus = normalizeStatusDisplay_(trip.status);
    const destinationCount = trip.destinations.filter(Boolean).length;
    const stage = Number(payload.stage || inferStageFromStatus_(currentStatus) || 0);
    if (approvalId && eventType === 'SAIDA_DESTINO' && stage >= destinationCount) {
      throw new Error('A saída da última base não pode ser aprovada por este fluxo. Confira a descarga e finalize a viagem.');
    }
    // MONITORAMENTO armazena apenas "Posto Fiscal". Para liberar o veículo,
    // recuperamos a etapa enviada pela própria ação exibida no dashboard.
    if (
      eventType === 'LIBERADO_POSTO_FISCAL' &&
      normalizeStatusKey_(currentStatus) === 'POSTO FISCAL' &&
      stage > 0
    ) {
      currentStatus = `POSTO FISCAL D${stage}`;
    }
    const notes = String(payload.notes || '').trim();

    validateEvent_(eventType, currentStatus, stage, destinationCount, notes);
    const retomandoPausa = eventType === 'RETOMAR_PERNOITE' || eventType === 'RETOMAR_PARADO';
    const retorno = retomandoPausa
      ? retornoPausa_(currentStatus, getEvents_(ss).filter(e => e.protocol === trip.protocol), destinationCount)
      : null;
    if (retomandoPausa &&
        ((!retorno || Number(stage) !== retorno.stage) ||
         (eventType === 'RETOMAR_PERNOITE' && normalizeStatusKey_(currentStatus) !== 'PERNOITE') ||
         (eventType === 'RETOMAR_PARADO' && normalizeStatusKey_(currentStatus) !== 'PARADO'))) {
      throw new Error('Não foi possível confirmar a etapa anterior à pausa. Atualize a tela e confira o histórico.');
    }
    const newStatus = retorno ? retorno.status : statusAfterEvent_(eventType, stage, destinationCount);
    const base = baseForEvent_(trip, eventType, stage);

    const storedEvidence = storedEvidences[0] || null;
    const ev = evidenceRowValues_(storedEvidence);
    const eventRow = [
      eventId,
      eventAt,
      new Date(),
      operator,
      trip.protocol,
      trip.cargaDt,
      trip.plate,
      trip.driver,
      trip.service,
      eventType,
      stage || '',
      base,
      currentStatus,
      newStatus,
      notes,
      approvalId ? 'APROVACAO_HUMANA:' + approvalId : 'DASHBOARD',
      trip.frotista,
      trip.tipologia,
      'SIM',
      '',
      '',
      ...ev,
      storedEvidenceListToJson_(storedEvidences), ''
    ];

    let eventPersisted = false;
    try {
      persistEventAndStatus_(ss, trip, currentStatus, newStatus, eventRow);
      eventPersisted = true;
      if (transferOpen && eventType === 'CANCELAR') {
        ensureTransferSheet_(ss).getRange(transferOpen.sheetRow,14,1,4).setValues([[new Date(),operator,eventId,'CANCELADO']]);
      }
    } catch (err) {
      let rollbackError = '';
      if (eventPersisted) {
        try { writeSourceStatus_(trip.protocol, currentStatus, newStatus); }
        catch (e) { rollbackError += ' status: ' + e.message; }
        try {
          const log = ensureEventsSheet_(ss), rowNum=log.getLastRow();
          if (rowNum >= 2 && String(log.getRange(rowNum,1).getValue()) === eventId) log.deleteRow(rowNum);
        } catch (e) { rollbackError += ' histórico: ' + e.message; }
      }
      throw new Error(String(err.message||err) + (rollbackError ? ' ALERTA: rollback incompleto: ' + rollbackError : ''));
    }

    committed=true;finishEvidenceReservation_(storedEvidences,true);
    return operationMutationResult_({
      ok: true,
      eventId,
      protocol: trip.protocol,
      previousStatus: currentStatus,
      newStatus,
      eventAt: formatDateTime_(eventAt, ss),
      evidence: storedEvidences.length ? publicEvidenceSummary_(storedEvidences) : null,
      message: `${trip.protocol}: ${newStatus}${storedEvidences.length ? ` · ${storedEvidences.length} evidência${storedEvidences.length > 1 ? 's' : ''} anexada${storedEvidences.length > 1 ? 's' : ''}` : ''}`
    },{...trip,status:newStatus});
  } finally {
    lock.releaseLock();if(!committed)safeDeleteStoredEvidenceList_(storedEvidences,'rollback de evento');performanceMark_('operation.event',began);
  }
}

function updateStatusManual(payload) {
  payload = payload || {};
  if (!String(payload.eventAt || '').trim()) throw new Error('Informe a data e hora da alteração.');
  const protocol = String(payload.protocol || '').trim();
  const newStatus = normalizeStatusDisplay_(payload.newStatus);
  const reason = String(payload.reason || '').trim();
  const operator = sanitizeOperator_(payload.operator);
  const eventAt = parseClientDateTime_(payload.eventAt);
  if (!reason) throw new Error('Informe o motivo da alteração manual.');
  const isPernoite = normalizeStatusKey_(newStatus) === 'PERNOITE';
  const restartAt = isPernoite ? parseRequiredRestartAt_(payload.restartAt, eventAt) : null;

  const began=Date.now(),eventId=Utilities.getUuid(),prepared=prepareTripEvidence_(payload,'ALTERACAO_STATUS',eventAt,operator,eventId);
  const lock=LockService.getScriptLock();let storedEvidences=prepared.stored,committed=false;
  try {
    const waiting=Date.now();lock.waitLock(20000);performanceMark_('operation.lock',waiting);invalidateOperationMemo_();__tripVersionMemo=null;
    const ss = getSpreadsheet_();
    const trip = findMonitorTripBasicByProtocol_(protocol);
    if (!trip) throw new Error('Protocolo não encontrado no MONITORAMENTO.');
    assertTripRevision_(trip,{expectedRevision:prepared.revision});
    const currentStatus = normalizeStatusDisplay_(trip.status);
    if (getOpenTransfer_(ss, protocol)) throw new Error('Transbordo em andamento. Conclua o transbordo antes de alterar o status.');
    const allowed = allowedStatusesForTrip_(trip);
    if (!allowed.some(x => normalizeStatusKey_(x) === normalizeStatusKey_(newStatus))) {
      throw new Error('Status inválido para a quantidade de destinos desta rota.');
    }
    if (normalizeStatusKey_(newStatus) === normalizeStatusKey_(currentStatus) && !isPernoite) {
      throw new Error('O status selecionado já é o status atual.');
    }

    const alert = alertaRetrocessoStatus_(newStatus, currentStatus,
      getEvents_(ss).filter(e => e.protocol === protocol), trip.destinations.filter(Boolean).length);
    if (alert && payload.confirmarRetrocesso !== true) throw new Error(alert);

    const stage = inferStageFromStatus_(newStatus) || inferStageFromStatus_(currentStatus) || '';
    const storedEvidence = storedEvidences[0] || null;
    const ev = evidenceRowValues_(storedEvidence);
    const eventRow = [
      eventId, eventAt, new Date(), operator,
      trip.protocol, trip.cargaDt, trip.plate, trip.driver, trip.service,
      'ALTERACAO_STATUS', stage, stage ? (trip.destinations[Number(stage)-1] || '') : '',
      currentStatus, newStatus, reason, 'DASHBOARD_MANUAL', trip.frotista, trip.tipologia,
      'SIM', '', '',
      ...ev,
      storedEvidenceListToJson_(storedEvidences), restartAt || ''
    ];
    try {
      persistEventAndStatus_(ss, trip, currentStatus, newStatus, eventRow);
    } catch (err) {
      throw err;
    }
    committed=true;finishEvidenceReservation_(storedEvidences,true);
    return operationMutationResult_({
      ok:true,
      eventId,
      protocol,
      previousStatus:currentStatus,
      newStatus,
      eventAt:formatDateTime_(eventAt, ss),
      evidence: storedEvidences.length ? publicEvidenceSummary_(storedEvidences) : null,
      message:`${protocol}: ${isPernoite && normalizeStatusKey_(currentStatus) === 'PERNOITE' ? 'previsão de reinício atualizada' : `status alterado para ${newStatus}`}${restartAt ? ` · reinício previsto ${formatDateTime_(restartAt, ss)}` : ''}${storedEvidences.length ? ` · ${storedEvidences.length} evidência${storedEvidences.length > 1 ? 's' : ''} anexada${storedEvidences.length > 1 ? 's' : ''}` : ''}.`
    },{...trip,status:newStatus});
  } finally {
    lock.releaseLock();if(!committed)safeDeleteStoredEvidenceList_(storedEvidences,'rollback de alteração');performanceMark_('operation.manualStatus',began);
  }
}

function undoLastEvent(payload) {
  payload=typeof payload==='string'?{protocol:payload}:(payload||{});
  const protocol=String(payload.protocol||'').trim(),operator=sanitizeOperator_(payload.operator);
  const began=Date.now(),lock=LockService.getScriptLock();lock.waitLock(20000);
  try{
    invalidateOperationMemo_();__tripVersionMemo=null;
    const ss=getSpreadsheet_(),trip=findMonitorTripBasicByProtocol_(protocol);
    if(!trip)throw Error('Protocolo não encontrado.');assertTripRevision_(trip,payload);
    const sheet=ensureEventsSheet_(ss),values=getEventRows_(ss),idx=eventIndex_();let target=null,previousValid=null;
    for(let i=values.length-1;i>=0;i--){const row=values[i];if(String(row[idx.protocol]||'').trim()!==protocol||!isEventValidValue_(row[idx.valid]))continue;if(!target)target={row,sheetRow:i+2};else{previousValid=row;break;}}
    if(!target)throw Error('Não há evento válido para desfazer neste protocolo.');
    if(getOpenTransfer_(ss,protocol)||/^TRANSBORDO_/.test(String(target.row[idx.eventType]||'')))throw Error('Um transbordo não pode ser desfeito pelo atalho de status. Utilize a conclusão ou a correção administrativa específica.');
    const retro=String(target.row[idx.source]||'')==='DASHBOARD_RETROATIVO';
    const restored=retro?trip.status:(previousValid?String(previousValid[idx.newStatus]||'').trim():String(target.row[idx.previousStatus]||'').trim()||PETLOVE_CFG.PROGRAMMED_STATUS);
    const validity=sheet.getRange(target.sheetRow,idx.valid+1,1,3),saved=target.row.slice(idx.valid,idx.valid+3);
    let changed=false;
    try{
      validity.setValues([['NÃO',new Date(),operator]]);
      if(!retro){writeSourceStatus_(protocol,restored,trip.status);changed=true;}
      SpreadsheetApp.flush();
    }catch(err){let failures='';try{validity.setValues([saved]);}catch(e){failures+=' histórico: '+e.message;}
      if(changed)try{writeSourceStatus_(protocol,trip.status,restored);}catch(e){failures+=' status: '+e.message;}
      invalidateOperationMemo_();throw Error(String(err.message||err)+(failures?' ALERTA: reversão incompleta:'+failures:''));
    }
    return operationMutationResult_({ok:true,protocol,restoredStatus:restored,message:retro?'Registro retroativo anulado sem modificar o status atual.':`Último registro de ${protocol} foi anulado. Status restaurado para ${restored}.`},{...trip,status:restored});
  }finally{lock.releaseLock();performanceMark_('operation.undo',began);}
}

function managerTripEligible_(trip) {
  // O Gerencial só deve considerar viagens que já passaram pela alocação do Frotas.
  // Reutilizamos exatamente a mesma regra de composição completa usada pelo módulo Frotas:
  // motorista + CPF + cavalo e, quando a tipologia exigir, carreta(s).
  return isFleetAssigned_(trip);
}

function managerPunctualityBucket_(deltaMinutes, hasArrival, hasEta) {
  if (!hasEta || !hasArrival || deltaMinutes == null || !isFinite(deltaMinutes)) return 'Sem registro';
  if (deltaMinutes <= 0) return 'No prazo';
  if (deltaMinutes <= 30) return 'Até 30 min';
  if (deltaMinutes <= 60) return '31–60 min';
  return 'Mais de 60 min';
}

function managerPunctualityLabel_(deltaMinutes, hasArrival, hasEta) {
  const bucket = managerPunctualityBucket_(deltaMinutes, hasArrival, hasEta);
  if (bucket === 'Sem registro') return bucket;
  if (deltaMinutes <= 0) {
    const early = Math.abs(Math.round(deltaMinutes));
    return early ? `${early} min adiantado` : 'No horário';
  }
  return `${Math.round(deltaMinutes)} min atrasado`;
}

function managerEventEvidenceCount_(event) {
  return (event && event.evidences || []).filter(ev => normalizeStatusKey_(ev.status) === 'ATIVA').length;
}

function managerEventSummary_(e, ss) {
  return {
    id: e.id || '',
    protocol: e.protocol || '',
    eventType: e.eventType || '',
    stage: Number(e.stage || 0),
    base: e.base || '',
    eventAt: e.eventAt instanceof Date ? formatDateTime_(e.eventAt, ss) : '',
    operator: e.operator || '',
    previousStatus: e.previousStatus || '',
    newStatus: e.newStatus || '',
    notes: e.notes || '',
    evidenceCount: managerEventEvidenceCount_(e)
  };
}

function managerRouteSummary_(trip, evs, sm, ss) {
  evs = (evs || []).slice().sort((a, b) => a.eventAtMs - b.eventAtMs);
  const destCount = (trip.destinations || []).filter(Boolean).length;
  const originArrival = firstEvent_(evs, 'CHEGADA_ORIGEM', 0);
  const startEv = firstEvent_(evs, 'INICIO_ROTA', 1);
  const finalEv = [...evs].reverse().find(e => e.eventType === 'FINALIZAR') || null;
  const cancelEv = [...evs].reverse().find(e => e.eventType === 'CANCELAR') || null;
  const stops = [];
  let onTime = 0;
  let arrivalsWithEta = 0;
  let maxDelay = null;

  for (let stage = 1; stage <= destCount; stage++) {
    const arrival = firstEvent_(evs, 'CHEGADA_DESTINO', stage);
    let departure = firstEventAfter_(evs, 'SAIDA_DESTINO', stage, arrival ? arrival.eventAtMs : 0);
    if (!departure && stage === destCount) {
      departure = firstEventAfter_(evs, 'FINALIZAR', stage, arrival ? arrival.eventAtMs : 0);
    }
    const eta = trip.etaDates[stage - 1];
    const hasEta = isValidDate_(eta);
    const hasArrival = !!arrival;
    const delta = hasEta && hasArrival ? (arrival.eventAtMs - eta.getTime()) / 60000 : null;
    if (hasEta && hasArrival) {
      arrivalsWithEta += 1;
      if (delta <= 0) onTime += 1;
      maxDelay = maxDelay == null ? delta : Math.max(maxDelay, delta);
    }
    const dwell = arrival && departure && departure.eventAtMs >= arrival.eventAtMs
      ? (departure.eventAtMs - arrival.eventAtMs) / 60000
      : null;
    stops.push({
      stage,
      base: trip.destinations[stage - 1] || `Destino ${stage}`,
      eta: trip.etaDisplays[stage - 1] || '',
      arrival: arrival ? formatDateTime_(arrival.eventAt, ss) : '',
      departure: departure ? formatDateTime_(departure.eventAt, ss) : '',
      delayMinutes: delta == null ? null : round1_(delta),
      punctuality: managerPunctualityLabel_(delta, hasArrival, hasEta),
      punctualityBucket: managerPunctualityBucket_(delta, hasArrival, hasEta),
      dwellMinutes: dwell == null ? null : round1_(dwell)
    });
  }

  const routeDuration = startEv && finalEv && finalEv.eventAtMs >= startEv.eventAtMs
    ? (finalEv.eventAtMs - startEv.eventAtMs) / 60000
    : null;
  const evidenceCount = evs.reduce((sum, e) => sum + managerEventEvidenceCount_(e), 0);
  const lastEvent = evs.length ? evs[evs.length - 1] : null;
  const lastStop = stops.length ? stops[stops.length - 1] : null;
  const wk = isValidDate_(trip.dataColetaDate) ? mondayOfWeek_(trip.dataColetaDate) : null;

  return {
    protocol: trip.protocol,
    cargaDt: trip.cargaDt || '',
    service: trip.service || '',
    origin: trip.origin || '',
    driver: trip.driver || '',
    cpf: trip.cpf || '',
    frotista: trip.frotista || '',
    tipologia: trip.tipologia || '',
    plate: trip.plate || '',
    trailers: [trip.trailer1, trip.trailer2].filter(x => x && x !== '-'),
    status: normalizeStatusDisplay_(trip.status || ''),
    statusBucket: statusBucket_(trip.status),
    dataColeta: trip.dataColetaDisplay || '',
    dateKey: isValidDate_(trip.dataColetaDate) ? formatDateInput_(trip.dataColetaDate, ss) : '',
    weekKey: wk ? Utilities.formatDate(wk, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd') : '',
    etaOrigem: trip.etaOrigemDisplay || '',
    cpt: trip.cptDisplay || '',
    originArrival: originArrival ? formatDateTime_(originArrival.eventAt, ss) : '',
    startTime: startEv ? formatDateTime_(startEv.eventAt, ss) : '',
    finalTime: finalEv ? formatDateTime_(finalEv.eventAt, ss) : '',
    cancelledAt: cancelEv ? formatDateTime_(cancelEv.eventAt, ss) : '',
    routeDurationMinutes: routeDuration == null ? null : round1_(routeDuration),
    destinationCount: destCount,
    stops,
    finalEta: lastStop ? lastStop.eta : '',
    finalArrival: lastStop ? lastStop.arrival : '',
    finalPunctuality: lastStop ? lastStop.punctuality : 'Sem registro',
    finalPunctualityBucket: lastStop ? lastStop.punctualityBucket : 'Sem registro',
    onTimeRate: arrivalsWithEta ? round1_(onTime * 100 / arrivalsWithEta) : null,
    arrivalsTracked: arrivalsWithEta,
    maxDelayMinutes: maxDelay == null ? null : round1_(maxDelay),
    eventCount: evs.length,
    evidenceCount,
    sm: sm || null,
    lastEvent: lastEvent ? managerEventSummary_(lastEvent, ss) : null
  };
}

function getAnalyticsData(filters) {
  filters = filters || {};
  const ss = getSpreadsheet_();
  const trips = getHistoricalTrips_(filters).filter(managerTripEligible_);
  const events = getEvents_(ss);
  const smMap = getLatestSmMap_(ss);

  const validDates = trips.map(t => t.dataColetaDate).filter(isValidDate_);
  const minDate = validDates.length
    ? new Date(Math.min.apply(null, validDates.map(d => d.getTime())))
    : new Date();
  const maxDataDate = validDates.length
    ? new Date(Math.max.apply(null, validDates.map(d => d.getTime())))
    : new Date();

  const start = filters.start ? parseDateOnly_(filters.start) : startOfDay_(minDate);
  const end = filters.end ? endOfDay_(parseDateOnly_(filters.end)) : endOfDay_(maxDataDate > new Date() ? maxDataDate : new Date());

  const periodTrips = trips.filter(t => isValidDate_(t.dataColetaDate) && t.dataColetaDate >= start && t.dataColetaDate <= end);
  const periodProtocols = new Set(periodTrips.map(t => t.protocol));
  const periodEvents = events.filter(e => periodProtocols.has(e.protocol));
  const eventByProtocol = groupEventsByProtocol_(periodEvents);

  const weeklyMap = {};
  periodTrips.forEach(t => {
    const wk = mondayOfWeek_(t.dataColetaDate);
    const key = Utilities.formatDate(wk, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
    weeklyMap[key] = (weeklyMap[key] || 0) + 1;
  });
  const weekly = Object.keys(weeklyMap).sort().map(key => ({
    key,
    label: formatDateShort_(parseDateOnly_(key), ss),
    count: weeklyMap[key]
  }));

  const statusMap = {};
  periodTrips.forEach(t => {
    const label = statusBucket_(t.status);
    statusMap[label] = (statusMap[label] || 0) + 1;
  });

  const completed = periodTrips.filter(t => normalizeStatusKey_(t.status) === 'FINALIZADO').length;
  const cancelled = periodTrips.filter(t => normalizeStatusKey_(t.status) === 'CANCELADO').length;
  const active = periodTrips.filter(t => isActiveStatus_(t.status)).length;

  const dwell = {};
  const travel = {};
  const fiscalDurations = [];
  const punctuality = { total: 0, onTime: 0, delays: [] };
  const punctualityBuckets = {'No prazo':0,'Até 30 min':0,'31–60 min':0,'Mais de 60 min':0,'Sem registro':0};
  const punctualityByBaseRaw = {};
  const routeDurations = [];
  const lanes = {};
  const frotistas = {};
  let totalEvidenceCount = 0;

  const routeRows = periodTrips.map(trip => {
    const evs = (eventByProtocol[trip.protocol] || []).slice().sort((a, b) => a.eventAtMs - b.eventAtMs);
    const destCount = trip.destinations.filter(Boolean).length;

    for (let stage = 1; stage <= destCount; stage++) {
      const arrival = firstEvent_(evs, 'CHEGADA_DESTINO', stage);
      let departure = firstEventAfter_(evs, 'SAIDA_DESTINO', stage, arrival ? arrival.eventAtMs : 0);
      if (!departure && stage === destCount) departure = firstEventAfter_(evs, 'FINALIZAR', stage, arrival ? arrival.eventAtMs : 0);
      const base = trip.destinations[stage - 1] || `Destino ${stage}`;

      if (arrival && departure && departure.eventAtMs >= arrival.eventAtMs) {
        addStat_(dwell, base, (departure.eventAtMs - arrival.eventAtMs) / 60000);
      }

      const eta = trip.etaDates[stage - 1];
      const hasEta = isValidDate_(eta);
      const hasArrival = !!arrival;
      const delta = hasEta && hasArrival ? (arrival.eventAtMs - eta.getTime()) / 60000 : null;
      if (!punctualityByBaseRaw[base]) punctualityByBaseRaw[base] = { total:0, onTime:0, delays:[] };
      if (hasEta && hasArrival) {
        punctuality.total += 1;
        punctualityByBaseRaw[base].total += 1;
        if (delta <= 0) {
          punctuality.onTime += 1;
          punctualityByBaseRaw[base].onTime += 1;
        }
        punctuality.delays.push(delta);
        punctualityByBaseRaw[base].delays.push(delta);
      }

      let legStart = null;
      let prevBase = trip.origin || 'Origem';
      if (stage === 1) {
        legStart = firstEvent_(evs, 'INICIO_ROTA', 1);
      } else {
        legStart = firstEvent_(evs, 'SAIDA_DESTINO', stage - 1);
        prevBase = trip.destinations[stage - 2] || `Destino ${stage - 1}`;
      }
      if (legStart && arrival && arrival.eventAtMs >= legStart.eventAtMs) {
        addStat_(travel, `${prevBase} → ${base}`, (arrival.eventAtMs - legStart.eventAtMs) / 60000);
      }
    }

    const fiscals = evs.filter(e => e.eventType === 'POSTO_FISCAL');
    fiscals.forEach(f => {
      const released = firstEventAfter_(evs, 'LIBERADO_POSTO_FISCAL', f.stage, f.eventAtMs);
      if (released && released.eventAtMs >= f.eventAtMs) fiscalDurations.push((released.eventAtMs - f.eventAtMs) / 60000);
    });

    const startEv = firstEvent_(evs, 'INICIO_ROTA', 1);
    const finalEv = evs.find(e => e.eventType === 'FINALIZAR') || null;
    if (startEv && finalEv && finalEv.eventAtMs >= startEv.eventAtMs) routeDurations.push((finalEv.eventAtMs - startEv.eventAtMs) / 60000);

    lanes[trip.service || 'Sem rota'] = (lanes[trip.service || 'Sem rota'] || 0) + 1;
    frotistas[trip.frotista || 'Não informado'] = (frotistas[trip.frotista || 'Não informado'] || 0) + 1;
    totalEvidenceCount += evs.reduce((sum, e) => sum + managerEventEvidenceCount_(e), 0);

    return managerRouteSummary_(trip, evs, smMap[trip.protocol] || null, ss);
  }).sort((a, b) => String(b.dateKey || '').localeCompare(String(a.dateKey || '')) || String(b.protocol).localeCompare(String(a.protocol)));

  // O gráfico clicável de pontualidade deve representar VIAGENS, porque o filtro
  // da tabela é de pontualidade final. Antes ele contava cada chegada intermediária,
  // então uma mesma rota podia contribuir mais de uma vez e o número do gráfico não
  // batia com a quantidade de viagens exibidas após o clique.
  routeRows.forEach(row => {
    const bucket = row.finalPunctualityBucket || 'Sem registro';
    punctualityBuckets[bucket] = (punctualityBuckets[bucket] || 0) + 1;
  });

  const punctualityByBase = Object.keys(punctualityByBaseRaw).map(base => {
    const x = punctualityByBaseRaw[base];
    return {
      label: base,
      samples: x.total,
      onTimeRate: x.total ? round1_(x.onTime * 100 / x.total) : null,
      avgDelayMinutes: x.delays.length ? round1_(avg_(x.delays)) : null
    };
  }).filter(x => x.samples > 0).sort((a,b) => b.samples - a.samples || (b.onTimeRate||0) - (a.onTimeRate||0)).slice(0,12);

  const recentEvents = periodEvents.slice().sort((a,b) => b.eventAtMs - a.eventAtMs).slice(0,30).map(e => managerEventSummary_(e, ss));

  const uniqueSorted = values => Array.from(new Set(values.filter(Boolean))).sort((a,b) => String(a).localeCompare(String(b), 'pt-BR'));

  const payload = {
    ok: true,
    generatedAt: formatDateTime_(new Date(), ss),
    range: {
      start: formatDateInput_(start, ss),
      end: formatDateInput_(end, ss),
      min: formatDateInput_(minDate, ss),
      max: formatDateInput_(maxDataDate, ss)
    },
    kpis: {
      totalRoutes: periodTrips.length,
      completed,
      cancelled,
      active,
      completionRate: periodTrips.length ? round1_(completed * 100 / periodTrips.length) : 0,
      onTimeRate: punctuality.total ? round1_(punctuality.onTime * 100 / punctuality.total) : null,
      avgDelayMinutes: punctuality.delays.length ? round1_(avg_(punctuality.delays)) : null,
      avgFiscalMinutes: fiscalDurations.length ? round1_(avg_(fiscalDurations)) : null,
      avgRouteMinutes: routeDurations.length ? round1_(avg_(routeDurations)) : null,
      totalEvents: periodEvents.length,
      evidenceCount: totalEvidenceCount
    },
    weekly,
    status: Object.keys(statusMap).map(k => ({ label: k, count: statusMap[k] })),
    punctualityBuckets: Object.keys(punctualityBuckets).map(k => ({ label:k, count:punctualityBuckets[k] })),
    punctualityByBase,
    dwellByBase: statMapToArray_(dwell, 12),
    travelByLeg: statMapToArray_(travel, 12),
    topLanes: ranking_(lanes, 10),
    topFrotistas: ranking_(frotistas, 10),
    routes: routeRows,
    recentEvents,
    filterOptions: {
      statuses: uniqueSorted(routeRows.map(x => x.statusBucket)),
      lanes: uniqueSorted(routeRows.map(x => x.service)),
      frotistas: uniqueSorted(routeRows.map(x => x.frotista || 'Não informado'))
    }
  };
  return JSON.parse(JSON.stringify(payload));
}

function getAuditEvents_(ss) {
  const raw = getEventRows_(ss);
  const idx = eventIndex_();
  return raw.map(row => {
    const evidences = evidenceListFromRow_(row, idx);
    return {
      id: String(row[idx.id] || ''),
      eventAt: row[idx.eventAt] instanceof Date ? row[idx.eventAt] : null,
      eventAtMs: row[idx.eventAt] instanceof Date ? row[idx.eventAt].getTime() : 0,
      recordedAt: row[idx.recordedAt] instanceof Date ? row[idx.recordedAt] : null,
      operator: String(row[idx.operator] || ''),
      protocol: String(row[idx.protocol] || '').trim(),
      plate: String(row[idx.plate] || '').trim(),
      driver: String(row[idx.driver] || '').trim(),
      service: String(row[idx.service] || '').trim(),
      eventType: String(row[idx.eventType] || '').trim().toUpperCase(),
      stage: Number(row[idx.stage] || 0),
      base: String(row[idx.base] || '').trim(),
      previousStatus: String(row[idx.previousStatus] || '').trim(),
      newStatus: String(row[idx.newStatus] || '').trim(),
      notes: String(row[idx.notes] || '').trim(),
      valid: isEventValidValue_(row[idx.valid]),
      voidedAt: row[idx.voidedAt] instanceof Date ? row[idx.voidedAt] : null,
      voidedBy: String(row[idx.voidedBy] || '').trim(),
      evidences
    };
  }).filter(e => e.protocol);
}

function getManagerTripDetails(payload) {
  const began=Date.now();
  payload = typeof payload === 'string' ? {protocol: payload} : (payload || {});
  const protocol = String(payload.protocol || '').trim();
  if (!protocol) throw new Error('Protocolo não informado.');

  const ss = getSpreadsheet_();
  const trip = getHistoricalTrips_().find(t => t.protocol === protocol);
  if (!trip) throw new Error('Viagem não encontrada no histórico.');
  if (!managerTripEligible_(trip)) {
    throw new Error('Esta viagem ainda não foi alocada pelo Frotas e não faz parte do painel gerencial.');
  }

  const validEvents = getEvents_(ss).filter(e => e.protocol === protocol).sort((a,b) => a.eventAtMs - b.eventAtMs);
  const auditEvents = getAuditEvents_(ss).filter(e => e.protocol === protocol).sort((a,b) => a.eventAtMs - b.eventAtMs);
  const sm = getLatestSmMap_(ss)[protocol] || null;
  const summary = managerRouteSummary_(trip, validEvents, sm, ss);

  const pageSize=Math.max(1,Math.min(100,Math.floor(Number(payload.pageSize)||50))),total=auditEvents.length,totalPages=Math.max(1,Math.ceil(total/pageSize)),page=Math.max(1,Math.min(totalPages,Math.floor(Number(payload.page)||1)));
  const pageEvents=auditEvents.slice(Math.max(0,total-page*pageSize),Math.max(0,total-(page-1)*pageSize));
  const detailEvents = pageEvents.map(e => ({
    id: e.id,
    eventType: e.eventType,
    stage: Number(e.stage || 0),
    base: e.base || '',
    eventAt: e.eventAt instanceof Date ? formatDateTime_(e.eventAt, ss) : '',
    recordedAt: e.recordedAt instanceof Date ? formatDateTime_(e.recordedAt, ss) : '',
    operator: e.operator || '',
    previousStatus: e.previousStatus || '',
    newStatus: e.newStatus || '',
    notes: e.notes || '',
    valid: e.valid === true,
    voidedAt: e.voidedAt instanceof Date ? formatDateTime_(e.voidedAt, ss) : '',
    voidedBy: e.voidedBy || '',
    evidence: (e.evidences || []).length ? publicEvidenceSummary_(e.evidences) : null
  }));

  return JSON.parse(JSON.stringify({
    ok: true,
    trip: Object.assign({}, summary, {
      etaOrigem: trip.etaOrigemDisplay || '',
      cpt: trip.cptDisplay || '',
      statusMdfe: trip.statusMdfe || '',
      mdfe: trip.mdfe || ''
    }),
    events: detailEvents,
    pagination:{page,pageSize,total,totalPages},
    timings:{totalMs:Date.now()-began}
  }));
}

function handleApi_(p) {
  const access = runtimeAccess_(false);
  if (!access.apiToken || !safeEqual_(String(p.token || ''), access.apiToken)) {
    return jsonOutput_({ ok: false, error: 'unauthorized' });
  }

  try {
    const mode = String(p.api || '').toLowerCase();
    if (mode === 'health') {
      const ss = getSpreadsheet_();
      const active = getMonitorTrips_().filter(t => isActiveStatus_(t.status)).length;
      return jsonOutput_({ ok: true, service: 'petlove-dashboard-api', activeTrips: active, source: 'MONITORAMENTO', at: new Date().toISOString() });
    }

    if (mode === 'viagens') {
      const ss = getSpreadsheet_();
      const active = getMonitorTrips_().filter(t => isActiveStatus_(t.status));
      const isValid = t => /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(normalizePlateInput_(t.plate));
      const invalid = active.filter(t => !isValid(t)).map(t => ({protocol:t.protocol,plate:t.plate,reason:'PLACA_INVALIDA'}));
      const data = active.filter(isValid).map(toRobotTrip_);
      // Mantém o contrato {ok,count,data}. A lista adicional ajuda o diagnóstico.
      return jsonOutput_({ ok:true,count:data.length,data,invalidTrips:invalid,generatedAt:new Date().toISOString() });
    }
    if (mode === 'shadow_trip') {
      const protocol = String(p.protocol || '').trim().toUpperCase();
      if (!/^PETL\d{1,8}$/.test(protocol)) throw new Error('Protocolo inválido.');
      const trip = findMonitorTripBasicByProtocol_(protocol);
      if (!trip || !isActiveStatus_(trip.status)) throw new Error('Viagem não está ativa.');
      const stage = inferStageFromStatus_(trip.status);
      return jsonOutput_({ok:true,trip:{protocol:trip.protocol,plate:trip.plate,driver:trip.driver,
        status:trip.status,stage:stage||0,base:stage?trip.destinations[stage-1]||'':'',
        destinationCount:(trip.destinations||[]).filter(Boolean).length,revision:tripRevision_(trip)}});
    }

    if (mode === 'evidencia') {
      return jsonOutput_(getRobotEvidence_(p));
    }
    if (mode === 'checklist_obs') {
      return jsonOutput_(apiObservacoesChecklist_(p));
    }
    if (mode === 'robot_poll') {return jsonOutput_(robotPoll_(p));}
    if (mode === 'manual_ping') {return jsonOutput_(atualizarHeartbeatPedidosManuais_(p));}
    if (mode === 'manual_claim') {
      return jsonOutput_(claimManualReport_());
    }
    if (mode === 'manual_finish') {
      return jsonOutput_(finishManualReport_(p));
    }
    if (mode === 'fiscal_alertas') {
      return jsonOutput_(getRobotFiscalAlerts_(p));
    }
    if (mode === 'fiscal_evidencia') {
      return jsonOutput_(getRobotFiscalEvidence_(p));
    }

    return jsonOutput_({ ok: false, error: 'unknown_api' });
  } catch (err) {
    return jsonOutput_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function toRobotTrip_(t) {
  const restartAt = normalizeStatusKey_(t.status) === 'PERNOITE'
    ? latestPernoiteRestart_(t.protocol, t.status, getEvents_(getSpreadsheet_())) : null;
  return {
    travelId: t.protocol,
    cargaDt: t.cargaDt,
    servico: t.service,
    origem: t.origin,
    destino: t.destinations[0] || '',
    destino2: t.destinations[1] || '',
    destino3: t.destinations[2] || '',
    destino4: t.destinations[3] || '',
    motorista1: t.driver,
    frotista: t.frotista,
    tipologia: t.tipologia,
    cavalo: t.plate,
    carreta: t.trailer1,
    carreta2: t.trailer2,
    dataColeta: t.dataColetaDisplay,
    etaOrigem: t.etaOrigemDisplay,
    cpt: t.cptDisplay,
    etaDestino: t.etaDisplays[0] || '',
    etaDestino2: t.etaDisplays[1] || '',
    etaDestino3: t.etaDisplays[2] || '',
    etaDestino4: t.etaDisplays[3] || '',
    enderecoOrigem: t.enderecoOrigem,
    enderecoDestino: t.destinationAddresses[0] || '',
    enderecoDestino2: t.destinationAddresses[1] || '',
    enderecoDestino3: t.destinationAddresses[2] || '',
    enderecoDestino4: t.destinationAddresses[3] || '',
    origemMeta: t.originMetadata || null,
    destinoMeta: t.baseMetadata || [],
    statusViagem: t.status,
    reinicioPrevisto: restartAt ? formatDateTime_(restartAt, getSpreadsheet_()) : '',
    statusEventId: t.statusEventId || '',
    statusEventAt: t.statusEventAt || '',
    statusEventType: t.statusEventType || '',
    saidaBase: t.saidaBase || null,
    statusMdfe: t.statusMdfe,
    mdfe: t.mdfe
  };
}

function getMonitorSheet_() {
  if (__memoMonitorSheet) return __memoMonitorSheet;
  const source = SpreadsheetApp.openById(PETLOVE_CFG.MONITOR_SOURCE_ID);
  const sheet = source.getSheetByName(PETLOVE_CFG.MONITOR_SOURCE_SHEET);
  if (!sheet) throw new Error(`Aba ${PETLOVE_CFG.MONITOR_SOURCE_SHEET} não encontrada na planilha de monitoramento.`);
  __memoMonitorSheet = sheet;
  return __memoMonitorSheet;
}

function getMonitorTrips_() {
  if (__domainMemo.monitorTrips) return __domainMemo.monitorTrips;
  const trips = readTripsFromSheet_(getMonitorSheet_(), PETLOVE_CFG.MONITOR_HEADER_ROW, true);
  const bases = getBasesIndex_();
  const eventsByProtocol = groupEventsByProtocol_(getEvents_(getSpreadsheet_()));

  return __domainMemo.monitorTrips = trips.map(t => {
    const enriched = applyBaseAddresses_(t, bases);

    // A planilha externa usa "Posto Fiscal" sem informar D1/D2/D3.
    // Quando o posto fiscal foi registrado pelo dashboard, recuperamos a etapa
    // pelo último evento válido para manter a API/robô sem ambiguidade.
    const evs = eventsByProtocol[enriched.protocol] || [];
    if (normalizeStatusKey_(enriched.status) === 'POSTO FISCAL') {
      const lastFiscal = [...evs].reverse().find(e =>
        /^POSTO FISCAL D\d+$/.test(normalizeStatusKey_(e.newStatus))
      );
      if (lastFiscal) enriched.status = normalizeStatusDisplay_(lastFiscal.newStatus);
    }

    const currentKey = normalizeStatusKey_(enriched.status);
    const statusEvent = [...evs].reverse().find(e =>
      normalizeStatusKey_(e.newStatus) === currentKey
    );
    if (statusEvent) {
      enriched.statusEventId = statusEvent.id || '';
      enriched.statusEventAt = statusEvent.eventAt instanceof Date
        ? statusEvent.eventAt.toISOString()
        : '';
      enriched.statusEventType = statusEvent.eventType || '';
    }

    enriched.saidaBase = robotDepartureForStatus_(enriched, evs);

    return enriched;
  });
}

// O report exibe somente a saída comprovada do trecho em andamento.
// D1 parte da origem; D2+ parte da base de entrega anterior.
function robotDepartureForStatus_(trip, events) {
  const status = normalizeStatusKey_(trip.status);
  const match = status.match(/^(?:EM ANDAMENTO|POSTO FISCAL) D(\d+)$/);
  if (!match) return null;
  const stage = Number(match[1]);
  const type = stage === 1 ? 'INICIO_ROTA' : 'SAIDA_DESTINO';
  const sourceStage = stage === 1 ? 1 : stage - 1;
  const base = stage === 1 ? trip.origin : trip.destinations[sourceStage - 1];
  if (!base) return null;
  const departure = (events || []).filter(e =>
    e.eventType === type && Number(e.stage) === sourceStage &&
    e.eventAt && typeof e.eventAt.toISOString === 'function' && Number.isFinite(e.eventAtMs)
  ).sort((a, b) => b.eventAtMs - a.eventAtMs)[0];
  return departure ? { base:String(base), at:departure.eventAt.toISOString(), eventId:departure.id || '' } : null;
}

function getBasesIndex_() {
  const cached = perfCacheGetJson_('bases');
  if (cached && typeof cached === 'object' && !Array.isArray(cached)) return cached;
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(PETLOVE_CFG.BASES_SOURCE_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return {};
  const lastCol = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  const map = {};
  headers.forEach((h, i) => { const key = normalizeHeader_(h); if (key && map[key] == null) map[key] = i; });
  const siglaCol = map[normalizeHeader_('SIGLA')];
  const endCol = map[normalizeHeader_('ENDEREÇO')];
  const latCol = map[normalizeHeader_('LAT')];
  const lonCol = map[normalizeHeader_('LON')];
  const linkCol = map[normalizeHeader_('LINK')];
  if (siglaCol == null || endCol == null) return {};
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, lastCol).getDisplayValues();
  const out = {};
  rows.forEach(row => {
    const sigla = String(row[siglaCol] || '').trim();
    if (!sigla) return;
    out[normalizeBaseKey_(sigla)] = {
      sigla,
      endereco: String(row[endCol] || '').trim(),
      lat: latCol == null ? '' : String(row[latCol] || '').trim(),
      lon: lonCol == null ? '' : String(row[lonCol] || '').trim(),
      link: linkCol == null ? '' : String(row[linkCol] || '').trim()
    };
  });
  perfCachePutJson_('bases', out, PERF_CFG.BASE_CACHE_SECONDS);
  return out;
}

function normalizeBaseKey_(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toUpperCase();
}

function applyBaseAddresses_(trip, bases) {
  const t = { ...trip };
  const lookup = base => bases[normalizeBaseKey_(base)] || null;

  const origin = lookup(t.origin);
  if (origin && origin.endereco) {
    t.enderecoOrigem = origin.endereco;
  }
  t.originMetadata = origin ? {
    sigla: origin.sigla,
    endereco: origin.endereco,
    lat: origin.lat,
    lon: origin.lon,
    link: origin.link
  } : null;

  t.destinationAddresses = (t.destinations || []).map((base, i) => {
    const cadastro = lookup(base);
    if (cadastro && cadastro.endereco) return cadastro.endereco;
    return (t.destinationAddresses || [])[i] || '';
  });

  t.baseMetadata = (t.destinations || []).map(base => {
    const cadastro = lookup(base);
    return cadastro ? {
      sigla: cadastro.sigla,
      endereco: cadastro.endereco,
      lat: cadastro.lat,
      lon: cadastro.lon,
      link: cadastro.link
    } : null;
  });

  return t;
}

function findMonitorTripByProtocol_(protocol) {
  return getMonitorTrips_().find(t => t.protocol === protocol) || null;
}

function getFinalizedTrips_() {
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(PETLOVE_CFG.FINALIZED_SOURCE_SHEET);
  if (!sheet) return [];
  return readTripsFromSheet_(sheet, 1, false).map(t => ({...t, status: normalizeStatusDisplay_(t.status || t.sourceStatus || PETLOVE_CFG.FINAL_STATUS)}));
}

function rowsForDateWindow_(sheet,headerRow,width,dateCol,start,end,parse) {
  const last=sheet.getLastRow();if(last<=headerRow)return {first:headerRow+1,rows:[]};
  let first=headerRow+1,count=last-headerRow;
  if((start||end)&&dateCol>=0){
    const dates=sheet.getRange(first,dateCol+1,count,1).getValues();let low=-1,high=-1;
    dates.forEach((r,i)=>{const d=parse?parse(r[0]):(r[0] instanceof Date?r[0]:null);if(!d||isNaN(d.getTime())||(start&&d<start)||(end&&d>end))return;if(low<0)low=i;high=i;});
    if(low<0)return {first,rows:[]};first+=low;count=high-low+1;
  }
  return {first,rows:sheet.getRange(first,1,count,width).getValues()};
}
function readTripsForPeriod_(sheet,headerRow,start,end) {
  const width=sheet.getLastColumn();if(sheet.getLastRow()<=headerRow)return [];
  const c=requiredSourceColumns_(getHeaderMap_(sheet,headerRow));
  const block=rowsForDateWindow_(sheet,headerRow,width,c.dataColeta,start,end);
  if(!block.rows.length)return [];
  const shown=sheet.getRange(block.first,1,block.rows.length,width).getDisplayValues();
  return block.rows.map((r,i)=>tripFromRowData_(r,shown[i],c)).filter(t=>t&&isValidDate_(t.dataColetaDate)&&(!start||t.dataColetaDate>=start)&&(!end||t.dataColetaDate<=end));
}
function getHistoricalTrips_(filters) {
  const map = new Map();
  if(filters&&(filters.start||filters.end)){
    const start=filters.start?parseDateOnly_(filters.start):null,end=filters.end?endOfDay_(parseDateOnly_(filters.end)):null;
    const finalized=getSpreadsheet_().getSheetByName(PETLOVE_CFG.FINALIZED_SOURCE_SHEET);
    if(finalized)readTripsForPeriod_(finalized,1,start,end).forEach(t=>map.set(t.protocol,{...t,status:normalizeStatusDisplay_(t.status||t.sourceStatus||PETLOVE_CFG.FINAL_STATUS)}));
    readTripsForPeriod_(getMonitorSheet_(),PETLOVE_CFG.MONITOR_HEADER_ROW,start,end).forEach(t=>map.set(t.protocol,t));
    return Array.from(map.values());
  }
  getFinalizedTrips_().forEach(t => map.set(t.protocol, t));
  getMonitorTrips_().forEach(t => map.set(t.protocol, t));
  return Array.from(map.values());
}

function tripFromRowData_(r, d, c) {
  const protocol = valueAt_(d, c.protocol);
  if (!protocol) return null;
  const sourceStatus = valueAt_(d, c.sourceStatus);
  return {
    protocol, cargaDt:valueAt_(d,c.cargaDt), service:valueAt_(d,c.service), origin:valueAt_(d,c.origin),
    destinations:[valueAt_(d,c.dest1),valueAt_(d,c.dest2),valueAt_(d,c.dest3),valueAt_(d,c.dest4)],
    driver:valueAt_(d,c.driver), cpf:valueAt_(d,c.cpf), frotista:valueAt_(d,c.frotista), tipologia:valueAt_(d,c.tipologia),
    plate:valueAt_(d,c.plate).toUpperCase(), trailer1:valueAt_(d,c.trailer1).toUpperCase(), trailer2:valueAt_(d,c.trailer2).toUpperCase(),
    dataColetaDate:dateAt_(r,c.dataColeta), dataColetaDisplay:valueAt_(d,c.dataColeta),
    etaOrigemDate:dateAt_(r,c.etaOrigem), etaOrigemDisplay:valueAt_(d,c.etaOrigem), cptDate:dateAt_(r,c.cpt), cptDisplay:valueAt_(d,c.cpt),
    etaDates:[dateAt_(r,c.eta1),dateAt_(r,c.eta2),dateAt_(r,c.eta3),dateAt_(r,c.eta4)],
    etaDisplays:[valueAt_(d,c.eta1),valueAt_(d,c.eta2),valueAt_(d,c.eta3),valueAt_(d,c.eta4)],
    enderecoOrigem:valueAt_(d,c.enderecoOrigem), destinationAddresses:[valueAt_(d,c.end1),valueAt_(d,c.end2),valueAt_(d,c.end3),valueAt_(d,c.end4)],
    sourceStatus, status:normalizeStatusDisplay_(sourceStatus), statusMdfe:valueAt_(d,c.statusMdfe), mdfe:valueAt_(d,c.mdfe)
  };
}

function readTripsFromSheet_(sheet, headerRow, directStatus) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow <= headerRow || lastCol < 1) return [];

  const header = sheet.getRange(headerRow, 1, 1, lastCol).getDisplayValues()[0];
  const map = {};
  header.forEach((h, i) => { const k = normalizeHeader_(h); if (k && map[k] == null) map[k] = i; });
  const c = requiredSourceColumns_(map);
  const raw = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, lastCol).getValues();
  const display = sheet.getRange(headerRow + 1, 1, lastRow - headerRow, lastCol).getDisplayValues();
  const trips = [];

  for (let i = 0; i < raw.length; i++) {
    const trip = tripFromRowData_(raw[i], display[i], c);
    if (trip) trips.push(trip);
  }
  return trips;
}

function normalizeExternalStatus_(v) {
  return normalizeStatusKey_(String(v || '').trim());
}

function sourceStatusCandidates_(status) {
  const s = normalizeStatusKey_(status);
  if (!s || s === 'AG PROGRAMACAO' || s === 'AG. PROGRAMACAO') return ['Ag. programação'];
  if (s === 'FINALIZADO') return ['Finalizado'];
  if (s === 'CANCELADO') return ['Cancelado'];

  let m = s.match(/^EM ANDAMENTO D(\d+)$/);
  if (m) return [`Em andamento D${Number(m[1])}`];

  m = s.match(/^NO DESTINO (\d+)$/);
  if (m) {
    const n = Number(m[1]);
    return n === 1 ? ['No destino', 'No destino 1'] : [`No destino ${n}`];
  }

  if (/^POSTO FISCAL(?: D\d+)?$/.test(s)) return ['Posto Fiscal', 'Posto fiscal'];

  const passthrough = {
    'NA ORIGEM': 'Na origem',
    'AG DESCARGA': 'Ag descarga',
    'PERNOITE': 'Pernoite',
    'PERMITE': 'Permite',
    'PARADO': 'Parado',
    'AG APRESENTACAO': 'Ag. apresentação',
    'AG. APRESENTACAO': 'Ag. apresentação'
  };
  return [passthrough[s] || String(status || '').trim()];
}

function validationAllowedValues_(range) {
  const rule = range.getDataValidation();
  if (!rule) return [];
  const type = rule.getCriteriaType();
  const values = rule.getCriteriaValues() || [];

  if (type === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) {
    const list = Array.isArray(values[0]) ? values[0] : [];
    return list.map(String);
  }

  if (type === SpreadsheetApp.DataValidationCriteria.VALUE_IN_RANGE && values[0]) {
    return values[0].getDisplayValues().flat().map(String).filter(Boolean);
  }

  return [];
}

function statusForSourceSheet_(status, targetRange) {
  const candidates = sourceStatusCandidates_(status);
  const allowed = targetRange ? validationAllowedValues_(targetRange) : [];
  if (!allowed.length) return candidates[0];

  for (const candidate of candidates) {
    const match = allowed.find(v => normalizeExternalStatus_(v) === normalizeExternalStatus_(candidate));
    if (match) return match;
  }

  throw new Error(
    `O status "${status}" não é aceito pela validação atual da planilha MONITORAMENTO. ` +
    `Valores disponíveis: ${allowed.join(', ')}`
  );
}

function findSourceStatusCell_(protocol) {
  const ref = findMonitorRowRef_(protocol);
  if (ref.c.sourceStatus < 0) throw new Error('Coluna Status não encontrada em MONITORAMENTO.');
  return { sheet:ref.sheet, row:ref.row, range:ref.sheet.getRange(ref.row, ref.c.sourceStatus + 1) };
}

function sourceStatusesEquivalent_(actualStatus, expectedStatus) {
  const actual = normalizeStatusKey_(actualStatus);
  const expected = normalizeStatusKey_(expectedStatus);
  if (actual === expected) return true;

  // A validação oficial da planilha mantém apenas "Posto Fiscal", sem etapa.
  // Internamente o dashboard usa POSTO FISCAL D1/D2/... para preservar o trecho.
  // Para controle de concorrência, os dois representam o mesmo estado físico.
  if (/^POSTO FISCAL(?: D\d+)?$/.test(actual) && /^POSTO FISCAL(?: D\d+)?$/.test(expected)) {
    return true;
  }
  return false;
}

function writeSourceStatus_(protocol, newStatus, expectedCurrentStatus) {
  const ref = findSourceStatusCell_(protocol);
  const atual = normalizeStatusDisplay_(ref.range.getDisplayValue());

  if (
    expectedCurrentStatus != null &&
    !sourceStatusesEquivalent_(atual, expectedCurrentStatus)
  ) {
    throw new Error(
      `Conflito de atualização em ${protocol}: o status mudou na planilha enquanto o dashboard estava aberto ` +
      `(${expectedCurrentStatus} → ${atual}). Recarregue antes de registrar a ocorrência.`
    );
  }

  const sourceStatus = statusForSourceSheet_(newStatus, ref.range);
  ref.range.setValue(sourceStatus);
  return { row: ref.row, previousStatus: atual, writtenStatus: sourceStatus };
}

function persistEventAndStatus_(ss, trip, currentStatus, newStatus, eventRow) {
  const eventSheet = ensureEventsSheet_(ss);
  let appendedRow = null;
  let sourceChanged = false;

  try {
    appendedRow = eventSheet.getLastRow() + 1;
    eventSheet.getRange(appendedRow, 1, 1, eventRow.length).setValues([eventRow]);

    writeSourceStatus_(trip.protocol, newStatus, currentStatus);
    sourceChanged = true;
    SpreadsheetApp.flush();
    invalidateOperationMemo_();
    return true;
  } catch (err) {
    // Se a escrita externa falhou, removemos o evento recém-criado para não
    // deixar um histórico que afirma uma mudança que não ocorreu.
    if (appendedRow && !sourceChanged) {
      try { eventSheet.deleteRow(appendedRow); } catch (_) {}
    }

    // Se algo falhou depois da escrita externa, tentamos restaurar o status
    // anterior e remover o evento. Qualquer falha de rollback fica explícita.
    if (appendedRow && sourceChanged) {
      let rollbackError = null;
      try { writeSourceStatus_(trip.protocol, currentStatus, newStatus); } catch (e) { rollbackError = e; }
      try { eventSheet.deleteRow(appendedRow); } catch (e) { rollbackError = rollbackError || e; }
      if (rollbackError) {
        throw new Error(
          `${err.message || err}. ALERTA: o rollback automático também falhou: ${rollbackError.message || rollbackError}`
        );
      }
    }

    throw err;
  }
}

function allowedStatusesForTrip_(trip) {
  const n = trip.destinations.filter(Boolean).length;
  const out = [PETLOVE_CFG.PROGRAMMED_STATUS];

  for (let i = 1; i <= n; i++) {
    out.push(`EM ANDAMENTO D${i}`);
    out.push(`NO DESTINO ${i}`);
    out.push(`POSTO FISCAL D${i}`);
  }

  // Estados operacionais existentes na validação oficial da aba MONITORAMENTO.
  // Estados de pausa (PERNOITE/PARADO) têm retomada guiada apenas quando o
  // histórico permite recuperar a etapa anterior com segurança. Os demais
  // continuam disponíveis em "Alterar status".
  out.push(...PETLOVE_CFG.AUXILIARY_STATUSES);
  out.push(PETLOVE_CFG.FINAL_STATUS, PETLOVE_CFG.CANCEL_STATUS);

  const seen = new Set();
  return out.filter(status => {
    const key = normalizeStatusKey_(status);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function requiredSourceColumns_(map) {
  const exactAny = (names) => {
    for (const name of names) {
      const idx = map[normalizeHeader_(name)];
      if (idx != null) return idx;
    }
    throw new Error(`Cabeçalho obrigatório não encontrado: ${names.join(' / ')}`);
  };
  const optionalAny = (names) => {
    for (const name of names) {
      const idx = map[normalizeHeader_(name)];
      if (idx != null) return idx;
    }
    return -1;
  };

  return {
    protocol: exactAny(['Protocolo']),
    cargaDt: optionalAny(['CARGA DT']),
    service: exactAny(['Serviço', 'Servico']),
    origin: exactAny(['Origem']),
    dest1: exactAny(['Destino']),
    dest2: optionalAny(['Destino 2']),
    dest3: optionalAny(['Destino 3']),
    dest4: optionalAny(['Destino 4']),
    driver: exactAny(['Motorista']),
    cpf: optionalAny(['CPF']),
    frotista: optionalAny(['Frotista']),
    tipologia: optionalAny(['Tipologia']),
    plate: exactAny(['Cavalo']),
    trailer1: optionalAny(['Carreta']),
    trailer2: optionalAny(['Carreta 2']),
    dataColeta: exactAny(['Data coleta']),
    etaOrigem: optionalAny(['ETA ORIGEM']),
    cpt: optionalAny(['CPT']),
    eta1: optionalAny(['ETA DESTINO']),
    eta2: optionalAny(['ETA DESTINO 2']),
    eta3: optionalAny(['ETA DESTINO 3']),
    eta4: optionalAny(['ETA DESTINO 4']),
    enderecoOrigem: optionalAny(['END.COLETA', 'END COLETA']),
    end1: optionalAny(['END.DESTINO', 'END DESTINO']),
    end2: optionalAny(['END.DESTINO 2', 'END DESTINO 2']),
    end3: optionalAny(['END.DESTINO 3', 'END DESTINO 3']),
    end4: optionalAny(['END.DESTINO 4', 'END DESTINO 4']),
    sourceStatus: optionalAny(['STATUS']),
    statusMdfe: optionalAny(['STATUS MDFE']),
    mdfe: optionalAny(['N° MDFE', 'Nº MDFE', 'N MDFE'])
  };
}

function ensureSmSheet_(ss) {
  return ensureDomainSheet_(ss,PETLOVE_CFG.SM_SHEET,SM_HEADERS);
}

function getLatestSmMap_(ss) {
  if (__domainMemo.sm) return __domainMemo.sm;
  const sheet = ensureSmSheet_(ss);
  const lastRow = sheet.getLastRow();
  const out = __domainMemo.sm = {};
  if (lastRow < 2) return out;
  const rows = sheet.getRange(2, 1, lastRow - 1, SM_HEADERS.length).getValues();
  rows.forEach(row => {
    const protocol = String(row[0] || '').trim();
    const sm = String(row[1] || '').trim();
    if (!protocol || !sm) return;
    const at = row[2] instanceof Date ? row[2] : null;
    out[protocol] = {
      value: sm,
      at: at ? formatDateTime_(at, ss) : '',
      operator: String(row[3] || '').trim()
    };
  });
  return out;
}

function ensureProgramOpsSheet_(ss) {
  return ensureDomainSheet_(ss,PETLOVE_CFG.PROGRAM_OP_SHEET,PROGRAM_OP_HEADERS);
}

function getProgramCommentsMap_(ss) {
  if (__domainMemo.comments) return __domainMemo.comments;
  const sheet = ensureProgramOpsSheet_(ss);
  const lastRow = sheet.getLastRow();
  const out = __domainMemo.comments = {};
  if (lastRow < 2) return out;
  const rows = sheet.getRange(2, 1, lastRow - 1, PROGRAM_OP_HEADERS.length).getValues();
  rows.forEach(row => {
    const protocol = String(row[1] || '').trim();
    const comment = String(row[2] || '').trim();
    if (!protocol || !comment) return;
    const at = row[3] instanceof Date ? row[3] : null;
    const item = {
      id: String(row[0] || '').trim(),
      text: comment,
      at: at ? formatDateTime_(at, ss) : '',
      atMs: at ? at.getTime() : 0,
      operator: String(row[4] || '').trim()
    };
    if (!out[protocol]) out[protocol] = [];
    out[protocol].push(item);
  });
  Object.keys(out).forEach(protocol => out[protocol].sort((a,b) => a.atMs - b.atMs));
  return out;
}

function saveProgramComment(payload) {
  payload = payload || {};
  const protocol = String(payload.protocol || '').trim();
  const operator = sanitizeOperator_(payload.operator);
  const comment = String(payload.comment || '').replace(/[\r\t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!protocol) throw new Error('Protocolo não informado.');
  if (!comment) throw new Error('Escreva o comentário antes de salvar.');
  if (comment.length > 1000) throw new Error('Comentário muito longo. Use até 1000 caracteres.');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const trip = findMonitorTripBasicByProtocol_(protocol);
    if (!trip) throw new Error('Viagem não encontrada. Atualize a tela e tente novamente.');
    assertTripRevision_(trip,payload);
    if (!isProgrammedStatus_(trip.status)) throw new Error('Esta viagem já entrou em operação e não aceita mais comentários de programação.');
    if (!isFleetAssigned_(trip)) throw new Error('A viagem ainda não possui alocação completa do Frotas.');

    const ss = getSpreadsheet_();
    const sheet = ensureProgramOpsSheet_(ss);
    const now = new Date();
    const id = Utilities.getUuid();
    sheet.appendRow([id, protocol, comment, now, operator]);
    return operationMutationResult_({
      ok: true,
      protocol,
      comment: { id, text: comment, at: formatDateTime_(now, ss), operator },
      message: `${protocol}: comentário registrado.`
    },trip);
  } finally {
    lock.releaseLock();
  }
}

function saveTripSm(payload) {
  payload = payload || {};
  const protocol = String(payload.protocol || '').trim();
  const operator = sanitizeOperator_(payload.operator);
  const sm = String(payload.sm || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!protocol) throw new Error('Protocolo não informado.');
  if (!sm) throw new Error('Informe a SM.');
  if (sm.length > 100) throw new Error('A SM está longa demais.');

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const trip = findMonitorTripBasicByProtocol_(protocol);
    if (!trip) throw new Error('Viagem não encontrada.');
    assertTripRevision_(trip,payload);
    if (!isActiveStatus_(trip.status)) throw new Error('A SM só pode ser registrada em uma viagem ativa.');
    const ss = getSpreadsheet_();
    const sheet = ensureSmSheet_(ss);
    const now = new Date();
    sheet.appendRow([protocol, sm, now, operator]);
    return operationMutationResult_({
      ok: true,
      protocol,
      sm: { value: sm, at: formatDateTime_(now, ss), operator },
      message: `${protocol}: SM atualizada.`
    },trip);
  } finally {
    lock.releaseLock();
  }
}

function ensureEventsSheet_(ss) {
  return ensureDomainSheet_(ss,PETLOVE_CFG.EVENTS_SHEET,EVENT_HEADERS);
}
function getEventRows_(ss) {
  return memoDomain_('eventRows',function(){const sh=ensureEventsSheet_(ss),last=sh.getLastRow();return last<2?[]:sh.getRange(2,1,last-1,EVENT_HEADERS.length).getValues();});
}

function getEvents_(ss) {
  if (__domainMemo.events) return __domainMemo.events;
  const raw = getEventRows_(ss);
  const idx = eventIndex_();
  return __domainMemo.events = raw
    .filter(row => isEventValidValue_(row[idx.valid]))
    .map(row => {
      const evidences = evidenceListFromRow_(row, idx);
      return {
        id: String(row[idx.id] || ''),
        eventAt: row[idx.eventAt] instanceof Date ? row[idx.eventAt] : null,
        eventAtMs: row[idx.eventAt] instanceof Date ? row[idx.eventAt].getTime() : 0,
        recordedAt: row[idx.recordedAt] instanceof Date ? row[idx.recordedAt] : null,
        operator: String(row[idx.operator] || ''),
        protocol: String(row[idx.protocol] || '').trim(),
        plate: String(row[idx.plate] || '').trim(),
        driver: String(row[idx.driver] || '').trim(),
        service: String(row[idx.service] || '').trim(),
        eventType: String(row[idx.eventType] || '').trim().toUpperCase(),
        stage: Number(row[idx.stage] || 0),
        base: String(row[idx.base] || '').trim(),
        previousStatus: String(row[idx.previousStatus] || '').trim(),
        newStatus: String(row[idx.newStatus] || '').trim(),
        notes: String(row[idx.notes] || '').trim(),
        source: String(row[idx.source] || '').trim(),
        restartAt: row[idx.restartAt] instanceof Date ? row[idx.restartAt] : null,
        evidence: evidences[0] || null,
        evidences
      };
    });
}
function eventIndex_() {
  const m = {};
  EVENT_HEADERS.forEach((h, i) => m[h] = i);
  return {
    id: m.ID_EVENTO,
    eventAt: m.DATA_HORA_EVENTO,
    recordedAt: m.REGISTRADO_EM,
    operator: m.OPERADOR,
    protocol: m.PROTOCOLO,
    cargaDt: m.CARGA_DT,
    plate: m.CAVALO,
    driver: m.MOTORISTA,
    service: m.SERVICO,
    eventType: m.TIPO_EVENTO,
    stage: m.ETAPA,
    base: m.BASE,
    previousStatus: m.STATUS_ANTERIOR,
    newStatus: m.STATUS_NOVO,
    notes: m.OBSERVACAO,
    source: m.ORIGEM_REGISTRO,
    frotista: m.FROTISTA,
    tipologia: m.TIPOLOGIA,
    valid: m.VALIDO,
    voidedAt: m.ANULADO_EM,
    voidedBy: m.ANULADO_POR,
    evidenceId: m.EVIDENCIA_ID,
    evidenceStatus: m.EVIDENCIA_STATUS,
    evidenceProvider: m.EVIDENCIA_PROVIDER,
    evidenceObjectKey: m.EVIDENCIA_OBJECT_KEY,
    evidenceOriginalName: m.EVIDENCIA_NOME_ORIGINAL,
    evidenceMime: m.EVIDENCIA_MIME,
    evidenceBytes: m.EVIDENCIA_BYTES,
    evidenceRegisteredAt: m.EVIDENCIA_REGISTRADA_EM,
    evidencesJson: m.EVIDENCIAS_JSON,
    restartAt: m.REINICIO_PREVISTO
  };
}


function groupEventsByProtocol_(events) {
  const out = {};
  events.forEach(e => {
    if (!out[e.protocol]) out[e.protocol] = [];
    out[e.protocol].push(e);
  });
  Object.keys(out).forEach(p => out[p].sort((a, b) => a.eventAtMs - b.eventAtMs));
  return out;
}


function summarizeEventRef_(event, ss) {
  if (!event) return null;
  return {
    id: String(event.id || ''),
    type: String(event.eventType || ''),
    stage: Number(event.stage || 0),
    base: String(event.base || ''),
    at: event.eventAt instanceof Date ? formatDateTime_(event.eventAt, ss) : '',
    atMs: event.eventAt instanceof Date ? event.eventAt.getTime() : 0,
    operator: String(event.operator || ''),
    notes: String(event.notes || ''),
    source: String(event.source || ''),
    statusFrom: String(event.previousStatus || ''),
    statusTo: String(event.newStatus || ''),
    evidence: (event.evidences || []).length ? publicEvidenceSummary_(event.evidences) : null
  };
}


// Retomada segura após PERNOITE ou PARADO manual.
// Usa o status anterior registrado no evento da pausa; nunca deduz D1/D2/D3
// a partir apenas do número da última etapa. PARADO por transbordo NÃO é
// uma pausa manual e exige o fluxo próprio de conclusão do transbordo.
function retornoPausa_(status, events, count) {
  const pausa = normalizeStatusKey_(status);
  if (pausa !== 'PERNOITE' && pausa !== 'PARADO') return null;
  const ordered = (events || []).slice().sort((a,b) => (b.recordedAt?.getTime?.() || b.eventAtMs || 0) - (a.recordedAt?.getTime?.() || a.eventAtMs || 0));
  const newestStatusEvent = ordered.find(e => e.newStatus && !['ALOCACAO_FROTA','DESFAZER_ALOCACAO_FROTA'].includes(e.eventType));
  if (newestStatusEvent && normalizeStatusKey_(newestStatusEvent.newStatus) !== pausa) return null;
  const entry = pausa === 'PARADO'
    ? (newestStatusEvent?.eventType === 'ALTERACAO_STATUS' ? newestStatusEvent : null)
    : ordered.find(e => normalizeStatusKey_(e.newStatus) === 'PERNOITE' && normalizeStatusKey_(e.previousStatus) !== 'PERNOITE');
  if (!entry || normalizeStatusKey_(entry.newStatus) !== pausa) return null;
  const previous = normalizeStatusDisplay_(entry.previousStatus);
  const key = normalizeStatusKey_(previous);
  const stage = inferStageFromStatus_(previous);
  if (!stage || stage > count || stage < 1 || !/^(EM ANDAMENTO D\d+|NO DESTINO \d+|POSTO FISCAL D\d+)$/.test(key)) return null;
  return {status:previous,stage};
}

// Compatibilidade com o teste e as integrações anteriores da v1.9.7.
function retornoPernoite_(status, events, count) {
  if (normalizeStatusKey_(status) !== 'PERNOITE') return null;
  return retornoPausa_(status, events, count);
}

function ordemEtapaOperacional_(status) {
  const key = normalizeStatusKey_(status);
  const stage = inferStageFromStatus_(status);
  if (!stage) return 0;
  if (/^NO DESTINO \d+$/.test(key)) return stage * 3 + 1;
  if (/^(EM ANDAMENTO|POSTO FISCAL) D\d+$/.test(key)) return stage * 3;
  return 0;
}

function alertaRetrocessoStatus_(newStatus, currentStatus, events, count) {
  const resumed = retornoPausa_(currentStatus,events,count);
  const current = resumed?.status || currentStatus;
  const latest = (events||[]).slice().reverse().find(e => ordemEtapaOperacional_(e.newStatus));
  const reference = ordemEtapaOperacional_(current) ? current : (latest?.newStatus || current);
  const before = ordemEtapaOperacional_(reference);
  const after = ordemEtapaOperacional_(newStatus);
  if (!before || !after || after >= before) return '';
  return `Atenção: esta viagem estava em ${reference} e você selecionou ${newStatus}. Isso pode fazer o robô calcular a distância para a base errada. Confirme somente se a etapa anterior está realmente correta.`;
}

function enrichTrip_(trip, events) {
  const ss = getSpreadsheet_();
  const destCount = trip.destinations.filter(Boolean).length;
  const stage = inferStageFromStatus_(trip.status) || operationalStageFromEvents_(events);
  const currentBase = stage > 0 ? trip.destinations[stage - 1] || '' : '';
  const timeline = [];
  const retorno = retornoPausa_(trip.status,events,destCount);
  const restartAt = latestPernoiteRestart_(trip.protocol, trip.status, events);
  const statusReferencia = retorno?.status || trip.status;

  for (let i = 1; i <= destCount; i++) {
    const arrival = firstEvent_(events, 'CHEGADA_DESTINO', i);
    const departure = firstEvent_(events, 'SAIDA_DESTINO', i) || (i === destCount ? firstEvent_(events, 'FINALIZAR', i) : null);
    timeline.push({
      stage: i,
      base: trip.destinations[i - 1],
      address: (trip.baseMetadata && trip.baseMetadata[i - 1] && trip.baseMetadata[i - 1].endereco) || (trip.destinationAddresses || [])[i - 1] || '',
      eta: trip.etaDisplays[i - 1] || '',
      arrival: arrival ? formatDateTime_(arrival.eventAt, ss) : '',
      departure: departure ? formatDateTime_(departure.eventAt, ss) : '',
      arrivalEvent: summarizeEventRef_(arrival, ss),
      departureEvent: summarizeEventRef_(departure, ss)
    });
  }

  const originArrival = firstEvent_(events, 'CHEGADA_ORIGEM', 0);
  const start = firstEvent_(events, 'INICIO_ROTA', 1);
  return {
    protocol: trip.protocol,
    cargaDt: trip.cargaDt,
    driver: trip.driver,
    plate: trip.plate,
    tipologia: trip.tipologia || '',
    trailers: [trip.trailer1, trip.trailer2].filter(x => x && x !== '-'),
    service: trip.service,
    origin: trip.origin,
    originAddress: (trip.originMetadata && trip.originMetadata.endereco) || trip.enderecoOrigem || '',
    routeBases: [{
      name: trip.origin || '',
      address: (trip.originMetadata && trip.originMetadata.endereco) || trip.enderecoOrigem || ''
    }].concat((trip.destinations || []).filter(Boolean).map((name, idx) => ({
      name,
      address: (trip.baseMetadata && trip.baseMetadata[idx] && trip.baseMetadata[idx].endereco) || (trip.destinationAddresses || [])[idx] || ''
    }))),
    status: trip.status,
    reinicioPrevisto: restartAt ? formatDateTime_(restartAt, ss) : '',
    reinicioPrevistoInput: restartAt ? Utilities.formatDate(restartAt, ss.getSpreadsheetTimeZone(), "yyyy-MM-dd'T'HH:mm") : '',
    stage,
    currentBase,
    destinationsCount: destCount,
    originArrivalTime: originArrival ? formatDateTime_(originArrival.eventAt, ss) : '',
    startTime: start ? formatDateTime_(start.eventAt, ss) : '',
    originArrivalEvent: summarizeEventRef_(originArrival, ss),
    startEvent: summarizeEventRef_(start, ss),
    timeline,
    actions: buildActions_(trip.status, stage, destCount, retorno),
    previousOperationalStatus: statusReferencia,
    allowedStatuses: allowedStatusesForTrip_(trip),
    canUndo: events.length > 0,
    history: events.filter(e => !['ALOCACAO_FROTA','DESFAZER_ALOCACAO_FROTA','CANCELAR'].includes(e.eventType)).map(e => summarizeEventRef_(e, ss)),
    lastEvent: events.length ? {
      id: events[events.length - 1].id,
      type: events[events.length - 1].eventType,
      at: formatDateTime_(events[events.length - 1].eventAt, ss),
      notes: events[events.length - 1].notes || '',
      operator: events[events.length - 1].operator || '',
      evidence: (events[events.length - 1].evidences || []).length ? publicEvidenceSummary_(events[events.length - 1].evidences) : null
    } : null
  };
}

function buildActions_(status, stage, destinationCount, retorno = null) {
  const s = normalizeStatusKey_(status);
  const out = [];
  if ((s === 'PERNOITE' || s === 'PARADO') && retorno) {
    out.push({type:s === 'PERNOITE' ? 'RETOMAR_PERNOITE' : 'RETOMAR_PARADO',
      stage:retorno.stage,label:`Retomar ${retorno.status}`,primary:true});
  } else if (s === 'NA ORIGEM') {
    out.push({ type: 'INICIO_ROTA', stage: 1, label: 'Saída origem', primary: true });
  } else if (/^EM ANDAMENTO D\d+$/.test(s)) {
    out.push({ type: 'CHEGADA_DESTINO', stage, label: `Chegada D${stage}`, primary: true });
    out.push({ type: 'POSTO_FISCAL', stage, label: 'Posto fiscal' });
  } else if (/^POSTO FISCAL(?: D\d+)?$/.test(s) && stage > 0) {
    out.push({ type: 'LIBERADO_POSTO_FISCAL', stage, label: 'Liberado do posto', primary: true });
  } else if (/^NO DESTINO \d+$/.test(s)) {
    if (stage < destinationCount) out.push({ type: 'SAIDA_DESTINO', stage, label: `Saída D${stage}`, primary: true });
    else out.push({ type: 'FINALIZAR', stage, label: 'Finalizar viagem', primary: true });
  }
  out.push({ type: 'CANCELAR', stage, label: 'Cancelar', danger: true });
  return out;
}

function validateEvent_(type, status, stage, destCount, notes) {
  const s = normalizeStatusKey_(status);
  const requireStage = ['CHEGADA_DESTINO', 'SAIDA_DESTINO', 'POSTO_FISCAL', 'LIBERADO_POSTO_FISCAL'];
  if (requireStage.includes(type) && (!stage || stage < 1 || stage > destCount)) {
    throw new Error('Etapa de destino inválida para este evento.');
  }
  if (type === 'CHEGADA_ORIGEM' && !(isProgrammedStatus_(status) || !s)) throw new Error('A chegada na origem só pode ser registrada quando a rota estiver programada.');
  if (type === 'INICIO_ROTA' && s !== 'NA ORIGEM') throw new Error('A saída da origem só pode ser registrada quando o status estiver NA ORIGEM.');
  if (type === 'CHEGADA_DESTINO' && s !== `EM ANDAMENTO D${stage}`) throw new Error(`Status esperado: EM ANDAMENTO D${stage}.`);
  if (type === 'SAIDA_DESTINO' && s !== `NO DESTINO ${stage}`) throw new Error(`Status esperado: NO DESTINO ${stage}.`);
  if (type === 'POSTO_FISCAL' && s !== `EM ANDAMENTO D${stage}`) throw new Error(`Posto fiscal só pode ser registrado em EM ANDAMENTO D${stage}.`);
  if (
    type === 'LIBERADO_POSTO_FISCAL' &&
    s !== `POSTO FISCAL D${stage}` &&
    s !== 'POSTO FISCAL'
  ) throw new Error(`Status esperado: POSTO FISCAL D${stage}.`);
  if (type === 'RETOMAR_PERNOITE' && s !== 'PERNOITE') throw new Error('A retomada só pode ocorrer quando a viagem estiver em PERNOITE.');
  if (type === 'RETOMAR_PARADO' && s !== 'PARADO') throw new Error('A retomada só pode ocorrer quando a viagem estiver PARADO.');
  if (type === 'FINALIZAR' && !/^NO DESTINO \d+$/.test(s)) throw new Error('A viagem deve estar no último destino para ser finalizada.');
  if (type === 'CANCELAR' && !notes) throw new Error('Informe o motivo do cancelamento.');
}

function statusAfterEvent_(type, stage, destCount) {
  switch (type) {
    case 'CHEGADA_ORIGEM': return 'NA ORIGEM';
    case 'INICIO_ROTA': return 'EM ANDAMENTO D1';
    case 'CHEGADA_DESTINO': return `NO DESTINO ${stage}`;
    case 'POSTO_FISCAL': return `POSTO FISCAL D${stage}`;
    case 'LIBERADO_POSTO_FISCAL': return `EM ANDAMENTO D${stage}`;
    case 'SAIDA_DESTINO': return stage >= destCount ? PETLOVE_CFG.FINAL_STATUS : `EM ANDAMENTO D${stage + 1}`;
    case 'FINALIZAR': return PETLOVE_CFG.FINAL_STATUS;
    case 'CANCELAR': return PETLOVE_CFG.CANCEL_STATUS;
    default: throw new Error(`Tipo de evento não reconhecido: ${type}`);
  }
}

function baseForEvent_(trip, type, stage) {
  if (type === 'CHEGADA_ORIGEM' || type === 'INICIO_ROTA') return trip.origin || 'Origem';
  if (stage > 0) return trip.destinations[stage - 1] || `Destino ${stage}`;
  return '';
}

function firstEvent_(events, type, stage) {
  return events.find(e => e.eventType === type && Number(e.stage) === Number(stage)) || null;
}

function firstEventAfter_(events, type, stage, afterMs) {
  return events.find(e => e.eventType === type && Number(e.stage) === Number(stage) && e.eventAtMs >= afterMs) || null;
}

function addStat_(map, key, minutes) {
  if (!isFinite(minutes) || minutes < 0) return;
  if (!map[key]) map[key] = [];
  map[key].push(minutes);
}

function statMapToArray_(map, limit) {
  return Object.keys(map)
    .map(key => ({ label: key, averageMinutes: round1_(avg_(map[key])), samples: map[key].length }))
    .sort((a, b) => b.samples - a.samples || b.averageMinutes - a.averageMinutes)
    .slice(0, limit || 10);
}

function ranking_(map, limit) {
  return Object.keys(map)
    .map(k => ({ label: k, count: map[k] }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit || 10);
}

function statusBucket_(status) {
  const s = normalizeStatusKey_(status);
  if (s.startsWith('EM ANDAMENTO')) return 'Em andamento';
  if (s.startsWith('NO DESTINO')) return 'No destino';
  if (s.startsWith('POSTO FISCAL')) return 'Posto fiscal';
  if (s === 'NA ORIGEM') return 'Na origem';
  if (s === 'AG DESCARGA') return 'Ag descarga';
  if (s === 'PERNOITE') return 'Pernoite';
  if (s === 'PERMITE') return 'Permite';
  if (s === 'PARADO') return 'Parado';
  if (s === 'AG APRESENTACAO' || s === 'AG. APRESENTACAO') return 'Ag. apresentação';
  if (s === 'FINALIZADO') return 'Finalizado';
  if (s === 'CANCELADO') return 'Cancelado';
  if (!s || s === 'AG PROGRAMACAO' || s === 'AG. PROGRAMACAO') return 'Programada';
  return 'Outro';
}

function normalizeHeader_(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[º°]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function getHeaderMap_(sheet, rowNumber) {
  const headers = sheet.getRange(rowNumber, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  const map = {};
  headers.forEach((h, i) => { if (String(h || '').trim()) map[normalizeHeader_(h)] = i; });
  return map;
}

function normalizeStatusKey_(v) {
  return normalizeHeader_(v).replace(/\s+D\s*(\d+)/g, ' D$1');
}

function normalizeStatusDisplay_(v) {
  const key = normalizeStatusKey_(v);
  if (!key) return '';
  if (key === 'AG PROGRAMACAO' || key === 'AG. PROGRAMACAO') return PETLOVE_CFG.PROGRAMMED_STATUS;
  if (key === 'FINALIZADO') return PETLOVE_CFG.FINAL_STATUS;
  if (key === 'CANCELADO') return PETLOVE_CFG.CANCEL_STATUS;
  let m = key.match(/^EM ANDAMENTO D(\d+)$/);
  if (m) return `EM ANDAMENTO D${m[1]}`;

  // Na planilha externa, D1 é gravado simplesmente como "No destino".
  if (key === 'NO DESTINO') return 'NO DESTINO 1';
  m = key.match(/^NO DESTINO (\d+)$/);
  if (m) return `NO DESTINO ${m[1]}`;

  m = key.match(/^POSTO FISCAL D(\d+)$/);
  if (m) return `POSTO FISCAL D${m[1]}`;
  if (key === 'POSTO FISCAL') return 'POSTO FISCAL';

  const auxiliaryDisplay = {
    'NA ORIGEM': 'NA ORIGEM',
    'AG DESCARGA': 'AG DESCARGA',
    'PERNOITE': 'PERNOITE',
    'PERMITE': 'PERMITE',
    'PARADO': 'PARADO',
    'AG APRESENTACAO': 'AG. APRESENTAÇÃO',
    'AG. APRESENTACAO': 'AG. APRESENTAÇÃO'
  };
  if (auxiliaryDisplay[key]) return auxiliaryDisplay[key];

  return String(v || '').trim();
}

function isActiveStatus_(status) {
  const s = normalizeStatusKey_(status);
  if (PETLOVE_CFG.ACTIVE_PREFIXES.some(p => s.startsWith(p))) return true;
  return PETLOVE_CFG.ACTIVE_EXACT.includes(s);
}

function isProgrammedStatus_(status) {
  const s = normalizeStatusKey_(status);
  return !s || s === 'AG PROGRAMACAO' || s === 'AG. PROGRAMACAO';
}

function inferStageFromStatus_(status) {
  const s = normalizeStatusKey_(status);
  const m = s.match(/(?:D|DESTINO\s*)(\d+)$/);
  return m ? Number(m[1]) : 0;
}

function evidenceCapabilities_() {
  const cfg = r2Config_(false);
  return { enabled: cfg.ready === true };
}

function r2Config_(required) {
  const props = PropertiesService.getScriptProperties();
  const cfg = {
    accountId: String(props.getProperty('PETLOVE_R2_ACCOUNT_ID') || '').trim(),
    accessKeyId: String(props.getProperty('PETLOVE_R2_ACCESS_KEY_ID') || '').trim(),
    secretAccessKey: String(props.getProperty('PETLOVE_R2_SECRET_ACCESS_KEY') || '').trim(),
    bucket: String(props.getProperty('PETLOVE_R2_BUCKET') || '').trim(),
    prefix: String(props.getProperty('PETLOVE_R2_PREFIX') || R2_POLICY.DEFAULT_PREFIX).trim().replace(/^\/+|\/+$/g, '')
  };
  const missing = [];
  if (!cfg.accountId) missing.push('PETLOVE_R2_ACCOUNT_ID');
  if (!cfg.accessKeyId) missing.push('PETLOVE_R2_ACCESS_KEY_ID');
  if (!cfg.secretAccessKey) missing.push('PETLOVE_R2_SECRET_ACCESS_KEY');
  if (!cfg.bucket) missing.push('PETLOVE_R2_BUCKET');
  cfg.missing = missing;
  cfg.ready = missing.length === 0;
  if (required && !cfg.ready) {
    throw new Error(`Cloudflare R2 não configurado. Faltam Script Properties: ${missing.join(', ')}.`);
  }
  if (cfg.bucket && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(cfg.bucket)) {
    throw new Error('PETLOVE_R2_BUCKET possui formato inválido. Use o nome exato do bucket R2.');
  }
  return cfg;
}

function evidenceStats_(events) {
  let activeBytes = 0;
  let activeCount = 0;
  (events || []).forEach(e => {
    const list = (e && e.evidences && e.evidences.length)
      ? e.evidences
      : (e && e.evidence ? [e.evidence] : []);
    list.forEach(ev => {
      if (!ev || normalizeStatusKey_(ev.status) !== 'ATIVA') return;
      activeBytes += Math.max(0, Number(ev.bytes || 0));
      activeCount += 1;
    });
  });
  return { activeBytes, activeCount };
}

function evidenceStatsFromSheet_() {
  try {
    const ss = getSpreadsheet_();
    const sheet = ensureEventsSheet_(ss);
    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { activeBytes: 0, activeCount: 0 };
    const idx = eventIndex_();
    const rows = sheet.getRange(2, 1, lastRow - 1, EVENT_HEADERS.length).getValues();
    let activeBytes = 0;
    let activeCount = 0;
    rows.forEach(row => {
      evidenceListFromRow_(row, idx).forEach(ev => {
        if (normalizeStatusKey_(ev.status) !== 'ATIVA') return;
        activeBytes += Math.max(0, Number(ev.bytes || 0));
        activeCount += 1;
      });
    });
    return { activeBytes, activeCount };
  } catch (_) {
    return { activeBytes: 0, activeCount: 0 };
  }
}

function evidenceRowValues_(evidence) {
  if (!evidence) return ['', '', '', '', '', '', '', ''];
  return [
    evidence.id,
    evidence.status,
    evidence.provider,
    evidence.objectKey,
    evidence.originalName,
    evidence.mime,
    evidence.bytes,
    evidence.registeredAt
  ];
}

function publicEvidenceMeta_(evidence) {
  if (!evidence) return null;
  // O navegador só precisa saber se existe evidência ativa e qual evento a possui.
  // Não devolvemos objetos Date nem metadados internos de armazenamento.
  return {
    id: String(evidence.id || ''),
    status: String(evidence.status || '')
  };
}

function publicEvidenceSummary_(evidences) {
  const list = (evidences || []).filter(Boolean).slice(0, R2_POLICY.MAX_EVIDENCES_PER_EVENT);
  if (!list.length) return null;
  return {
    id: String(list[0].id || ''),
    status: String(list[0].status || ''),
    count: list.length,
    items: list.map(publicEvidenceMeta_)
  };
}

function evidencePayloadList_(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  const selected = list.filter(item => {
    if (!item) return false;
    return !!(
      String(item.name || item.originalName || '').trim() ||
      String(item.mime || '').trim() ||
      String(item.dataBase64 || '').trim() ||
      Number(item.bytes || 0) > 0
    );
  });
  if (selected.length > R2_POLICY.MAX_EVIDENCES_PER_EVENT) {
    throw new Error(`É permitido anexar no máximo ${R2_POLICY.MAX_EVIDENCES_PER_EVENT} evidências por ocorrência.`);
  }
  return selected;
}

function storeEvidenceList_(value, context) {
  const list = evidencePayloadList_(value);
  if (!list.length) return [];
  const stored = [];
  stored.reservation=reserveEvidenceBatch_(list);
  context={...(context||{}),reservation:stored.reservation};
  try {
    list.forEach(item => {
      const ev = storeEvidenceIfPresent_(item, context);
      if (ev) stored.push(ev);
    });
    return stored;
  } catch (err) {
    safeDeleteStoredEvidenceList_(stored, 'rollback de múltiplas evidências');
    throw err;
  }
}

function safeDeleteStoredEvidenceList_(list, reason) {
  (list || []).forEach(ev => safeDeleteStoredEvidence_(ev, reason));
  finishEvidenceReservation_(list,false);
}

function withEvidenceBudget_(callback) {
  const lock=LockService.getUserLock();lock.waitLock(10000);
  try{const props=PropertiesService.getScriptProperties();let budget;
    try{budget=JSON.parse(props.getProperty('petlove.evidence.budget')||'null');}catch(_){}
    budget=budget||{usedBytes:0,reservations:{}};budget.reservations=budget.reservations||{};
    const result=callback(budget);props.setProperty('petlove.evidence.budget',JSON.stringify(budget));return result;
  }finally{lock.releaseLock();}
}
function reserveEvidenceBatch_(list) {
  const props=PropertiesService.getScriptProperties();
  const initial=props.getProperty('petlove.evidence.budget')?null:evidenceStatsFromSheet_();
  const pending=props.getProperties();
  const incoming=list.reduce((n,e)=>{if(!['image/jpeg','image/png','image/webp'].includes(String(e.mime||'').trim().toLowerCase()))throw Error('A evidência precisa ser uma imagem JPG, PNG ou WebP.');const bytes=Utilities.base64Decode(String(e.dataBase64||'').replace(/^data:[^;]+;base64,/,''));if(!bytes.length||bytes.length>R2_POLICY.MAX_COMPRESSED_BYTES)throw Error('Imagem vazia ou acima do limite de tamanho.');return n+bytes.length;},0);
  return withEvidenceBudget_(function(b){
    if(initial&&!b.initialized){b.usedBytes=initial.activeBytes;b.initialized=true;}
    const now=Date.now();for(const key of Object.keys(b.reservations))if(b.reservations[key].expiresAt<now)delete b.reservations[key];
    const reserved=Object.values(b.reservations).reduce((n,x)=>n+x.bytes,0);
    let orphanBytes=0;for(const key of Object.keys(pending))if(key.startsWith('petlove.evidence.pending.')){try{const e=JSON.parse(pending[key]);if(!b.reservations[e.reservation])orphanBytes+=Math.max(0,Number(e.bytes)||0);}catch(_){}}
    if(b.usedBytes+reserved+orphanBytes+incoming>R2_POLICY.HARD_LIMIT_BYTES)throw Error('O limite de armazenamento foi atingido. Execute a manutenção de evidências antes de anexar novas fotos.');
    const id=Utilities.getUuid();b.reservations[id]={bytes:incoming,expiresAt:now+15*60000};return id;
  });
}
function finishEvidenceReservation_(list,committed) {
  if(!list||!list.reservation)return;
  const id=list.reservation;
  try{withEvidenceBudget_(b=>{const r=b.reservations[id];if(r&&committed)b.usedBytes+=r.bytes;delete b.reservations[id];});
    list.reservation='';
    if(committed){const props=PropertiesService.getScriptProperties();list.forEach(e=>props.deleteProperty('petlove.evidence.pending.'+e.id));}
  }catch(e){console.warn('EVIDENCE_BUDGET_FINALIZE',String(e.message||e));}
}
function prepareTripEvidence_(payload,eventType,eventAt,operator,eventId) {
  const list=evidencePayloadList_(payload.evidences!=null?payload.evidences:payload.evidence);
  if(!list.length)return {stored:[],revision:String(payload.expectedRevision||payload.revision||'')};
  const began=Date.now(),trip=findMonitorTripBasicByProtocol_(String(payload.protocol||'').trim());
  if(!trip)throw Error('Viagem não encontrada.');assertTripRevision_(trip,payload);
  const revision=tripRevision_(trip),stored=storeEvidenceList_(list,{eventId,protocol:trip.protocol,plate:trip.plate,eventType,eventAt,operator});
  performanceMark_('evidence.upload',began,{count:stored.length});return {stored,revision};
}
function cleanupOrphanEvidence_() {
  const props=PropertiesService.getScriptProperties(),all=props.getProperties(),live=new Set();
  getEventRows_(getSpreadsheet_()).forEach(row=>evidenceListFromRow_(row,eventIndex_()).forEach(e=>{if(e.objectKey)live.add(e.objectKey);}));
  let deleted=0;for(const key of Object.keys(all))if(key.startsWith('petlove.evidence.pending.')){
    let e;try{e=JSON.parse(all[key]);}catch(_){continue;}
    if(live.has(e.objectKey)){props.deleteProperty(key);continue;}
    if(Date.now()-Number(e.at)<60*60000)continue;
    try{r2DeleteObject_(r2Config_(true),e.objectKey);props.deleteProperty(key);deleted++;}catch(err){console.warn('ORPHAN_DELETE',String(err.message||err));}
  }
  return deleted;
}

function evidenceToSerializable_(evidence) {
  if (!evidence) return null;
  return {
    id: String(evidence.id || ''),
    status: String(evidence.status || ''),
    provider: String(evidence.provider || ''),
    objectKey: String(evidence.objectKey || ''),
    originalName: String(evidence.originalName || ''),
    mime: String(evidence.mime || ''),
    bytes: Math.max(0, Number(evidence.bytes || 0)),
    registeredAt: evidence.registeredAt instanceof Date
      ? evidence.registeredAt.toISOString()
      : String(evidence.registeredAt || '')
  };
}

function storedEvidenceListToJson_(list) {
  const clean = (list || [])
    .filter(Boolean)
    .slice(0, R2_POLICY.MAX_EVIDENCES_PER_EVENT)
    .map(evidenceToSerializable_);
  return clean.length ? JSON.stringify(clean) : '';
}

function parseEvidenceJson_(value) {
  const raw = String(value || '').trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, R2_POLICY.MAX_EVIDENCES_PER_EVENT).map(item => {
      const at = item && item.registeredAt ? new Date(item.registeredAt) : null;
      return {
        id: String(item && item.id || ''),
        status: String(item && item.status || ''),
        provider: String(item && item.provider || ''),
        objectKey: String(item && item.objectKey || ''),
        originalName: String(item && item.originalName || ''),
        mime: String(item && item.mime || ''),
        bytes: Math.max(0, Number(item && item.bytes || 0)),
        registeredAt: at && !isNaN(at.getTime()) ? at : null
      };
    }).filter(ev => ev.id || ev.objectKey);
  } catch (_) {
    return [];
  }
}

function evidenceListFromRow_(row, idx) {
  let list = idx.evidencesJson != null ? parseEvidenceJson_(row[idx.evidencesJson]) : [];
  if (!list.length && row[idx.evidenceId]) {
    list = [{
      id: String(row[idx.evidenceId] || ''),
      status: String(row[idx.evidenceStatus] || ''),
      provider: String(row[idx.evidenceProvider] || ''),
      objectKey: String(row[idx.evidenceObjectKey] || ''),
      originalName: String(row[idx.evidenceOriginalName] || ''),
      mime: String(row[idx.evidenceMime] || ''),
      bytes: Math.max(0, Number(row[idx.evidenceBytes] || 0)),
      registeredAt: row[idx.evidenceRegisteredAt] instanceof Date ? row[idx.evidenceRegisteredAt] : null
    }];
  }
  const seen = {};
  return list.filter(ev => {
    const key = String(ev.id || ev.objectKey || '').trim();
    if (!key || seen[key]) return false;
    seen[key] = true;
    return true;
  }).slice(0, R2_POLICY.MAX_EVIDENCES_PER_EVENT);
}

function syncPrimaryEvidenceColumns_(sheet, sheetRow, idx, list) {
  const primary = (list || [])[0] || null;
  const vals = evidenceRowValues_(primary);
  sheet.getRange(sheetRow, idx.evidenceId + 1, 1, 8).setValues([vals]);
}

function storeEvidenceIfPresent_(evidence, context) {
  if (!evidence) return null;
  const hasSelection = !!(
    String(evidence.name || evidence.originalName || '').trim() ||
    String(evidence.mime || '').trim() ||
    String(evidence.dataBase64 || '').trim() ||
    Number(evidence.bytes || 0) > 0
  );
  if (!hasSelection) return null;

  let cfg;
  try {
    cfg = r2Config_(true);
  } catch (err) {
    console.error('EVIDENCE_CONFIG_ERROR', err && err.stack ? err.stack : err);
    throw new Error('O serviço de evidências está temporariamente indisponível.');
  }
  const mime = String(evidence.mime || '').trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) {
    throw new Error('A evidência precisa ser uma imagem JPG, PNG ou WebP.');
  }
  const b64 = String(evidence.dataBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!b64) throw new Error('A evidência não chegou ao servidor. Selecione a foto novamente.');

  let bytes;
  try { bytes = Utilities.base64Decode(b64); }
  catch (_) { throw new Error('A evidência recebida está corrompida ou não é Base64 válido.'); }

  if (!bytes.length) throw new Error('A evidência recebida está vazia.');
  if (bytes.length > R2_POLICY.MAX_COMPRESSED_BYTES) {
    throw new Error('A imagem selecionada é grande demais para ser anexada. Escolha uma imagem menor.');
  }


  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const date = context && context.eventAt instanceof Date ? context.eventAt : new Date();
  const yyyy = Utilities.formatDate(date, 'UTC', 'yyyy');
  const mm = Utilities.formatDate(date, 'UTC', 'MM');
  const protocol = safeObjectPart_(context && context.protocol || 'SEM_PROTOCOLO');
  const id = Utilities.getUuid();
  const prefix = cfg.prefix ? `${cfg.prefix}/` : '';
  const objectKey = `${prefix}${yyyy}/${mm}/${protocol}/${safeObjectPart_(context.eventId)}_${id}.${ext}`;

  const pendingProps=PropertiesService.getScriptProperties(),pendingKey='petlove.evidence.pending.'+id;
  pendingProps.setProperty(pendingKey,JSON.stringify({objectKey,at:Date.now(),bytes:bytes.length,reservation:context&&context.reservation||''}));
  try {
    r2PutObject_(cfg, objectKey, bytes, mime);
  } catch (err) {
    // O marcador permanece para a manutenção resolver uma resposta de upload incerta.
    console.error('EVIDENCE_UPLOAD_ERROR', err && err.stack ? err.stack : err);
    throw new Error('Não foi possível anexar a evidência. Tente novamente.');
  }
  return {
    id,
    status: 'ATIVA',
    provider: R2_POLICY.PROVIDER,
    objectKey,
    originalName: String(evidence.originalName || evidence.name || `evidencia.${ext}`).slice(0, 240),
    mime,
    bytes: bytes.length,
    registeredAt: new Date()
  };
}

function safeObjectPart_(v) {
  const s = String(v || '').trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return (s || 'item').slice(0, 120);
}

function formatBytesServer_(bytes) {
  const n = Math.max(0, Number(bytes || 0));
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function bytesToHex_(bytes) {
  return (bytes || []).map(b => ((b < 0 ? b + 256 : b).toString(16).padStart(2, '0'))).join('');
}

function utf8Bytes_(s) {
  return Utilities.newBlob(String(s), 'text/plain').getBytes();
}

function sha256HexBytes_(bytes) {
  return bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes));
}

function sha256HexString_(s) {
  return sha256HexBytes_(utf8Bytes_(s));
}

function hmacSha256Bytes_(keyBytes, value) {
  return Utilities.computeHmacSha256Signature(utf8Bytes_(value), keyBytes);
}

function awsSigningKey_(secret, dateStamp) {
  const kDate = Utilities.computeHmacSha256Signature(utf8Bytes_(dateStamp), utf8Bytes_(`AWS4${secret}`));
  const kRegion = hmacSha256Bytes_(kDate, 'auto');
  const kService = hmacSha256Bytes_(kRegion, 's3');
  return hmacSha256Bytes_(kService, 'aws4_request');
}

function awsEncode_(v) {
  return encodeURIComponent(String(v))
    .replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function r2CanonicalUri_(objectKey) {
  return '/' + String(objectKey || '').split('/').map(awsEncode_).join('/');
}

function r2Host_(cfg) {
  return `${cfg.bucket}.${cfg.accountId}.r2.cloudflarestorage.com`;
}

function r2AuthorizedRequest_(method, cfg, objectKey, payloadBytes, mime) {
  const now = new Date();
  const amzDate = Utilities.formatDate(now, 'UTC', "yyyyMMdd'T'HHmmss'Z'");
  const dateStamp = Utilities.formatDate(now, 'UTC', 'yyyyMMdd');
  const host = r2Host_(cfg);
  const uri = r2CanonicalUri_(objectKey);
  const payload = payloadBytes || [];
  const payloadHash = sha256HexBytes_(payload);
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = `${method}\n${uri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256HexString_(canonicalRequest)}`;
  const signature = bytesToHex_(hmacSha256Bytes_(awsSigningKey_(cfg.secretAccessKey, dateStamp), stringToSign));
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const url = `https://${host}${uri}`;
  const options = {
    method: method.toLowerCase(),
    muteHttpExceptions: true,
    headers: {
      Authorization: authorization,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate
    }
  };
  if (mime) options.contentType = mime;
  if (payload.length) options.payload = payload;
  return { url, options };
}

function r2PutObject_(cfg, objectKey, bytes, mime) {
  const req = r2AuthorizedRequest_('PUT', cfg, objectKey, bytes, mime || 'application/octet-stream');
  const res = UrlFetchApp.fetch(req.url, req.options);
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error(`Cloudflare R2 recusou o upload (HTTP ${code}): ${String(res.getContentText() || '').slice(0, 300)}`);
  }
  return true;
}

function r2DeleteObject_(cfg, objectKey) {
  const req = r2AuthorizedRequest_('DELETE', cfg, objectKey, [], 'application/octet-stream');
  const res = UrlFetchApp.fetch(req.url, req.options);
  const code = res.getResponseCode();
  if (code === 404 || (code >= 200 && code < 300)) return true;
  throw new Error(`Cloudflare R2 recusou a exclusão (HTTP ${code}): ${String(res.getContentText() || '').slice(0, 300)}`);
}

function r2PresignedGetUrl_(cfg, objectKey, expiresSeconds) {
  const now = new Date();
  const amzDate = Utilities.formatDate(now, 'UTC', "yyyyMMdd'T'HHmmss'Z'");
  const dateStamp = Utilities.formatDate(now, 'UTC', 'yyyyMMdd');
  const host = r2Host_(cfg);
  const uri = r2CanonicalUri_(objectKey);
  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const expires = Math.max(1, Math.min(604800, Number(expiresSeconds || R2_POLICY.VIEW_URL_EXPIRES_SECONDS)));
  const params = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
    'X-Amz-Credential': `${cfg.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host'
  };
  const canonicalQuery = Object.keys(params).sort().map(k => `${awsEncode_(k)}=${awsEncode_(params[k])}`).join('&');
  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = `GET\n${uri}\n${canonicalQuery}\n${canonicalHeaders}\nhost\nUNSIGNED-PAYLOAD`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${sha256HexString_(canonicalRequest)}`;
  const signature = bytesToHex_(hmacSha256Bytes_(awsSigningKey_(cfg.secretAccessKey, dateStamp), stringToSign));
  return `https://${host}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}


function r2GetObjectBytes_(cfg, objectKey) {
  const url = r2PresignedGetUrl_(cfg, objectKey, 90);
  const res = UrlFetchApp.fetch(url, {
    method: 'get',
    muteHttpExceptions: true,
    followRedirects: true
  });
  const code = Number(res.getResponseCode() || 0);
  if (code < 200 || code >= 300) {
    throw new Error(`Falha ao recuperar evidência (HTTP ${code}).`);
  }
  return res.getBlob().getBytes();
}


function fiscalAlertKindFromRow_(r,idx,destinationCount) {
  const type=String(r[idx.eventType]||'').trim().toUpperCase();
  const source=String(r[idx.source]||'').trim().toUpperCase();
  if(source==='DASHBOARD'&&(type==='POSTO_FISCAL'||type==='FINALIZAR'))return type;
  if(type==='CHEGADA_DESTINO'&&(source==='DASHBOARD'||source.indexOf('APROVACAO_HUMANA:')===0)){
    const stage=Number(r[idx.stage]||0);
    return stage>0&&stage<destinationCount?'CHEGADA_DESTINO':'';
  }
  if(type==='ALTERACAO_STATUS'&&source==='DASHBOARD_MANUAL'&&
      /^POSTO FISCAL(?: D\d+)?$/.test(normalizeStatusKey_(r[idx.newStatus])))return 'POSTO_FISCAL';
  return '';
}

// API incremental de ocorrências fiscais, sem leitura integral do histórico.
// O robô usa REGISTRADO_EM (momento de gravação), nunca DATA_HORA_EVENTO,
// que pode ser retroativa. Não expõe fotografias na listagem.
function getRobotFiscalAlerts_(p) {
  const sheet = getSpreadsheet_().getSheetByName(PETLOVE_CFG.EVENTS_SHEET);
  if (!sheet) return { ok:false, error:'events_sheet_missing' };
  const lastRow = sheet.getLastRow();
  if (String(p.baseline || '') === '1') {
    let cursor = Math.max(1,lastRow);
    // Nos primeiros minutos do expediente, não perder uma ocorrência feita
    // entre 07:00 e a criação da primeira baseline do dia.
    const replayFromMs = Date.parse(String(p.replayFrom || ''));
    if (Number.isFinite(replayFromMs) && replayFromMs <= Date.now() &&
        Date.now()-replayFromMs <= 5*60*1000 && lastRow >= 2) {
      const count = Math.min(300,lastRow-1);
      const start = lastRow-count+1;
      const idx = eventIndex_();
      const rows = sheet.getRange(start,1,count,EVENT_HEADERS.length).getValues();
      rows.forEach((r,i) => {
        const at = r[idx.recordedAt];
        if (at instanceof Date && at.getTime() >= replayFromMs) {
          cursor = Math.min(cursor,start+i-1);
        }
      });
    }
    return { ok:true, cursor, data:[], hasMore:false, baseline:true };
  }
  const afterRow = Math.max(1, Math.floor(Number(p.afterRow) || 1));
  const limit = Math.min(200, Math.max(1, Math.floor(Number(p.limit) || 200)));
  if (afterRow >= lastRow) return { ok:true, cursor:lastRow, data:[], hasMore:false };
  const count = Math.min(limit, lastRow-afterRow);
  const rows = sheet.getRange(afterRow+1, 1, count, EVENT_HEADERS.length).getValues();
  const idx = eventIndex_();
  const data = [];
  const destinationCounts = {};
  rows.forEach((r,i) => {
    if (!isEventValidValue_(r[idx.valid])) return;
    const rawType=String(r[idx.eventType]||'').trim().toUpperCase();
    const protocol=String(r[idx.protocol]||'').trim();
    const source=String(r[idx.source]||'').trim().toUpperCase();
    if(rawType==='CHEGADA_DESTINO'&&(source==='DASHBOARD'||source.indexOf('APROVACAO_HUMANA:')===0)&&
        !Object.prototype.hasOwnProperty.call(destinationCounts,protocol)){
      const trip=findMonitorTripBasicByProtocol_(protocol);
      destinationCounts[protocol]=trip&&Array.isArray(trip.destinations)?trip.destinations.filter(Boolean).length:0;
    }
    const type=fiscalAlertKindFromRow_(r,idx,destinationCounts[protocol]||0);
    if(!type)return;
    const recordedAt = r[idx.recordedAt];
    if (!(recordedAt instanceof Date) || isNaN(recordedAt.getTime())) return;
    const evidences = evidenceListFromRow_(r,idx);
    data.push({
      row:afterRow+1+i,
      id:String(r[idx.id]||'').trim(),
      protocol,
      plate:String(r[idx.plate]||'').trim(),
      driver:String(r[idx.driver]||'').trim(),
      eventType:type,
      stage:Number(r[idx.stage]||0),
      base:String(r[idx.base]||'').trim(),
      notes:String(r[idx.notes]||'').trim().slice(0,1000),
      operator:String(r[idx.operator]||'').trim(),
      recordedAt:recordedAt.toISOString(),
      eventAt:r[idx.eventAt] instanceof Date ? r[idx.eventAt].toISOString() : '',
      hasEvidence:evidences.some(e => normalizeStatusKey_(e.status)==='ATIVA' && !!e.objectKey)
    });
  });
  return { ok:true, cursor:afterRow+count, data, hasMore:afterRow+count < lastRow };
}

// Busca estritamente a PRIMEIRA foto ativa de um evento fiscal pelo ID+linha.
// Não depende de o protocolo continuar ativo em MONITORAMENTO: FINALIZAR
// já remove a rota da consulta normal de viagens.
function getRobotFiscalEvidence_(p) {
  const rowNum = Math.floor(Number(p.row) || 0);
  const eventId = String(p.eventId || '').trim();
  const sheet = getSpreadsheet_().getSheetByName(PETLOVE_CFG.EVENTS_SHEET);
  if (!sheet) return { ok:false, error:'events_sheet_missing' };
  if (!eventId || rowNum < 2 || rowNum > sheet.getLastRow())
    return { ok:false, error:'invalid_fiscal_event' };
  const row = sheet.getRange(rowNum, 1, 1, EVENT_HEADERS.length).getValues()[0];
  const idx = eventIndex_();
  if (String(row[idx.id]||'').trim() !== eventId || !isEventValidValue_(row[idx.valid]))
    return { ok:false, error:'fiscal_event_changed' };
  if (!fiscalAlertKindFromRow_(row,idx,Number.POSITIVE_INFINITY))
    return { ok:false, error:'not_fiscal_event' };
  const first = evidenceListFromRow_(row,idx).find(e =>
    normalizeStatusKey_(e.status)==='ATIVA' && e.objectKey);
  if (!first) return { ok:true, found:false, reason:'no_active_evidence' };
  const cfg = r2Config_(true);
  const bytes = r2GetObjectBytes_(cfg,first.objectKey);
  return {
    ok:true, found:true,
    eventId, evidenceId:String(first.id||''),
    name:String(first.originalName||'evidencia.jpg'),
    mime:String(first.mime||'image/jpeg'),
    bytes:bytes.length,
    dataBase64:Utilities.base64Encode(bytes)
  };
}

function getRobotEvidence_(p) {
  const protocol = String(p.protocol || '').trim();
  const requestedStatus = normalizeStatusDisplay_(String(p.status || '').trim());
  if (!protocol) return { ok: false, error: 'protocol_required' };

  const trip = findMonitorTripByProtocol_(protocol);
  if (!trip) return { ok: true, found: false, reason: 'trip_not_found' };

  const currentStatus = normalizeStatusDisplay_(trip.status);
  if (requestedStatus && normalizeStatusKey_(requestedStatus) !== normalizeStatusKey_(currentStatus)) {
    return {
      ok: true,
      found: false,
      reason: 'status_changed',
      currentStatus
    };
  }

  const requestedStatusEventId = String(p.statusEventId || '').trim();
  const lastEventId = String(p.lastEventId || '').trim();
  const sentEvidenceIds = new Set(
    String(p.sentEvidenceIds || '')
      .split(',')
      .map(x => x.trim())
      .filter(Boolean)
  );

  if (!requestedStatusEventId) {
    return { ok: true, found: false, reason: 'no_status_event', currentStatus };
  }

  let events = getEvents_(getSpreadsheet_())
    .filter(e => e.protocol === protocol)
    .filter(e => (e.evidences || []).some(ev =>
      normalizeStatusKey_(ev.status) === 'ATIVA' && ev.objectKey
    ))
    .filter(e => normalizeStatusKey_(e.newStatus) === normalizeStatusKey_(currentStatus));

  events = events.filter(e => String(e.id || '') === requestedStatusEventId);
  events.sort((a, b) => (b.eventAtMs || 0) - (a.eventAtMs || 0));
  const event = events[0] || null;
  if (!event) return { ok: true, found: false, currentStatus };

  // Compatibilidade com robôs antigos: se nenhum ID individual foi enviado,
  // lastEventId continua impedindo repetir a primeira foto do mesmo evento.
  if (!sentEvidenceIds.size && lastEventId && String(event.id || '') === lastEventId) {
    return { ok: true, found: false, reason: 'already_sent', currentStatus };
  }

  const active = (event.evidences || []).filter(ev =>
    normalizeStatusKey_(ev.status) === 'ATIVA' && ev.objectKey
  );

  const evidence = active.find(ev => !sentEvidenceIds.has(String(ev.id || '').trim()));
  if (!evidence) {
    return {
      ok: true,
      found: false,
      reason: sentEvidenceIds.size ? 'all_evidences_already_sent' : 'no_active_evidence',
      currentStatus
    };
  }

  const cfg = r2Config_(true);
  const bytes = r2GetObjectBytes_(cfg, evidence.objectKey);
  return {
    ok: true,
    found: true,
    currentStatus,
    eventId: event.id,
    evidenceId: String(evidence.id || ''),
    evidenceCount: active.length,
    remainingEvidenceCount: Math.max(0, active.filter(ev => !sentEvidenceIds.has(String(ev.id || '').trim())).length - 1),
    eventType: event.eventType,
    stage: Number(event.stage || 0),
    eventAt: event.eventAt instanceof Date ? event.eventAt.toISOString() : '',
    name: evidence.originalName || 'evidencia.jpg',
    mime: evidence.mime || 'image/jpeg',
    bytes: bytes.length,
    dataBase64: Utilities.base64Encode(bytes)
  };
}

function validarR2() {
  assertAdminContext_();
  const cfg = r2Config_(true);
  const key = `${cfg.prefix ? cfg.prefix + '/' : ''}_health/${Utilities.getUuid()}.txt`;
  const bytes = utf8Bytes_(`petlove-r2-ok ${new Date().toISOString()}`);
  r2PutObject_(cfg, key, bytes, 'text/plain');
  try { r2DeleteObject_(cfg, key); }
  catch (e) { throw new Error(`Upload de teste funcionou, mas a exclusão falhou: ${e.message || e}`); }
  return { ok: true, message: 'Serviço de evidências validado com sucesso.' };
}

function getEvidenceViewUrl(payload) {
  payload = payload || {};
  const eventId = String(payload.eventId || '').trim();
  const evidenceId = String(payload.evidenceId || '').trim();
  if (!eventId) throw new Error('Evento de evidência não informado.');

  const ss = getSpreadsheet_();
  const sheet = ensureEventsSheet_(ss);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) throw new Error('Evento não encontrado.');

  const values = sheet.getRange(2, 1, lastRow - 1, EVENT_HEADERS.length).getValues();
  const idx = eventIndex_();
  const row = values.find(r => String(r[idx.id] || '').trim() === eventId);
  if (!row) throw new Error('Evento não encontrado.');

  const list = evidenceListFromRow_(row, idx);
  const evidence = evidenceId
    ? list.find(ev => String(ev.id || '') === evidenceId)
    : list.find(ev => normalizeStatusKey_(ev.status) === 'ATIVA');

  if (!evidence || !evidence.objectKey || normalizeStatusKey_(evidence.status) !== 'ATIVA') {
    throw new Error('A evidência deste evento não está mais disponível.');
  }

  try {
    const cfg = r2Config_(true);
    return {
      ok: true,
      url: r2PresignedGetUrl_(cfg, evidence.objectKey, R2_POLICY.VIEW_URL_EXPIRES_SECONDS),
      name: String(evidence.originalName || 'evidencia')
    };
  } catch (err) {
    console.error('EVIDENCE_VIEW_ERROR', err && err.stack ? err.stack : err);
    throw new Error('Não foi possível abrir a evidência neste momento.');
  }
}

function cleanupEvidenceStorage_(incomingBytes) {
  const ss = getSpreadsheet_();
  const sheet = ensureEventsSheet_(ss);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { deleted: 0, activeBytes: 0 };

  const idx = eventIndex_();
  const rows = sheet.getRange(2, 1, lastRow - 1, EVENT_HEADERS.length).getValues();
  const cfg = r2Config_(true);
  const now = Date.now();
  const expiryMs = R2_POLICY.RETENTION_DAYS * 24 * 60 * 60 * 1000;

  const rowRecords = rows.map((row, i) => ({
    sheetRow: i + 2,
    row,
    evidences: evidenceListFromRow_(row, idx),
    changed: false
  }));

  const active = [];
  rowRecords.forEach(record => {
    record.evidences.forEach((ev, evidenceIndex) => {
      if (normalizeStatusKey_(ev.status) !== 'ATIVA') return;
      if (!ev.objectKey) return;
      const registered = ev.registeredAt instanceof Date
        ? ev.registeredAt
        : (record.row[idx.recordedAt] instanceof Date ? record.row[idx.recordedAt] : null);
      active.push({
        record,
        evidenceIndex,
        evidence: ev,
        key: ev.objectKey,
        bytes: Math.max(0, Number(ev.bytes || 0)),
        at: registered ? registered.getTime() : 0
      });
    });
  });

  active.sort((a, b) => a.at - b.at);
  let activeBytes = active.reduce((s, x) => s + x.bytes, 0);
  let deleted = 0;

  const expireItem = (item, status) => {
    item.evidence.status = status;
    item.record.changed = true;
    activeBytes -= item.bytes;
    item.deleted = true;
    deleted += 1;
  };

  for (const item of active) {
    if (!item.at || now - item.at < expiryMs) continue;
    try {
      r2DeleteObject_(cfg, item.key);
      expireItem(item, 'EXPIRADA_IDADE');
    } catch (e) {
      console.log(`Falha ao excluir evidência vencida ${item.key}: ${e.message || e}`);
    }
  }

  const incoming = Math.max(0, Number(incomingBytes || 0));
  if (activeBytes + incoming > R2_POLICY.HARD_LIMIT_BYTES) {
    for (const item of active) {
      if (item.deleted) continue;
      if (activeBytes + incoming <= R2_POLICY.CLEANUP_TARGET_BYTES) break;
      try {
        r2DeleteObject_(cfg, item.key);
        expireItem(item, 'EXPIRADA_LIMITE');
      } catch (e) {
        console.log(`Falha ao excluir evidência para liberar espaço ${item.key}: ${e.message || e}`);
      }
    }
  }

  if (activeBytes + incoming > R2_POLICY.HARD_LIMIT_BYTES) {
    throw new Error('O armazenamento de evidências atingiu o limite e não foi possível liberar espaço automaticamente.');
  }

  rowRecords.filter(r => r.changed).forEach(record => {
    if (idx.evidencesJson != null) {
      sheet.getRange(record.sheetRow, idx.evidencesJson + 1)
        .setValue(storedEvidenceListToJson_(record.evidences));
    }
    syncPrimaryEvidenceColumns_(sheet, record.sheetRow, idx, record.evidences);
  });

  SpreadsheetApp.flush();
  return { deleted, activeBytes };
}

function manutencaoEvidencias() {
  const lock=LockService.getScriptLock();lock.waitLock(30000);
  try{invalidateOperationMemo_();const before=evidenceStatsFromSheet_(),orphans=cleanupOrphanEvidence_(),result=cleanupEvidenceStorage_(0);
    invalidateOperationMemo_();const after=evidenceStatsFromSheet_();
    withEvidenceBudget_(b=>{b.usedBytes=after.activeBytes;b.initialized=true;});
    return {ok:true,deleted:result.deleted,orphans,beforeBytes:before.activeBytes,afterBytes:after.activeBytes};
  }finally{lock.releaseLock();}
}

function instalarGatilhoEvidencias() {
  assertAdminContext_();
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'manutencaoEvidencias')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('manutencaoEvidencias').timeBased().everyDays(1).atHour(3).create();
  return { ok: true, handler: 'manutencaoEvidencias', cadence: 'diária', hour: 3 };
}

function removerGatilhoEvidencias() {
  let n = 0;
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'manutencaoEvidencias')
    .forEach(t => { ScriptApp.deleteTrigger(t); n += 1; });
  return { ok: true, removed: n };
}

function safeDeleteStoredEvidence_(evidence, reason) {
  if (!evidence || !evidence.objectKey) return;
  try { r2DeleteObject_(r2Config_(true), evidence.objectKey);PropertiesService.getScriptProperties().deleteProperty('petlove.evidence.pending.'+evidence.id); }
  catch (e) { console.log(`Falha ao limpar evidência órfã (${reason || 'rollback'}): ${e.message || e}`); }
}

function sanitizeOperator_(v) {
  const s = String(v || '').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('Informe o nome do operador no topo do dashboard.');
  if (s.length > 80) throw new Error('Nome do operador muito longo.');
  return s;
}

function isEventValidValue_(value) {
  const s = normalizeStatusKey_(value || 'SIM');
  return !['NAO', 'N', 'FALSE', '0'].includes(s);
}

function valueAt_(row, idx) {
  return idx >= 0 ? String(row[idx] || '').trim() : '';
}

function dateAt_(row, idx) {
  if (idx < 0) return null;
  const v = row[idx];
  if (v instanceof Date && !isNaN(v)) return v;
  const text = String(v || '').trim();
  const br = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/);
  if (br) {
    const d = new Date(Number(br[3]), Number(br[2]) - 1, Number(br[1]), Number(br[4] || 0), Number(br[5] || 0), 0, 0);
    return isNaN(d) ? null : d;
  }
  const parsed = new Date(v);
  return isNaN(parsed) ? null : parsed;
}

function parseClientDateTime_(value) {
  const s = String(value || '').trim();
  if (!s) return new Date();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new Error('Data/hora inválida.');
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  if (isNaN(d)) throw new Error('Data/hora inválida.');
  return d;
}

function parseRequiredRestartAt_(value, eventAt) {
  if (!String(value || '').trim()) throw new Error('Informe a data e hora previstas para reinício do motorista.');
  const d = parseClientDateTime_(value);
  if (d.getTime() <= eventAt.getTime()) throw new Error('O reinício previsto deve ser posterior ao início do pernoite.');
  return d;
}

function latestPernoiteRestart_(protocol, status, events) {
  if (normalizeStatusKey_(status) !== 'PERNOITE') return null;
  const related = (events || []).filter(e => e.protocol === protocol && e.newStatus &&
    !['ALOCACAO_FROTA','DESFAZER_ALOCACAO_FROTA'].includes(e.eventType))
    .slice().sort((a,b) => (a.recordedAt?.getTime?.() || a.eventAtMs || 0) - (b.recordedAt?.getTime?.() || b.eventAtMs || 0));
  for (let i = related.length - 1; i >= 0; i--) {
    const event = related[i];
    if (normalizeStatusKey_(event.newStatus) !== 'PERNOITE') break;
    if (event.restartAt) return event.restartAt;
  }
  return null;
}

function parseDateOnly_(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return new Date();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatDateTime_(date, ss) {
  if (!isValidDate_(date)) return '';
  return Utilities.formatDate(date, ss.getSpreadsheetTimeZone(), 'dd/MM/yyyy HH:mm');
}

function formatDateShort_(date, ss) {
  return Utilities.formatDate(date, ss.getSpreadsheetTimeZone(), 'dd/MM');
}

function formatDateInput_(date, ss) {
  return Utilities.formatDate(date, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
}

function startOfDay_(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0); }
function endOfDay_(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999); }
function dateMs_(d) { return isValidDate_(d) ? d.getTime() : Number.MAX_SAFE_INTEGER; }
function isValidDate_(d) { return d instanceof Date && !isNaN(d); }

function mondayOfWeek_(d) {
  const x = startOfDay_(d);
  const day = x.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  x.setDate(x.getDate() + diff);
  return x;
}

function avg_(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }
function round1_(n) { return Math.round(Number(n || 0) * 10) / 10; }

function styleHeader_(sheet, width) {
  sheet.getRange(1, 1, 1, width)
    .setBackground('#151923')
    .setFontColor('#ffffff')
    .setFontWeight('bold');
}

function safeEqual_(a, b) {
  a = String(a || '');
  b = String(b || '');
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function jsonOutput_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


// ============================================================================
// MERCADO LIVRE — PAINEL DE CANCELAMENTOS
// Coleta: o robô local consulta a API já autenticada no portal Losung e envia
// um snapshot diário para este Web App. O navegador do dashboard nunca recebe
// credenciais nem acessa diretamente o sistema externo.
// ============================================================================

const MELI_CFG = Object.freeze({
  CURRENT_SHEET: 'MELI_ROTAS',
  CANCEL_SHEET: 'MELI_CANCELAMENTOS',
  RUNS_SHEET: 'MELI_COLETAS',
  CURRENT_HEADERS: [
    'ROUTE_ID','CODE','ORIGEM','DESTINO','DATA_PROGRAMADA','STATUS_ATUAL','STATUS_ANTERIOR',
    'MOTIVO_CANCELAMENTO','CARRIER','PERFIL','PRIMEIRA_VEZ_VISTO','ULTIMA_COLETA',
    'CANCELAMENTO_DETECTADO_EM','COLETA_ID'
  ],
  CANCEL_HEADERS: [
    'ID_CANCELAMENTO','ROUTE_ID','CODE','ORIGEM','DESTINO','DATA_PROGRAMADA','STATUS_ANTERIOR',
    'CANCELAMENTO_DETECTADO_EM','MOTIVO_CANCELAMENTO','CARRIER','PERFIL','PRIMEIRA_CAPTURA',
    'COLETA_ID'
  ],
  RUN_HEADERS: ['COLETA_ID','RECEBIDA_EM','TOTAL_ROTAS','CANCELADAS_ATUAIS','NOVOS_CANCELAMENTOS','ORIGEM']
});

function doPost(e) {
  e = e || { parameter: {}, postData: { contents: '' } };
  const p = e.parameter || {};
  try {
    const body = JSON.parse(String(e.postData && e.postData.contents || '{}'));
    const access = runtimeAccess_(false);
    const suppliedToken = String(body.token || p.token || '');
    if (!access.apiToken || !safeEqual_(suppliedToken, access.apiToken)) {
      return jsonOutput_({ ok:false, error:'unauthorized' });
    }
    const mode = String(body.api || p.api || '').toLowerCase();
    if (mode === 'meli-ingest') {
      delete body.token;
      return jsonOutput_(ingestMeliSnapshot_(body));
    }
    if (mode === 'shadow-arrival') {
      const pld = body.arrival || {};
      if (!/^[a-f0-9]{64}$/.test(String(pld.approvalId || '')) ||
          !/^PETL\d{1,8}$/.test(String(pld.protocol || '')) ||
          !/^EM ANDAMENTO D\d+$/i.test(String(pld.expectedStatus || '')) ||
          !Number.isInteger(Number(pld.stage)) || Number(pld.stage) < 1 || Number(pld.stage) > 4 ||
          !String(pld.expectedRevision || '').trim() || !String(pld.expectedBase || '').trim()) {
        throw new Error('Aprovação de chegada inválida.');
      }
      return jsonOutput_(recordEvent({protocol:pld.protocol,eventType:'CHEGADA_DESTINO',
        stage:Number(pld.stage),eventAt:pld.eventAt,notes:String(pld.notes || '').slice(0,500),
        operator:pld.operator,expectedRevision:pld.expectedRevision,
        expectedPlate:pld.expectedPlate,expectedStatus:pld.expectedStatus,
        expectedBase:pld.expectedBase,approvalId:pld.approvalId}));
    }
    if (mode === 'shadow-departure') {
      const pld = body.departure || {};
      if (!/^[a-f0-9]{64}$/.test(String(pld.approvalId || '')) ||
          !/^PETL\d{1,8}$/.test(String(pld.protocol || '')) ||
          !/^NO DESTINO \d+$/i.test(String(pld.expectedStatus || '')) ||
          !Number.isInteger(Number(pld.stage)) || Number(pld.stage) < 1 || Number(pld.stage) > 4 ||
          !String(pld.expectedRevision || '').trim() || !String(pld.expectedBase || '').trim()) {
        throw new Error('Aprovação de saída inválida.');
      }
      return jsonOutput_(recordEvent({protocol:pld.protocol,eventType:'SAIDA_DESTINO',
        stage:Number(pld.stage),eventAt:pld.eventAt,notes:String(pld.notes || '').slice(0,500),
        operator:pld.operator,expectedRevision:pld.expectedRevision,
        expectedPlate:pld.expectedPlate,expectedStatus:pld.expectedStatus,
        expectedBase:pld.expectedBase,approvalId:pld.approvalId}));
    }
    return jsonOutput_({ ok:false, error:'unknown_api' });
  } catch (err) {
    return jsonOutput_({ ok:false, error:String(err && err.message ? err.message : err) });
  }
}

function ensureSheetWithHeaders_(ss,name,headers){return ensureDomainSheet_(ss,name,headers);}

function meliStatus_(r) {
  return String((r && (r.status || r.general_status)) || '').trim().toLowerCase();
}
function meliText_(v) { return String(v == null ? '' : v).trim(); }
function meliIsCanceled_(r) { return meliStatus_(r) === 'canceled'; }
function meliParseDate_(v) {
  if (v instanceof Date && !isNaN(v.getTime())) return v;
  const s = meliText_(v);
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return new Date(+m[1], +m[2]-1, +m[3], +(m[4]||0), +(m[5]||0), +(m[6]||0));
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/);
  if (m) return new Date(+m[3], +m[2]-1, +m[1], +(m[4]||0), +(m[5]||0), 0);
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}
function meliIsoLocal_(d) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, getSpreadsheet_().getSpreadsheetTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}
function meliYmd_(d) {
  if (!(d instanceof Date) || isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, getSpreadsheet_().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
}
function meliStatusLabel_(s) {
  const k = String(s || '').toLowerCase();
  if (k === 'canceled') return 'Cancelada';
  if (k === 'finished') return 'Finalizada';
  if (k === 'in_progress') return 'Em rota';
  if (k === 'pending') return 'Pendente';
  return k ? k.replace(/_/g,' ') : '—';
}

function meliEnsureRows_(sh,last){if(last>sh.getMaxRows())sh.insertRowsAfter(sh.getMaxRows(),last-sh.getMaxRows());}
function meliReplaceSnapshot_(sh,rows,width){
  const old=sh.getLastRow();meliEnsureRows_(sh,rows.length+1);
  // Escrever primeiro conserva a versão anterior se a preparação do range falhar.
  if(rows.length)sh.getRange(2,1,rows.length,width).setValues(rows);
  if(old>rows.length+1)sh.getRange(rows.length+2,1,old-rows.length-1,width).clearContent();
}
function meliCommitSheets_(ss){return {
  meta:ensureSheetWithHeaders_(ss,'MELI_COMMIT',['COLETA_ID','RECEBIDA_EM','TOTAL_ROTAS','CANCELADAS_ATUAIS','NOVOS_CANCELAMENTOS','ORIGEM','ESTADO']),
  current:ensureSheetWithHeaders_(ss,'MELI_COMMIT_ROTAS',MELI_CFG.CURRENT_HEADERS),
  cancel:ensureSheetWithHeaders_(ss,'MELI_COMMIT_CANCELAMENTOS',MELI_CFG.CANCEL_HEADERS)};
}
function meliRecoverCommit_(ss,stage,current,cancel,runs){
  if(stage.meta.getLastRow()<2)return null;
  const m=stage.meta.getRange(2,1,1,7).getValues()[0],id=String(m[0]||'');if(!id)return null;
  const result={ok:true,collectionId:id,total:Number(m[2]),canceled:Number(m[3]),newCanceled:Number(m[4]),receivedAt:m[1] instanceof Date?m[1].toISOString():String(m[1])};
  if(m[6]==='COMMITTED')return result;
  if(m[6]!=='PREPARED')throw Error('Commit MELI em estado desconhecido. Revise a área de recuperação.');
  const normalized=Number(m[2])?stage.current.getRange(2,1,Number(m[2]),MELI_CFG.CURRENT_HEADERS.length).getValues():[];
  const changes=Number(m[4])?stage.cancel.getRange(2,1,Number(m[4]),MELI_CFG.CANCEL_HEADERS.length).getValues():[];
  if(normalized.length!==Number(m[2])||normalized.some(r=>!String(r[0]||'').trim()))throw Error('Snapshot MELI preparado incompleto; recuperação interrompida.');
  const existingIds=new Set(cancel.getLastRow()>1?cancel.getRange(2,1,cancel.getLastRow()-1,1).getDisplayValues().flat():[]);
  const missing=changes.filter(r=>!existingIds.has(String(r[0])));
  if(missing.length){const at=cancel.getLastRow()+1;meliEnsureRows_(cancel,at+missing.length-1);cancel.getRange(at,1,missing.length,MELI_CFG.CANCEL_HEADERS.length).setValues(missing);}
  meliReplaceSnapshot_(current,normalized,MELI_CFG.CURRENT_HEADERS.length);
  const collected=new Set(runs.getLastRow()>1?runs.getRange(2,1,runs.getLastRow()-1,1).getDisplayValues().flat():[]);
  if(!collected.has(id))runs.appendRow(m.slice(0,6));
  SpreadsheetApp.flush();stage.meta.getRange(2,7).setValue('COMMITTED');SpreadsheetApp.flush();
  return result;
}
function ingestMeliSnapshot_(payload) {
  payload=payload||{};const routes=Array.isArray(payload.routes)?payload.routes:[];
  if(!routes.length)throw Error('Snapshot MELI vazio; a coleta não foi gravada.');
  if(routes.length>15000)throw Error('Snapshot MELI acima do limite de segurança.');
  const began=Date.now(),lock=petloveScopedLock_('meli');lock.waitLock(60000);
  try{
    const ss=getSpreadsheet_(),current=ensureSheetWithHeaders_(ss,MELI_CFG.CURRENT_SHEET,MELI_CFG.CURRENT_HEADERS),
      cancel=ensureSheetWithHeaders_(ss,MELI_CFG.CANCEL_SHEET,MELI_CFG.CANCEL_HEADERS),runs=ensureSheetWithHeaders_(ss,MELI_CFG.RUNS_SHEET,MELI_CFG.RUN_HEADERS),stage=meliCommitSheets_(ss);
    const recovery=meliRecoverCommit_(ss,stage,current,cancel,runs),collectionId=meliText_(payload.collectionId)||Utilities.getUuid();
    if(recovery&&recovery.collectionId===collectionId)return {...recovery,replayed:true};
    if(runs.getLastRow()>1){const old=runs.getRange(2,1,runs.getLastRow()-1,6).getValues().find(r=>String(r[0])===collectionId);if(old)return {ok:true,collectionId,total:Number(old[2]),canceled:Number(old[3]),newCanceled:Number(old[4]),receivedAt:old[1] instanceof Date?old[1].toISOString():String(old[1]),replayed:true};}
    const oldMap=new Map();if(current.getLastRow()>1)current.getRange(2,1,current.getLastRow()-1,MELI_CFG.CURRENT_HEADERS.length).getValues().forEach(r=>oldMap.set(String(r[0]),r));
    const now=new Date(),normalized=[],changes=[],seen=new Set();let currentCanceled=0;
    for(const raw of routes){const routeId=meliText_(raw.route_id||raw.routeId);if(!routeId||seen.has(routeId))continue;seen.add(routeId);
      const prev=oldMap.get(routeId),status=meliStatus_(raw),planned=meliParseDate_(raw.data_prog||raw.data_programada||raw.scheduled_at),
        origin=meliText_(raw.origem_facility_id||raw.origin||raw.origem),destination=meliText_(raw.destino_facility_id||raw.destination||raw.destino),
        reason=meliText_(raw.motivo_cancelamento||raw.cancel_reason),carrier=meliText_(raw.carrier),profile=meliText_(raw.perfil_contratado||raw.perfil||raw.profile);
      let canceledAt=prev&&String(prev[5]).toLowerCase()==='canceled'?prev[12]:'';
      if(status==='canceled'){currentCanceled++;if(!prev||String(prev[5]).toLowerCase()!=='canceled'){
        canceledAt=now;changes.push(['MELI:'+revisionDigest_([collectionId,routeId]),routeId,meliText_(raw.code),origin,destination,planned||'',prev?String(prev[5]):'',now,reason,carrier,profile,prev?'NÃO':'SIM',collectionId]);}}
      normalized.push([routeId,meliText_(raw.code),origin,destination,planned||'',status,prev?String(prev[5]):'',reason,carrier,profile,prev&&prev[10]?prev[10]:now,now,canceledAt||'',collectionId]);
    }
    if(!normalized.length)throw Error('Snapshot MELI sem identificadores válidos; a coleta não foi gravada.');
    // Stage durável só fica PREPARED depois de todos os dados estarem gravados.
    meliReplaceSnapshot_(stage.current,normalized,MELI_CFG.CURRENT_HEADERS.length);
    meliReplaceSnapshot_(stage.cancel,changes,MELI_CFG.CANCEL_HEADERS.length);
    SpreadsheetApp.flush();stage.meta.getRange(2,1,1,7).setValues([[collectionId,now,normalized.length,currentCanceled,changes.length,meliText_(payload.source)||'LOSUNG_MELI','PREPARED']]);SpreadsheetApp.flush();
    return meliRecoverCommit_(ss,stage,current,cancel,runs);
  }finally{lock.releaseLock();performanceMark_('meli.ingest',began,{received:routes.length});}
}

function getMeliDashboardData(payload) {
  const began=Date.now();
  payload = payload || {};
  const ss = getSpreadsheet_();
  const cancelSheet = ensureSheetWithHeaders_(ss, MELI_CFG.CANCEL_SHEET, MELI_CFG.CANCEL_HEADERS);
  const runsSheet = ensureSheetWithHeaders_(ss, MELI_CFG.RUNS_SHEET, MELI_CFG.RUN_HEADERS);

  const from = meliParseDate_(payload.from);
  const to = meliParseDate_(payload.to);
  if (to) to.setHours(23,59,59,999);
  const search = meliText_(payload.search).toLowerCase();
  const lane = meliText_(payload.lane);
  const groupMode = meliText_(payload.groupMode) || 'detected';

  let rows = [];
  if (cancelSheet.getLastRow() > 1) {
    rows = rowsForDateWindow_(cancelSheet,1,MELI_CFG.CANCEL_HEADERS.length,groupMode==='planned'?5:7,from,to,meliParseDate_).rows.map(r => ({
      id:meliText_(r[0]), routeId:meliText_(r[1]), code:meliText_(r[2]), origin:meliText_(r[3]), destination:meliText_(r[4]),
      planned:r[5] instanceof Date ? r[5] : meliParseDate_(r[5]), previousStatus:meliText_(r[6]),
      detected:r[7] instanceof Date ? r[7] : meliParseDate_(r[7]), reason:meliText_(r[8]), carrier:meliText_(r[9]),
      profile:meliText_(r[10]), firstCapture:meliText_(r[11]), collectionId:meliText_(r[12])
    }));
  }

  const laneOf = r => [r.origin,r.destination].filter(Boolean).join(' → ');
  rows = rows.filter(r => {
    const basis = groupMode === 'planned' ? r.planned : r.detected;
    if (from && (!basis || basis < from)) return false;
    if (to && (!basis || basis > to)) return false;
    if (lane && laneOf(r) !== lane) return false;
    if (search) {
      const hay = [r.routeId,r.code,r.origin,r.destination,r.reason,r.carrier,r.profile,laneOf(r)].join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
  rows.sort((a,b) => ((b.detected && b.detected.getTime()) || 0) - ((a.detected && a.detected.getTime()) || 0));

  const byDay = {};
  const byPlannedDay = {};
  const byLane = {};
  const weekdayCounts = [0,0,0,0,0,0,0];
  rows.forEach(r => {
    if (r.firstCapture !== 'SIM') {
      const dk = r.detected ? meliYmd_(r.detected) : 'Sem data';
      byDay[dk] = (byDay[dk] || 0) + 1;
    }
    const pk = r.planned ? meliYmd_(r.planned) : 'Sem data';
    byPlannedDay[pk] = (byPlannedDay[pk] || 0) + 1;
    if (r.planned) weekdayCounts[r.planned.getDay()]++;
    const lk = laneOf(r) || 'Rota não informada';
    byLane[lk] = (byLane[lk] || 0) + 1;
  });
  const dayArray = obj => Object.keys(obj).sort().map(k => ({ date:k, count:obj[k] }));
  const laneArray = Object.keys(byLane).map(k => ({ lane:k, count:byLane[k] })).sort((a,b)=>b.count-a.count || a.lane.localeCompare(b.lane,'pt-BR')).slice(0,15);
  const lanes = [...new Set(rows.map(laneOf).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'pt-BR'));

  let lastRun = null;
  if (runsSheet.getLastRow() > 1) {
    const r = runsSheet.getRange(runsSheet.getLastRow(),1,1,MELI_CFG.RUN_HEADERS.length).getValues()[0];
    lastRun = {
      id:meliText_(r[0]), at:r[1] instanceof Date ? formatDateTime_(r[1],ss) : meliText_(r[1]),
      atIso:r[1] instanceof Date?r[1].toISOString():'',timestampMs:r[1] instanceof Date?r[1].getTime():null,
      total:Number(r[2]||0), canceled:Number(r[3]||0), newCanceled:Number(r[4]||0), source:meliText_(r[5])
    };
  }

  const pageSize=Math.max(1,Math.min(500,Math.floor(Number(payload.pageSize)||100))),total=rows.length,totalPages=Math.max(1,Math.ceil(total/pageSize)),page=Math.max(1,Math.min(totalPages,Math.floor(Number(payload.page)||1)));
  const pageRows=rows.slice((page-1)*pageSize,page*pageSize);
  const todayKey = meliYmd_(new Date());
  const todayNew = rows.filter(r => r.firstCapture !== 'SIM' && r.detected && meliYmd_(r.detected) === todayKey).length;
  return JSON.parse(JSON.stringify({
    ok:true, updatedAt:formatDateTime_(new Date(),ss), lastRun,
    summary:{ total:rows.length, today:todayNew, lanes:new Set(rows.map(laneOf).filter(Boolean)).size },
    detectedByDay:dayArray(byDay), plannedByDay:dayArray(byPlannedDay),
    weekdayPlanned:[
      {day:'Segunda',count:weekdayCounts[1]},{day:'Terça',count:weekdayCounts[2]},
      {day:'Quarta',count:weekdayCounts[3]},{day:'Quinta',count:weekdayCounts[4]},
      {day:'Sexta',count:weekdayCounts[5]},{day:'Sábado',count:weekdayCounts[6]},
      {day:'Domingo',count:weekdayCounts[0]}
    ],
    laneRanking:laneArray, lanes,
    pagination:{page,pageSize,total,totalPages},timings:{totalMs:Date.now()-began},
    cancellations:pageRows.map(r => ({
      id:r.id, routeId:r.routeId, code:r.code, origin:r.origin, destination:r.destination,
      lane:laneOf(r), planned:r.planned ? formatDateTime_(r.planned,ss) : '',
      plannedYmd:r.planned ? meliYmd_(r.planned) : '', previousStatus:meliStatusLabel_(r.previousStatus),
      detected:r.detected ? formatDateTime_(r.detected,ss) : '', detectedYmd:r.detected ? meliYmd_(r.detected) : '',
      reason:r.reason, carrier:r.carrier, profile:r.profile, firstCapture:r.firstCapture
    }))
  }));
}

function getMeliCollectionHistory(limit) {
  const ss = getSpreadsheet_();
  const sh = ensureSheetWithHeaders_(ss,MELI_CFG.RUNS_SHEET,MELI_CFG.RUN_HEADERS);
  const n = Math.max(1, Math.min(Number(limit)||30,100));
  if (sh.getLastRow() <= 1) return {ok:true,rows:[]};
  const start = Math.max(2, sh.getLastRow()-n+1);
  const vals = sh.getRange(start,1,sh.getLastRow()-start+1,MELI_CFG.RUN_HEADERS.length).getValues().reverse();
  return {ok:true,rows:vals.map(r=>({id:meliText_(r[0]),at:r[1] instanceof Date?formatDateTime_(r[1],ss):meliText_(r[1]),total:Number(r[2]||0),canceled:Number(r[3]||0),newCanceled:Number(r[4]||0)}))};
}

// ========== OPERACAO v3.1: TRANSBORDO E LANCAMENTOS RETROATIVOS ==========
const TRANSFER_HEADERS_ = Object.freeze([
  'ID','PROTOCOLO','QUEBRA_EM','OPERADOR_ABERTURA','ETAPA','STATUS_ANTERIOR','STATUS_DURANTE',
  'MOTIVO','CONJUNTO_ANTIGO_JSON','CONJUNTO_NOVO_JSON','ID_EVENTO_ABERTURA',
  'INICIO_TRANSBORDO','RETOMADA_VIAGEM','CONCLUIDO_EM','OPERADOR_CONCLUSAO','ID_EVENTO_CONCLUSAO','SITUACAO'
]);

function ensureTransferSheet_(ss) {
  let sh = ss.getSheetByName(PETLOVE_CFG.TRANSFER_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PETLOVE_CFG.TRANSFER_SHEET);
    sh.getRange(1,1,1,TRANSFER_HEADERS_.length).setValues([TRANSFER_HEADERS_]);
    sh.setFrozenRows(1);
    styleHeader_(sh, TRANSFER_HEADERS_.length);
  } else {
    const actual = sh.getRange(1,1,1,TRANSFER_HEADERS_.length).getDisplayValues()[0];
    TRANSFER_HEADERS_.forEach((head,i) => { if (actual[i] !== head) throw new Error('Cabeçalho de TRANSBORDOS_OPERACAO divergente: '+head); });
  }
  return sh;
}

function getOpenTransfers_(ss) {
  if(__domainMemo.transfers)return __domainMemo.transfers;
  const sh = ensureTransferSheet_(ss);
  if (sh.getLastRow() < 2) return {};
  const values = sh.getRange(2,1,sh.getLastRow()-1,TRANSFER_HEADERS_.length).getValues();
  const ret = __domainMemo.transfers = {};
  values.forEach((r,i) => {
    if (String(r[16]||'') !== 'ABERTO') return;
    const protocol = String(r[1]||'').trim();
    if (!protocol) return;
    let oldData={},newData={};
    try {oldData=JSON.parse(String(r[8]||'{}'));newData=JSON.parse(String(r[9]||'{}'));} catch(_) {}
    ret[protocol] = {id:String(r[0]), protocol, sheetRow:i+2,
      brokenAt: r[2] instanceof Date ? formatDateTime_(r[2],ss) : '',
      brokenAtMs: r[2] instanceof Date ? r[2].getTime() : 0,
      stage:Number(r[4]||0), previousStatus:String(r[5]||''), notes:String(r[7]||''),
      operator:String(r[3]||''), old:oldData, newer:newData};
  });
  return ret;
}
function getOpenTransfer_(ss,protocol) {return getOpenTransfers_(ss)[protocol]||null;}

function operationalStageFromEvents_(events) {
  const indexed = (events || []).slice().sort((a,b) => b.eventAtMs-a.eventAtMs);
  for (const e of indexed) {
    const stage = inferStageFromStatus_(e.newStatus) || Number(e.stage||0);
    if (stage > 0) return stage;
  }
  return 0;
}

// Transbordo também pode ser iniciado na origem, no destino e em paradas.
// A etapa indica para onde a viagem retomará, sem inventar um status de chegada.
function transferResumePlan_(trip, events) {
  const count = (trip.destinations || []).filter(Boolean).length;
  const status = normalizeStatusDisplay_(trip.status);
  if (!isActiveStatus_(status) || count < 1) throw new Error('Transbordo disponível somente para uma viagem operacionalmente ativa.');
  const sorted = (events || []).slice().sort((a,b) => (b.eventAtMs||0)-(a.eventAtMs||0));
  const resolve = (input, depth) => {
    const s = normalizeStatusKey_(input);
    if (s === 'NA ORIGEM') return {stage:1, resume:'EM ANDAMENTO D1'};
    let m = s.match(/^NO DESTINO (\d+)$/);
    if (m) {
      const current=Number(m[1]);
      if (current<1||current>count) return null;
      // Último destino não tem um próximo trecho a iniciar.
      return {stage:Math.min(current+1,count),resume:current<count?`EM ANDAMENTO D${current+1}`:`NO DESTINO ${current}`};
    }
    m = s.match(/^(?:EM ANDAMENTO|POSTO FISCAL) D(\d+)$/);
    if (m && Number(m[1])>=1&&Number(m[1])<=count) return {stage:Number(m[1]),resume:`EM ANDAMENTO D${Number(m[1])}`};
    if (depth>2) return null;
    // Para PERNOITE/PARADO/POSTO FISCAL sem D: verificar estado anterior
    // do último evento que originou esse status antes de tentar inferir etapa.
    for (const e of sorted) {
      if (normalizeStatusKey_(e.newStatus) !== s) continue;
      if (e.previousStatus && normalizeStatusKey_(e.previousStatus)!==s) {
        const previous=resolve(e.previousStatus,depth+1);
        if (previous) return previous;
      }
      if (Number(e.stage)>0&&Number(e.stage)<=count) return {stage:Number(e.stage),resume:`EM ANDAMENTO D${Number(e.stage)}`};
    }
    return null;
  };
  const found=resolve(status,0);
  if (found) return found;
  const stage=operationalStageFromEvents_(events);
  if (stage>=1&&stage<=count) return {stage,resume:`EM ANDAMENTO D${stage}`};
  throw new Error('Não foi possível identificar a etapa atual desta viagem. Registre a etapa operacional antes do transbordo.');
}

function transferResumeStatus_(status, stage, destinationCount) {
  const s=normalizeStatusKey_(status);
  const m=s.match(/^NO DESTINO (\d+)$/);
  if (m && Number(m[1])>=destinationCount) return `NO DESTINO ${destinationCount}`;
  return `EM ANDAMENTO D${stage}`;
}

function transferVehicle_(trip) {
  return {
    driver:String(trip.driver||''), cpf:String(trip.cpf||''),
    plate:String(trip.plate||''),trailer1:String(trip.trailer1||'-'),trailer2:String(trip.trailer2||'-'),
    frotista:String(trip.frotista||''),tipologia:String(trip.tipologia||'')
  };
}

function transferEventRow_(trip, type, stage, oldStatus, newStatus, notes, at, operator, id, stored) {
  const first=stored[0]||null;
  return [id,at,new Date(),operator,trip.protocol,trip.cargaDt,trip.plate,trip.driver,trip.service,
    type,stage,trip.destinations[stage-1]||'',oldStatus,newStatus,notes,'DASHBOARD_TRANSBORDO',
    trip.frotista,trip.tipologia,'SIM','','',...evidenceRowValues_(first),storedEvidenceListToJson_(stored)];
}

function transbordoMensagem_(trip, oldOne, newOne, breakAt, reason) {
  const composition = x => [x.plate,x.trailer1,x.trailer2].filter(v=>realValue_(v)).join(' / ')||'-';
  return [
    '🔴 *TRANSBORDO — COMUNICADO OPERACIONAL*',
    '', `📄 Protocolo: ${trip.protocol}`,
    `🛣️ Rota: ${trip.service}`,
    `🕓 Quebra/ocorrência: ${breakAt}`,
    '', '*CONJUNTO ANTERIOR*',
    `👤 Motorista: ${oldOne.driver||'-'}`,
    `🚛 Tipologia: ${oldOne.tipologia||'-'}`,
    `🚚 Placas: ${composition(oldOne)}`,
    '', '*NOVO CONJUNTO*',
    `👤 Motorista: ${newOne.driver||'-'}`,
    `🚛 Tipologia: ${newOne.tipologia||'-'}`,
    `🚚 Placas: ${composition(newOne)}`,
    '',`📝 Ocorrência: ${reason}`,
    '🚩 Situação: transbordo em andamento, aguardando retomada da viagem.'
  ].join('\n');
}

function getTransferDriverChoices() {
  return uniqueDriversByCpf_().map(d=>({name:d.name,cpf:formatCpfInput_(d.cpf)})).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
}

// Perfil de DESTINO do conjunto, diferente da tipologia usada na viagem ANTES da quebra.
function tipologiaNovoTransbordo_(value, antigo) {
  const s=String(value||antigo||'').trim();
  const tabela={'TRUCK':'Truck','TOCO':'Toco','3/4':'3/4','CARRETA':'Carreta','BITREM':'Bitrem'};
  const normal=normalizeHeader_(s);
  if (!tabela[normal]) throw new Error('Selecione uma tipologia válida para o novo conjunto: Truck, Toco, 3/4, Carreta ou Bitrem.');
  return tabela[normal];
}

function startTransfer(payload) {
  payload=payload||{};
  const protocol=String(payload.protocol||'').trim();
  const operator=sanitizeOperator_(payload.operator);
  const broken=parseClientDateTime_(payload.brokenAt);
  const reason=String(payload.reason||'').trim();
  const swapDriver=payload.swapDriver===true;
  const swapVehicle=payload.swapVehicle===true;
  if (!protocol||!reason||!String(payload.brokenAt||'').trim()) throw new Error('Informe o protocolo, horário da quebra e descrição obrigatória da ocorrência.');
  if (!swapDriver&&!swapVehicle) throw new Error('Marque a troca de motorista, conjunto ou ambos.');
  if (broken.getTime()>Date.now()+5*60000) throw new Error('Horário da quebra não pode estar no futuro.');
  if (!evidencePayloadList_(payload.evidences).length) throw new Error('Anexe ao menos uma foto da ocorrência de transbordo.');
  const began=Date.now(),eventId=Utilities.getUuid(),prepared=prepareTripEvidence_(payload,'TRANSBORDO_INICIO',broken,operator,eventId);
  const lock=LockService.getScriptLock();let stored=prepared.stored,committed=false;
  try {
    lock.waitLock(20000);invalidateOperationMemo_();__tripVersionMemo=null;
    const ss=getSpreadsheet_(), trip=findMonitorTripBasicByProtocol_(protocol);
    if (!trip) throw new Error('Viagem não encontrada.');
    assertTripRevision_(trip,{expectedRevision:prepared.revision});
    const prior=normalizeStatusDisplay_(trip.status);
    if (getOpenTransfer_(ss,protocol)) throw new Error('Já existe transbordo aberto para esta viagem.');
    const currentEvents=getEvents_(ss).filter(e=>e.protocol===protocol);
    const plan=transferResumePlan_(trip,currentEvents);
    const stage=plan.stage;
    const oldOne=transferVehicle_(trip),next={...oldOne};
    if (swapDriver) {
      const cpf=formatCpfInput_(payload.cpf);
      const found=findDriverByCpf_(cpf);
      if (!found) throw new Error('Novo motorista não consta no LEVANTAMENTO. Cadastre-o primeiro na aba Frotas para manter os dados consistentes.');
      const driverName=String(payload.driver||found?.name||'').trim().replace(/\s+/g,' ').toUpperCase();
      if (!driverName||driverName.split(' ').length<2) throw new Error('Informe nome completo e CPF do novo motorista.');
      if (normalizeNameKey_(driverName)!==normalizeNameKey_(found.name)) throw new Error('Nome e CPF não correspondem ao mesmo motorista cadastrado.');
      next.driver=found.name;next.cpf=cpf;
      if (found&&found.frotista) next.frotista=found.frotista;
    }
    if (swapVehicle) {
      next.tipologia=tipologiaNovoTransbordo_(payload.tipologia,trip.tipologia);
      const req=fleetRequirements_(next.tipologia);
      next.plate=assertPlateInput_(payload.plate,'Placa cavalo');
      next.trailer1=req.carreta1?assertPlateInput_(payload.trailer1,'Carreta 1'):'-';
      next.trailer2=req.carreta2?assertPlateInput_(payload.trailer2,'Carreta 2'):'-';
    }
    if (oldOne.driver===next.driver&&normalizeCpfDigits_(oldOne.cpf)===normalizeCpfDigits_(next.cpf)&&
        oldOne.plate===next.plate&&oldOne.trailer1===next.trailer1&&oldOne.trailer2===next.trailer2&&
        normalizeHeader_(oldOne.tipologia)===normalizeHeader_(next.tipologia))
      throw new Error('Informe efetivamente um motorista ou conjunto diferente.');

    // Fonte de verdade é CSV; não tocar na expansão PROCX do MONITORAMENTO.
    const transferId=Utilities.getUuid(),effectiveDriver=findDriverByCpf_(next.cpf);
    if(!effectiveDriver)throw Error('Motorista efetivo não localizado no LEVANTAMENTO.');
    const detailedNote = `${reason}\nMotorista: ${oldOne.driver} → ${next.driver}\nTipologia: ${oldOne.tipologia} → ${next.tipologia}\nPlacas: ${[oldOne.plate,oldOne.trailer1,oldOne.trailer2].join(' / ')} → ${[next.plate,next.trailer1,next.trailer2].join(' / ')}`;
    const eventRow=transferEventRow_(trip,'TRANSBORDO_INICIO',stage,prior,'PARADO',detailedNote,broken,operator,eventId,stored);
    const transfers=ensureTransferSheet_(ss);
    let persisted=false,rowIdx=0,csvAction=null,newPlateRecord=null;
    try {
      newPlateRecord=ensureDriverPlateRecord_(effectiveDriver,next.plate,next.trailer1,next.trailer2,next.tipologia);
      csvAction=writeCsvAllocation_(protocol,next.cpf,next.plate,next.trailer1,next.trailer2,operator,effectiveDriver);
      // A tipologia pertence à CSV; NÃO editar células de PROCX na ACOMPANHAMENTO/MONITORAMENTO.
      if (normalizeHeader_(oldOne.tipologia)!==normalizeHeader_(next.tipologia)) {
        const ref=csvAction.ref;
        if (ref.c.tipologia<0) throw new Error('CSV sem coluna TIPOLOGIA: não é possível trocar o perfil com segurança.');
        const celula=ref.sheet.getRange(ref.row,ref.c.tipologia+1);
        if (celula.getFormula()) throw new Error('CSV tem fórmula na coluna TIPOLOGIA: revise a origem antes de alterar o perfil.');
        csvAction.snapshot.tipologiaTouched=true;
        // IMPORTANTE: '3/4' é uma tipologia, não uma data.
        celula.setNumberFormat('@');
        celula.setValue(next.tipologia);
        SpreadsheetApp.flush();
        if (normalizeHeader_(celula.getDisplayValue())!==normalizeHeader_(next.tipologia))
          throw new Error('Não foi possível confirmar a gravação da nova TIPOLOGIA na CSV.');
      }
      persistEventAndStatus_(ss,trip,prior,'PARADO',eventRow);
      persisted=true;
      rowIdx=transfers.getLastRow()+1;
      transfers.getRange(rowIdx,1,1,TRANSFER_HEADERS_.length).setValues([[
        transferId,protocol,broken,operator,stage,prior,'PARADO',reason,
        JSON.stringify(oldOne),JSON.stringify(next),eventId,'','','','','','ABERTO'
      ]]);
    } catch (err) {
      let rollbackFailed='';
      if (persisted) {
        try {writeSourceStatus_(protocol,prior,'PARADO');}catch(e){rollbackFailed+=' status: '+e.message;}
        try {
          const sh=ensureEventsSheet_(ss),last=sh.getLastRow();
          if (last>=2&&String(sh.getRange(last,1).getValue())===eventId) sh.deleteRow(last);
        } catch(e){rollbackFailed+=' evento: '+e.message;}
      }
      if (csvAction) {
        try {restoreCsvFleetSnapshot_(csvAction.snapshot);}catch(e){rollbackFailed+=' CSV: '+e.message;}
      }
      if (rowIdx&&transfers.getLastRow()>=rowIdx) {
        try { if (String(transfers.getRange(rowIdx,1).getValue())===transferId) transfers.deleteRow(rowIdx); }catch(e){rollbackFailed+=' transbordo: '+e.message;}
      }
      if(newPlateRecord)try{rollbackDriverPlateRecord_(newPlateRecord);}catch(e){rollbackFailed+=' LEVANTAMENTO: '+e.message;}
      throw new Error(String(err.message||err)+(rollbackFailed?' ALERTA: reversão incompleta:'+rollbackFailed:''));
    }
    committed=true;finishEvidenceReservation_(stored,true);
    return operationMutationResult_({ok:true,protocol,transferId,newStatus:'PARADO',message:'Transbordo registrado. O veículo ficará PARADO até a conclusão.',
      reportText:transbordoMensagem_(trip,oldOne,next,formatDateTime_(broken,ss),reason)},{...trip,status:'PARADO',driver:next.driver,cpf:next.cpf,plate:next.plate,trailer1:next.trailer1,trailer2:next.trailer2,tipologia:next.tipologia,frotista:next.frotista});
  } finally {lock.releaseLock();if(!committed)safeDeleteStoredEvidenceList_(stored,'falha ao iniciar transbordo');performanceMark_('operation.transferStart',began);}
}

function finishTransfer(payload) {
  payload=payload||{};
  const protocol=String(payload.protocol||'').trim(),operator=sanitizeOperator_(payload.operator);
  if (!String(payload.startedAt||'').trim()||!String(payload.resumedAt||'').trim()) throw new Error('Preencha início do transbordo e retomada da viagem.');
  const began=parseClientDateTime_(payload.startedAt), resumed=parseClientDateTime_(payload.resumedAt);
  const lock=LockService.getScriptLock();lock.waitLock(20000);
  try {
    const ss=getSpreadsheet_(),open=getOpenTransfer_(ss,protocol),trip=findMonitorTripBasicByProtocol_(protocol);
    if (!open) throw new Error('Não existe transbordo em aberto nesta rota.');
    if (!trip) throw new Error('Viagem não encontrada.');
    assertTripRevision_(trip,payload);
    if (normalizeStatusKey_(trip.status)!=='PARADO') throw new Error('O status foi alterado durante o transbordo. Recarregue e confira antes de retomar.');
    if (began.getTime()<open.brokenAtMs||resumed.getTime()<began.getTime()||resumed.getTime()>Date.now()+5*60000)
      throw new Error('Ordem inválida: quebra ≤ início do transbordo ≤ retomada da viagem (sem horários futuros).');
    const destinationCount=trip.destinations.filter(Boolean).length;
    if (open.stage<1||open.stage>destinationCount) throw new Error('Etapa original do transbordo inválida.');
    const newStatus=transferResumeStatus_(open.previousStatus,open.stage,destinationCount);
    const reason=`Transbordo iniciado em ${formatDateTime_(began,ss)} e viagem retomada em ${formatDateTime_(resumed,ss)}.`;
    const id=Utilities.getUuid(), eventRow=transferEventRow_(trip,'TRANSBORDO_FIM',open.stage,trip.status,newStatus,reason,resumed,operator,id,[]);
    persistEventAndStatus_(ss,trip,trip.status,newStatus,eventRow);
    try {
      const sh=ensureTransferSheet_(ss);
      sh.getRange(open.sheetRow,12,1,6).setValues([[began,resumed,new Date(),operator,id,'CONCLUIDO']]);
    } catch (e) {
      let fail='';
      try {writeSourceStatus_(protocol,'PARADO',newStatus);} catch(err) {fail=' Não foi possível restaurar o status: '+err.message;}
      try {
        const ev=ensureEventsSheet_(ss),last=ev.getLastRow();
        if (String(ev.getRange(last,1).getValue())===id) ev.deleteRow(last);
      } catch(_) {}
      throw new Error('Falha ao finalizar o registro de transbordo: '+e.message+fail);
    }
    return operationMutationResult_({ok:true,protocol,newStatus,message:`${protocol}: transbordo concluído; viagem em ${newStatus}.`},{...trip,status:newStatus});
  } finally {lock.releaseLock();}
}

function saveRetroactiveStop(payload) {
  payload=payload||{};
  const protocol=String(payload.protocol||'').trim(),type=String(payload.eventType||'').trim().toUpperCase();
  const stage=Number(payload.stage||0),operator=sanitizeOperator_(payload.operator);
  const at=parseClientDateTime_(payload.eventAt),notes=String(payload.notes||'').trim();
  if (!String(payload.eventAt||'').trim()) throw new Error('Informe o horário real da chegada ou saída.');
  if (!['CHEGADA_ORIGEM','INICIO_ROTA','CHEGADA_DESTINO','SAIDA_DESTINO'].includes(type)) throw new Error('Tipo retroativo inválido.');
  if(at.getTime()>Date.now()+5*60000) throw new Error('Horário retroativo não pode ser futuro.');
  const began=Date.now(),eventId=Utilities.getUuid(),prepared=prepareTripEvidence_(payload,type,at,operator,eventId);
  const lock=LockService.getScriptLock();let stored=prepared.stored,committed=false;
  try {
    lock.waitLock(20000);invalidateOperationMemo_();__tripVersionMemo=null;
    const ss=getSpreadsheet_(),trip=findMonitorTripBasicByProtocol_(protocol);
    if (!trip||!isActiveStatus_(trip.status)) throw new Error('Este registro retroativo só está disponível para viagem ativa.');
    assertTripRevision_(trip,{expectedRevision:prepared.revision});
    if (getOpenTransfer_(ss,protocol)) throw new Error('Conclua o transbordo antes de lançar horários retroativos.');
    const all=getEvents_(ss).filter(e=>e.protocol===protocol);
    if(firstEvent_(all,type,stage)) throw new Error('Este horário já está registrado e não pode ser sobrescrito.');
    const destCount=trip.destinations.filter(Boolean).length;
    const cur=inferStageFromStatus_(trip.status)||operationalStageFromEvents_(all);
    const state=normalizeStatusKey_(trip.status);
    if (type==='CHEGADA_ORIGEM'||type==='INICIO_ROTA') {
      if((stage!==0&&type==='CHEGADA_ORIGEM')||(stage!==1&&type==='INICIO_ROTA')) throw new Error('Etapa de origem inválida.');
      if(type==='INICIO_ROTA'&&state==='NA ORIGEM') throw new Error('A viagem ainda está na origem: utilize Saída origem, não o retroativo.');
    } else {
      if(stage<1||stage>destCount) throw new Error('Destino inválido.');
      if(type==='CHEGADA_DESTINO'&&stage>cur) throw new Error('Ainda não há registro de que a rota tenha alcançado este destino.');
      if(type==='CHEGADA_DESTINO'&&stage===cur&&/^EM ANDAMENTO D\d+$/.test(state)) throw new Error('O veículo ainda está em deslocamento para este destino.');
      if(type==='SAIDA_DESTINO'&&stage>=cur) throw new Error('A saída desta base ainda não pode ser lançada como retroativa.');
    }
    const arrival = type==='SAIDA_DESTINO'?firstEvent_(all,'CHEGADA_DESTINO',stage):
                    type==='INICIO_ROTA'?firstEvent_(all,'CHEGADA_ORIGEM',0):null;
    if (arrival&&at.getTime()<arrival.eventAtMs) throw new Error('Saída não pode anteceder a chegada registrada.');
    const departure=type==='CHEGADA_DESTINO'?firstEvent_(all,'SAIDA_DESTINO',stage):
                    type==='CHEGADA_ORIGEM'?firstEvent_(all,'INICIO_ROTA',1):null;
    if (departure&&at.getTime()>departure.eventAtMs) throw new Error('Chegada não pode ser posterior à saída já registrada.');
    const previous = type==='CHEGADA_DESTINO'?firstEvent_(all,stage===1?'INICIO_ROTA':'SAIDA_DESTINO',stage===1?1:stage-1):null;
    if(previous&&at.getTime()<previous.eventAtMs) throw new Error('Chegada não pode ser anterior à saída da base precedente.');
    const nextArrival=type==='SAIDA_DESTINO'?firstEvent_(all,'CHEGADA_DESTINO',stage+1):null;
    if(nextArrival&&at.getTime()>nextArrival.eventAtMs) throw new Error('Saída não pode ser posterior à chegada no próximo destino.');
    const status=normalizeStatusDisplay_(trip.status);
    const row=[eventId,at,new Date(),operator,protocol,trip.cargaDt,trip.plate,trip.driver,trip.service,
      type,stage,baseForEvent_(trip,type,stage),status,status,notes,'DASHBOARD_RETROATIVO',trip.frotista,trip.tipologia,
      'SIM','','',...evidenceRowValues_(stored[0]||null),storedEvidenceListToJson_(stored)];
    try {const eventSheet=ensureEventsSheet_(ss);eventSheet.getRange(eventSheet.getLastRow()+1,1,1,row.length).setValues([row]);}
    catch(e) {throw e;}
    committed=true;finishEvidenceReservation_(stored,true);
    return operationMutationResult_({ok:true,protocol,eventId,message:`${protocol}: horário retroativo registrado, sem alterar o status ${status}.`},trip);
  } finally {lock.releaseLock();if(!committed)safeDeleteStoredEvidenceList_(stored,'falha de retroativo');performanceMark_('operation.retroactive',began);}
}

/**
 * PETLOVE v1.9.10k - reparo específico e conservador de fórmulas das carretas.
 *
 * Em Sheets pt-BR, setFormula() pode exigir NOMES EM INGLÊS (IFERROR/XLOOKUP)
 * mas separadores da localidade (ponto e vírgula). O editor visual em F2
 * traduz SEERRO/PROCX, razão pela qual a correção manual funciona.
 *
 * Não altera conteúdo, placas, CPFs, status nem células sem erro.
 */
function petlovePlanoReparoCarretas_() {
  const ss = getProgramWorkbook_();
  const alvos = [
    {nome: 'CSV', inicio: 2},
    {nome: 'ACOMPANHAMENTO', inicio: 5}
  ];
  const lista = [];
  const naoCompatíveis = [];
  for (const alvo of alvos) {
    const sh = ss.getSheetByName(alvo.nome);
    if (!sh) throw new Error('Aba não encontrada: ' + alvo.nome);
    const ultima = sh.getLastRow();
    if (ultima < alvo.inicio) continue;
    const qtde = ultima - alvo.inicio + 1;
    const protocolos = sh.getRange(alvo.inicio, 1, qtde, 1).getDisplayValues();
    const celulas = sh.getRange(alvo.inicio, 14, qtde, 1);
    const formulas = celulas.getFormulas();
    const visiveis = celulas.getDisplayValues();
    for (let i = 0; i < qtde; i++) {
      const protocolo = String(protocolos[i][0] || '').trim();
      if (!/^PETL\d+$/i.test(protocolo)) continue;
      const exibido = String(visiveis[i][0] || '').trim();
      if (!/^#(?:NAME\?|NOME\?|ERROR!|ERRO!)$/i.test(exibido)) continue;
      const anterior = String(formulas[i][0] || '');
      if (!anterior || !/(?:SEERRO|PROCX)\s*\(/i.test(anterior)) {
        naoCompatíveis.push(alvo.nome + '!N' + (alvo.inicio+i) + ' (' + protocolo + '): erro não corresponde à fórmula gerada pelo script');
        continue;
      }
      const nova = anterior
        .replace(/\bSEERRO\s*\(/gi, 'IFERROR(')
        .replace(/\bPROCX\s*\(/gi, 'XLOOKUP(');
      if (nova === anterior) continue;
      lista.push({sheet: sh, aba: alvo.nome, linha: alvo.inicio+i, protocolo, anterior, nova});
    }
  }
  return {lista, naoCompatíveis};
}

/** Não altera nenhuma célula. */
function diagnosticarErroNomeCarretasPetLove() {
  const plano = petlovePlanoReparoCarretas_();
  const resposta = {
    ok: true,
    quantidadeCorrigivel: plano.lista.length,
    exemplos: plano.lista.slice(0,30).map(x => x.aba + '!N' + x.linha + ' (' + x.protocolo + ')'),
    errosNaoCompativeis: plano.naoCompatíveis.slice(0,30)
  };
  console.log(JSON.stringify(resposta,null,2));
  return resposta;
}

/**
 * Repara apenas âncoras N com #NAME?/#NOME? ou erro de análise da versão
 * localizada. Não altera fórmulas saudáveis nem dados manuais.
 * Executar UMA vez após publicar a versão nova de Código.gs.
 */
function corrigirErroNomeCarretasPetLove() {
  const plano = petlovePlanoReparoCarretas_();
  if (plano.lista.length > 250) {
    throw new Error('Mais de 250 fórmulas afetadas; revisão manual necessária antes de continuar.');
  }
  const alteradas = [];
  const ignoradas = [];
  for (const item of plano.lista) {
    const cell = item.sheet.getRange(item.linha, 14);
    const id = String(item.sheet.getRange(item.linha,1).getDisplayValue() || '').trim();
    const formulaAtual = String(cell.getFormula() || '');
    const exibido = String(cell.getDisplayValue() || '').trim();
    // Revalidação em tempo real: se uma atualização corrigiu a célula, não tocar.
    if (id !== item.protocolo || formulaAtual !== item.anterior ||
        !/^#(?:NAME\?|NOME\?|ERROR!|ERRO!)$/i.test(exibido)) {
      ignoradas.push(item.aba + '!N' + item.linha + ' (mudou durante a execução)');
      continue;
    }
    if (item.aba === 'CSV') {
      const o = item.sheet.getRange(item.linha, 15);
      // Nunca sobrescrever uma carreta digitada manualmente em O.
      if (o.getFormula()) {
        ignoradas.push(item.aba + '!N' + item.linha + ' (O tem fórmula própria)');
        continue;
      }
      // Um resultado espalhado não é entrada manual: sua fórmula-mãe está em N.
      // A validação pós-gravação também detecta #REF! por conflito de expansão.
    }
    cell.setFormula(item.nova);
    alteradas.push(item);
  }
  SpreadsheetApp.flush();
  const corrigidas = [];
  const falhas = [];
  for (const item of alteradas) {
    const cell = item.sheet.getRange(item.linha,14);
    const valor = String(cell.getDisplayValue() || '').trim();
    if (/^#(?:NAME\?|NOME\?|ERROR!|ERRO!|REF!)$/i.test(valor)) {
      // Se persistir erro, restaurar a fórmula original, nunca apagar dados.
      try { cell.setFormula(item.anterior); }
      catch(e) { falhas.push(item.aba+'!N'+item.linha+': ERRO NA REVERSÃO '+e.message); continue; }
      falhas.push(item.aba+'!N'+item.linha+': '+valor+' (fórmula original restaurada)');
    } else {
      corrigidas.push(item.aba+'!N'+item.linha+' ('+item.protocolo+')');
    }
  }
  if (falhas.length) SpreadsheetApp.flush();
  const resposta = {
    ok: falhas.length === 0,
    totalCorrigidas: corrigidas.length,
    corrigidas: corrigidas.slice(0,80),
    ignoradas: ignoradas.slice(0,40),
    falhas: falhas.slice(0,40),
    errosNaoCompativeis: plano.naoCompatíveis.slice(0,30)
  };
  console.log(JSON.stringify(resposta,null,2));
  return resposta;
}
