/** Complemento da passagem de turno: observações manuais por dia e protocolo.
 *  Os status de cada viagem SEMPRE são recalculados pelo robô na hora do envio.
 */
const CHECKLIST_OBS_SHEET_ = 'CHECKLIST_OBSERVACOES';
const CHECKLIST_OBS_HEAD_ = ['DATA','PROTOCOLO','OBSERVACAO','OPERADOR','ALTERADO_EM'];
const CHECKLIST_OBS_TZ_ = 'America/Recife';
function checklistDia_(date) { return Utilities.formatDate(date||new Date(),CHECKLIST_OBS_TZ_,'yyyy-MM-dd'); }
function checklistPlan_(create) {
  const ss=getSpreadsheet_();let sh=ss.getSheetByName(CHECKLIST_OBS_SHEET_);
  if (!sh&&create) {sh=ss.insertSheet(CHECKLIST_OBS_SHEET_);sh.getRange(1,1,1,5).setValues([CHECKLIST_OBS_HEAD_]);sh.setFrozenRows(1);}
  if (sh) {
    const head=sh.getRange(1,1,1,5).getDisplayValues()[0];
    if(head.some((h,i)=>h!==CHECKLIST_OBS_HEAD_[i]))throw Error('Cabeçalho de CHECKLIST_OBSERVACOES inválido.');
  }
  return sh;
}
/** Aceita datas armazenadas como Date do Sheets ou texto em ISO / pt-BR. */
function checklistNormalizarData_(value, exibido) {
  // A data mostrada pela planilha evita diferenças de fuso entre data-only e Date JS.
  if (exibido && String(exibido).trim() !== '' && String(exibido).trim() !== String(value).trim()) {
    const d=checklistNormalizarData_(String(exibido));
    if (d) return d;
  }
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    return Utilities.formatDate(value, CHECKLIST_OBS_TZ_, 'yyyy-MM-dd');
  }
  const s = String(value == null ? '' : value).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s.*)?$/);
  if (m) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  return '';
}
function checklistNormalizarProtocolo_(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}
function checklistNotasPorDia_(day){
  const sh=checklistPlan_(false),out={};if(!sh||sh.getLastRow()<2)return out;
  const range=sh.getRange(2,1,sh.getLastRow()-1,5);
  const rows=range.getValues(),shown=range.getDisplayValues();
  rows.forEach((r,i)=>{
    if (checklistNormalizarData_(r[0],shown[i][0]) !== day) return;
    const key=checklistNormalizarProtocolo_(r[1]);
    if (key) out[key]=String(r[2] == null ? '' : r[2]);
  });
  return out;
}
/** Somente leitura: inspeciona formato das datas sem imprimir texto das observações. */
function diagnosticarLeituraObservacoesChecklistPetLove(){
  const ss=getSpreadsheet_(),sh=checklistPlan_(false),day=checklistDia_();
  const info={ok:true,diaAtual:day,planilha:ss.getName(),
    idFinal:String(ss.getId()).slice(-6),abaExiste:!!sh,
    linhasDeDados:sh?Math.max(0,sh.getLastRow()-1):0,
    formatosDeData:{},diasArmazenados:{},notasDoDia:0,
    exemplosDeLinhas:[]};
  if(sh&&sh.getLastRow()>=2){
    const rng=sh.getRange(2,1,sh.getLastRow()-1,5),display=rng.getDisplayValues();
    rng.getValues().forEach((r,i)=>{
      const tipo=r[0] instanceof Date?'Date':typeof r[0];
      info.formatosDeData[tipo]=(info.formatosDeData[tipo]||0)+1;
      const d=checklistNormalizarData_(r[0],display[i][0])||'(não reconhecida)';
      info.diasArmazenados[d]=(info.diasArmazenados[d]||0)+1;
      const temTexto=String(r[2] == null ? '' : r[2]).trim().length>0;
      if(d===day&&temTexto)info.notasDoDia++;
      if(info.exemplosDeLinhas.length<12)info.exemplosDeLinhas.push({linha:i+2,dataNormalizada:d,tipoData:tipo,protocolo:checklistNormalizarProtocolo_(r[1]),temObservacao:temTexto});
    });
  }
  console.log(JSON.stringify(info,null,2));
  return info;
}
function consultarObservacoesChecklistPetLove(){
 const day=checklistDia_(),notas=checklistNotasPorDia_(day);
 const trips=getMonitorTrips_().filter(t=>isActiveStatus_(t.status)).map(t=>({protocol:t.protocol,driver:t.driver||'',status:t.status||''}));
 return {ok:true,day,notas,revision:checklistRevision_(notas),viagens:trips};
}
function checklistRevision_(notas){return JSON.stringify(Object.keys(notas||{}).sort().map(k=>[k,String(notas[k]||'')]));}
function salvarObservacoesChecklistPetLove(payload){
 payload=payload||{};
 const now=new Date(),hour=Utilities.formatDate(now,CHECKLIST_OBS_TZ_,'HH:mm:ss'),weekday=new Date(checklistDia_(now)+'T12:00:00Z').getUTCDay();
 if(!(typeof continuousOperation_==='function'&&continuousOperation_())&&(weekday===0||hour<'07:00:00'||hour>='15:00:00'))throw Error('Edição permitida de segunda a sábado, das 07h às 15h.');
 const day=checklistDia_(now),operator=sanitizeOperator_(payload.operator);
 if(payload.day && payload.day!==day)throw Error('O dia do checklist mudou. Atualize as observações antes de salvar.');
 if(!operator||operator==='NÃO INFORMADO')throw Error('Informe o operador.');
 const provided=payload.notas||{};
 if(!provided||Array.isArray(provided)||typeof provided!=='object')throw Error('Observações inválidas.');
 const active=new Set(getMonitorTrips_().filter(t=>isActiveStatus_(t.status)).map(t=>t.protocol));
 const clean={};Object.keys(provided).forEach(protocol=>{
   if(protocol!=='GERAL'&&!active.has(protocol))throw Error(protocol+' não está mais ativa. Atualize o checklist antes de salvar.');
   const note=String(provided[protocol]||'').trim().replace(/\r/g,'');
   if(note.length>(protocol==='GERAL'?1600:500))throw Error(protocol+': limite de caracteres ultrapassado.');
   clean[protocol]=note;
 });
 const lock=LockService.getScriptLock();lock.waitLock(20000);
 try {
   const sh=checklistPlan_(true),existing={},current={};
   if(sh.getLastRow()>=2){
     const rg=sh.getRange(2,1,sh.getLastRow()-1,5),shown=rg.getDisplayValues();
     rg.getValues().forEach((r,i)=>{if(checklistNormalizarData_(r[0],shown[i][0])===day){const key=checklistNormalizarProtocolo_(r[1]);existing[key]=i+2;current[key]=String(r[2]||'');}});
   }
   const originals=payload.originalNotas;
   if(originals && (typeof originals!=='object'||Array.isArray(originals)))throw Error('Versão original das observações inválida.');
   for(const protocol of Object.keys(clean)){
     if(originals){
       const original=String(originals[protocol]||'');
       if(String(current[protocol]||'')!==original && String(current[protocol]||'')!==clean[protocol])throw Error('CONFLITO: '+protocol+' foi editado por outro operador. Atualize antes de salvar.');
     }else if(payload.expectedRevision!=null && String(payload.expectedRevision)!==checklistRevision_(current))throw Error('CONFLITO: observações alteradas por outro operador. Atualize antes de salvar.');
   }
   const append=[];let changes=0;
   // Omissão não apaga notas. Exclusão é uma diferença explícita com texto vazio.
   for(const protocol of Object.keys(clean)){
     if(String(current[protocol]||'')===clean[protocol])continue;
     const line=[day,protocol,clean[protocol],operator,now];
     if(existing[protocol])sh.getRange(existing[protocol],1,1,5).setValues([line]);
     else if(clean[protocol])append.push(line);
     current[protocol]=clean[protocol];changes++;
   }
   if(append.length)sh.getRange(sh.getLastRow()+1,1,append.length,5).setValues(append);
   return {ok:true,message:'Observações salvas para a passagem de turno de '+day+'.',day,notas:current,revision:checklistRevision_(current),changes};
 }finally{lock.releaseLock();}
}
function apiObservacoesChecklist_(p){
 // Restrito à API do robô autenticada pelo token em handleApi_().
 const day=checklistDia_(new Date());
 return {ok:true,day,notas:checklistNotasPorDia_(day)};
}
