/** PetLove — Programação semanal (módulo adicional para Código.gs v1.9.8b).
 * Instalar em um NOVO arquivo .gs do mesmo projeto. NÃO substitui o Código.gs.
 * A publicação da interface continua protegida pela chave em mostrarLinks().
 */
const PLAN_TZ_ = 'America/Recife';
const PLAN_LOG_SHEET_ = 'VIAGENS_PROGRAMADAS_DASH';
const PLAN_LOG_HEADERS_ = ['CHAVE','PROTOCOLO','COLETA','MODELO','ORIGEM','DESTINOS','TIPOLOGIA','ETAS','OPERADOR','SITUACAO','CRIADA_EM','CONFIRMADA_EM','ALTERADA_EM','OBSERVACOES'];
const PLAN_FIXED_ = Object.freeze({
  0:[['SUL','Truck',['PetLog12/AL','PetLog17/SE','PetLog07/BA']],['NORTE','Truck',['PetLog10/PB','PetLog13/RN','PetLog14/CE']]],
  1:[['SUL','Truck',['PetLog12/AL','PetLog17/SE','PetLog07/BA']],['NORTE','Truck',['PetLog10/PB','PetLog14/CE']]],
  2:[['SUL','Truck',['PetLog12/AL','PetLog17/SE','PetLog07/BA']],['NORTE','Truck',['PetLog10/PB','PetLog14/CE']]],
  3:[['SUL','Truck',['PetLog12/AL','PetLog07/BA']],['NORTE','Truck',['PetLog10/PB','PetLog13/RN','PetLog14/CE']]],
  4:[['SUL','3/4',['PetLog12/AL']],['NORTE','3/4',['PetLog10/PB']]],
  5:[['SUL','Truck',['PetLog12/AL','PetLog17/SE','PetLog07/BA']],['NORTE','Truck',['PetLog10/PB','PetLog14/CE']]]
});
function planDateKey_(date){return Utilities.formatDate(date,PLAN_TZ_,'yyyy-MM-dd');}
function planDateAdd_(s,days){const d=new Date(s+'T12:00:00Z');if(!/^\d{4}-\d\d-\d\d$/.test(s)||isNaN(d))throw Error('Data inválida.');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}
function planWeekStart_(value){
  const today=planDateKey_(new Date());
  if(value){const d=new Date(value+'T12:00:00Z');if(isNaN(d)||d.getUTCDay()!==0)throw Error('A semana deve começar em domingo.');return value;}
  const dow=new Date(today+'T12:00:00Z').getUTCDay();
  return planDateAdd_(today, (7-dow)%7 || 7); // próximo domingo; no domingo escolhe o seguinte
}
function planTimestamp_(str){const v=String(str||'').trim().replace('T',' ');if(!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(v))throw Error('Informe uma data/hora válida.');const d=Utilities.parseDate(v,PLAN_TZ_,'yyyy-MM-dd HH:mm');if(isNaN(d.getTime())||Utilities.formatDate(d,PLAN_TZ_,'yyyy-MM-dd HH:mm')!==v)throw Error('Data/hora inválida.');return d;}
function planTimeText_(date){return Utilities.formatDate(date,PLAN_TZ_,'dd/MM/yyyy HH:mm');}
function planSafeOperator_(p){const o=sanitizeOperator_(p);if(!o||o==='NÃO INFORMADO')throw Error('Informe o nome do operador.');return o;}
function planLog_(create){const ss=getProgramWorkbook_();let sh=ss.getSheetByName(PLAN_LOG_SHEET_);if(!sh&&create){sh=ss.insertSheet(PLAN_LOG_SHEET_);sh.getRange(1,1,1,PLAN_LOG_HEADERS_.length).setValues([PLAN_LOG_HEADERS_]);sh.setFrozenRows(1);}if(sh){const got=sh.getRange(1,1,1,PLAN_LOG_HEADERS_.length).getDisplayValues()[0];if(got.some((v,i)=>v!==PLAN_LOG_HEADERS_[i]))throw Error('Cabeçalho da aba de programação alterado. Revise antes de continuar.');}return sh;}
function planLogs_(sh){if(!sh||sh.getLastRow()<2)return [];return sh.getRange(2,1,sh.getLastRow()-1,PLAN_LOG_HEADERS_.length).getValues().map((v,i)=>({row:i+2,v}));}
function planBases_(){const sh=getProgramAuxSheet_('BASE END');const r=sh.getRange(1,1,Math.min(sh.getLastRow(),1000),Math.max(3,sh.getLastColumn())).getDisplayValues();return [...new Set(r.slice(1).map(x=>String(x[1]||'').trim()).filter(x=>x&&x!=='-'))];}
function planRouteKey_(origin,dests){return [origin,...dests].map(x=>String(x||'').trim().toUpperCase()).join('|');}
function planCsvLayout_(){const sh=getProgramAuxSheet_('CSV');const {row,map}=findHeaderRow_(sh,[['PROTOCOLO'],['ORIGEM'],['DESTINO'],['TIPOLOGIA']],5);const col=(names)=>headerIdx_(map,names,true)+1;return {sh,header:row,col:{protocol:col(['PROTOCOLO']),origin:col(['ORIGEM']),d1:col(['DESTINO']),tipologia:col(['TIPOLOGIA']),coleta:col(['DATA COLETA']),eta:col(['ETA ORIGEM']),cpt:col(['CPT'])}};}
function planCsvRecords_(){const {sh,header}=planCsvLayout_();const last=Math.max(sh.getLastRow(),header+1);const vals=sh.getRange(header+1,1,last-header,28).getValues();return vals.map((v,i)=>({row:header+1+i,protocol:String(v[0]||'').trim(),origin:String(v[3]||'').trim(),destinations:v.slice(4,8).map(x=>String(x||'').trim()).filter(Boolean),tipologia:String(v[11]||'').trim(),coleta:v[15],eta:v[16],etas:v.slice(18,22)})).filter(x=>/^PETL\d+$/i.test(x.protocol));}
/** Identificadores antecipados sem viagem real NÃO consomem numeração. */
function planRealCsvRecord_(r){
  return /^PETL\d+$/i.test(r.protocol) && !!r.origin && r.destinations.length>0;
}
function planAcompIndex_(){
  const sh=getProgramSheet_(),out=new Map(),start=5,last=sh.getLastRow();
  if(last<start)return out;
  const real=v=>{const s=String(v||'').trim();return !!s&&s!=='-'&&!/^#(?:REF!|N\/A|N\/D|VALUE!|VALOR!|ERROR!|ERRO!|NAME\?|NOME\?)/i.test(s);};
  sh.getRange(start,1,last-start+1,5).getDisplayValues().forEach((v,i)=>{
    const protocol=String(v[0]||'').trim().toUpperCase();
    if(!/^PETL\d+$/.test(protocol))return;
    if(!out.has(protocol))out.set(protocol,[]);
    out.get(protocol).push({row:start+i,real:real(v[3])&&real(v[4])});
  });
  return out;
}
function planHasRealAcomp_(index,protocol){return (index.get(String(protocol).toUpperCase())||[]).some(x=>x.real);}
/** Prefere protocolos reservados em linhas vazias, sem reciclar viagens ou cancelamentos. */
function planNextProtocol_(records){
  const all=Array.isArray(records)?records:planCsvRecords_();
  const occupied=new Set(),reserved=new Set(),index=planAcompIndex_();let maxId=0,minId=Infinity;
  all.filter(planRealCsvRecord_).forEach(r=>{
    const match=/^PETL(\d+)$/i.exec(r.protocol);
    if(match){const n=Number(match[1]);occupied.add(n);minId=Math.min(minId,n);maxId=Math.max(maxId,n);}
  });
  for(const [protocol,rows] of index){const n=Number(protocol.slice(4));if(rows.some(x=>x.real)){occupied.add(n);minId=Math.min(minId,n);maxId=Math.max(maxId,n);}}
  for(const item of planLogs_(planLog_(false))){const m=/^PETL(\d+)$/i.exec(String(item.v[1]||''));if(m&&String(item.v[9]||'')!=='DESFEITA')reserved.add(Number(m[1]));}
  // Numeração pode ter buracos mesmo sem linhas de reserva nas planilhas.
  // Começa no primeiro protocolo real conhecido; nunca recicla log, inclusive cancelado.
  if(Number.isFinite(minId))for(let n=minId;n<maxId;n++)if(!occupied.has(n)&&!reserved.has(n))return 'PETL'+n;
  const placeholders=[];
  for(const [protocol,rows] of index){const n=Number(protocol.slice(4));if(rows.length===1&&!rows[0].real&&!occupied.has(n)&&!reserved.has(n))placeholders.push(n);}
  placeholders.sort((a,b)=>a-b);
  if(placeholders.length)return 'PETL'+placeholders[0];
  let next=maxId+1;while(occupied.has(next)||reserved.has(next))next++;
  return 'PETL'+next;
}
function planCsvDate_(x){if(x instanceof Date&&!isNaN(x))return planDateKey_(x);return '';}
/**
 * Sugestão de ETAs somente para NOVAS viagens.
 * A planilha histórica é consultada em modo leitura: não corrige nem regrava
 * horários de viagens antigas, mesmo que contenham registros inconsistentes.
 *
 * 1) Moda das sequências COMPLETAS e coerentes da mesma rota, priorizando
 *    amostras recentes (sem restringir a um dia da semana com poucos casos).
 * 2) Na falta de sequência completa: moda de cada destino entre rotas recentes
 *    e completas da mesma origem, com aviso para revisão pelo operador.
 * 3) Sem referência suficiente: gera estimativa PROVISÓRIA a partir da aba KM;
 *    se faltar distância, aplica tolerância padrão de 24h por trecho.
 *    A estimativa NÃO é prazo confirmado; usuário pode corrigir antes de salvar.
 */
function planHistoricalEtas_(origin,destinations,etaOrigem,records){
  const key=planRouteKey_(origin,destinations);
  const isFixed=String(origin).toUpperCase()==='PETLOG/PE' &&
    Object.values(PLAN_FIXED_).some(day=>day.some(t=>planRouteKey_('PetLog/PE',t[2])===key));
  const maxOffset=isFixed?2880:5760; // fixas: limite de 48h; extras: 96h com aviso
  const cutoff=Math.min(etaOrigem.getTime(),Date.now());
  const dayMillis=86400000;
  const validDate=x=>x instanceof Date && !isNaN(x.getTime());
  const validRows=records.filter(r=>validDate(r.eta)&&r.eta.getTime()<cutoff&&
      String(r.origin||'').trim().toUpperCase()===String(origin||'').trim().toUpperCase());

  // Retorna a sequência inteira; trajetos incompletos ou com horários em ordem
  // errada não podem contaminar a moda das novas programações.
  function offsets(r){
    if(!r.destinations || !r.destinations.length)return null;
    const arr=[];let previous=0;
    for(let i=0;i<r.destinations.length;i++){
      const at=(r.etas||[])[i];
      if(!validDate(at))return null;
      const diff=Math.round((at.getTime()-r.eta.getTime())/1800000)*30;
      // Para as rotas fixas, chegada ao PRIMEIRO destino após mais de 24h
      // é indício de data equivocada; não usamos esse registro como padrão.
      if(diff<=previous||diff>maxOffset||diff<=0||(isFixed&&i===0&&diff>1440))return null;
      arr.push(diff);previous=diff;
    }
    return arr;
  }
  const complete=validRows.map(r=>({r,offset:offsets(r)})).filter(x=>x.offset)
    .sort((a,b)=>b.r.eta-a.r.eta);
  // Também impede que uma programação recém-gerada com data futura seja usada
  // como evidência histórica. O limite temporal acima é a referência do dia atual.
  function recentPool(rows){
    if(!rows.length)return [];
    const latest=rows[0].r.eta.getTime();
    const within=rows.filter(x=>latest-x.r.eta.getTime()<=28*dayMillis);
    return within.slice(0,20);
  }
  function vote(rows,getOffset){
    if(!rows.length)return null;
    const pool=recentPool(rows),latest=pool[0].r.eta.getTime(),map=new Map();
    for(const x of pool){
      const value=getOffset(x);
      if(value==null)continue;
      const label=Array.isArray(value)?value.join('|'):String(value);
      const age=(latest-x.r.eta.getTime())/dayMillis;
      const weight=1+0.75*Math.max(0,1-age/14); // moda ponderada por recência
      let item=map.get(label);
      if(!item){item={value,score:0,count:0,recent:0};map.set(label,item);}
      item.score+=weight;item.count++;
      item.recent=Math.max(item.recent,x.r.eta.getTime());
    }
    return [...map.values()].sort((a,b)=>b.score-a.score||b.count-a.count||b.recent-a.recent)[0]||null;
  }
  function build(diff,samples,warning){
    const result=new Date(etaOrigem.getTime()+diff*60000);
    const dateText=Utilities.formatDate(result,PLAN_TZ_,"yyyy-MM-dd'T'HH:mm");
    return {datetime:dateText,samples,warning:warning||''};
  }
  const exact=complete.filter(x=>planRouteKey_(x.r.origin,x.r.destinations)===key);
  const chosen=vote(exact,x=>x.offset);
  if(chosen){
    const warning=(chosen.count<2?'Apenas um histórico completo plausível: confirmar os horários. ':'');
    return chosen.value.map(off=>build(off,chosen.count,warning+(off>2880?'Prazo superior a 48h: confirme antes de utilizar.':'')));
  }

  // Uma rota específica sem exemplo recente/coerente não recebe horários
  // anômalos somente porque foram repetidos muitas vezes no passado.
  // Preferimos referências completas de outras rotas da MESMA origem.
  let previous=0;
  const partial = destinations.map(dest=>{
    const sameDest=complete.filter(x=>x.r.destinations.some(v=>String(v||'').toUpperCase()===String(dest||'').toUpperCase()))
      .map(x=>({...x,diff:x.offset[x.r.destinations.findIndex(v=>String(v||'').toUpperCase()===String(dest||'').toUpperCase())]}))
      .filter(x=>x.diff>previous)
      .sort((a,b)=>b.r.eta-a.r.eta);
    const picked=vote(sameDest,x=>x.diff);
    if(!picked)return {datetime:'',samples:0,warning:'ETA sem histórico completo e confiável: preenchimento manual necessário.'};
    previous=Number(picked.value);
    const age=(cutoff-sameDest[0].r.eta.getTime())/dayMillis;
    let warning='Estimativa por destino de outra sequência; confirmar ETA antes de operar.';
    if(age>45)warning+=' Referência histórica com mais de 45 dias.';
    if(previous>2880)warning+=' Prazo superior a 48h.';
    return build(previous,picked.count,warning);
  });
  return planCompleteMissingEtas_(origin,destinations,etaOrigem,partial);
}
/** Preenche SÓ ETAs ausentes para novas viagens; não escreve em nenhuma planilha.
 * Usa primeiro o KM da rota (em km), depois um intervalo convencional de
 * 24 horas por trecho quando não há registro de distância. Todos os ETAs
 * produzidos aqui são PROVISÓRIOS e apresentados com aviso ao operador.
 */
function planCompleteMissingEtas_(origin,destinations,etaOrigem,etas){
  if(!etas.some(e=>!e.datetime))return etas;
  const km=new Map();
  try{
    const sh=getProgramAuxSheet_('KM');
    if(sh && sh.getLastRow()>1){
      sh.getRange(2,1,Math.min(200,sh.getLastRow()-1),3).getValues().forEach(row=>{
        const from=String(row[0]||'').trim().toUpperCase();
        const to=String(row[1]||'').trim().toUpperCase();
        const distance=Number(String(row[2]||'').replace(',','.'));
        if(from && to && distance>0 && Number.isFinite(distance))km.set(from+'>'+to,distance);
      });
    }
  }catch(_){ /* distância opcional; fallback 24h identificado como provisório */ }
  function uf(base){return (String(base||'').trim().toUpperCase().match(/\/([A-Z]{2})$/)||[])[1]||'';}
  const result=etas.map(e=>Object.assign({},e));
  for(let i=0;i<result.length;i++){
    if(result[i].datetime)continue;
    const originPoint=i===0?origin:destinations[i-1];
    const destination=destinations[i];
    const dist=km.get(uf(originPoint)+'>'+uf(destination));
    // Distância/cálculo são referência operacional aproximada, NÃO SLA.
    const tentative=dist ? Math.max(180,Math.ceil((dist/48+Math.max(4,Math.ceil(dist/1000)*8))*2)*30) : 1440;
    const prevDate=i===0?etaOrigem:planTimestamp_(result[i-1].datetime);
    const fixedFromPE=String(origin||'').trim().toUpperCase()==='PETLOG/PE' &&
      Object.values(PLAN_FIXED_).some(day=>day.some(item=>planRouteKey_('PetLog/PE',item[2])===planRouteKey_(origin,destinations)));
    const fixedMinutes={ 'PETLOG12/AL':510, 'PETLOG17/SE':870, 'PETLOG07/BA':1890,
      'PETLOG10/PB':450, 'PETLOG13/RN':810, 'PETLOG14/CE':1890 };
    const fixedOff=fixedFromPE?fixedMinutes[String(destination||'').toUpperCase()]:null;
    const fixedDate=fixedOff?new Date(etaOrigem.getTime()+fixedOff*60000):null;
    let estimate=(fixedDate&&fixedDate>prevDate)?fixedDate:new Date(prevDate.getTime()+tentative*60000);
    const next=result.slice(i+1).find(e=>e.datetime);
    if(next){
      const latest=new Date(planTimestamp_(next.datetime).getTime()-60*60000);
      if(estimate>=latest && latest>prevDate)estimate=latest;
    }
    result[i]={datetime:Utilities.formatDate(estimate,PLAN_TZ_,"yyyy-MM-dd'T'HH:mm"),samples:0,
      warning:(fixedDate&&fixedDate>prevDate)
        ?'ETA PROVISÓRIO baseado no padrão operacional das rotas fixas; confira antes de cadastrar.'
        :dist
          ?`ETA PROVISÓRIO baseado em ${dist} km (${uf(originPoint)}→${uf(destination)}) e margem de parada; confira antes de cadastrar.`
          :'ETA PROVISÓRIO de 24h por trecho, sem histórico/distância; confira antes de cadastrar.'};
  }
  return result;
}
function planDayDefaults_(week){const out=[];for(let d=0;d<6;d++)for(const [direction,type,ds] of PLAN_FIXED_[d])out.push({key:`FIXA:${planDateAdd_(week,d)}:${direction}`,coleta:planDateAdd_(week,d),direction,origin:'PetLog/PE',destinations:ds,tipologia:type,etaOrigem:planDateAdd_(week,d)+'T22:30'});return out;}
function planSavedEtas_(value,count){
  if(value instanceof Date&&count===1&&!isNaN(value))return [Utilities.formatDate(value,PLAN_TZ_,"yyyy-MM-dd'T'HH:mm")];
  const parts=String(value||'').split('|').map(x=>x.trim()).filter(Boolean);
  if(parts.length!==count)return null;
  try{return parts.map(x=>Utilities.formatDate(Utilities.parseDate(x,PLAN_TZ_,'dd/MM/yyyy HH:mm'),PLAN_TZ_,"yyyy-MM-dd'T'HH:mm"));}
  catch(_){return null;}
}
function planPreviewRows_(week,records,logs,acompIndex){const keys=new Map(logs.map(x=>[String(x.v[0]),x.v]));const ac=acompIndex||planAcompIndex_();return planDayDefaults_(week).map(x=>{
  const eta=planTimestamp_(x.etaOrigem);const existing=keys.get(x.key);
  const inCsv=existing?records.find(r=>r.protocol===String(existing[1])&&planRealCsvRecord_(r)):records.find(r=>planRealCsvRecord_(r)&&planCsvDate_(r.coleta)===x.coleta && planRouteKey_(r.origin,r.destinations)===planRouteKey_(x.origin,x.destinations));
  const loggedDestinations=existing?String(existing[5]||'').split('|').map(v=>v.trim()).filter(Boolean):[];
  const origin=inCsv?inCsv.origin:existing&&String(existing[4]||'').trim()||x.origin;
  const destinations=inCsv?inCsv.destinations:loggedDestinations.length?loggedDestinations:x.destinations;
  const tipologia=inCsv?inCsv.tipologia:existing&&String(existing[6]||'').trim()||x.tipologia;
  const routeConflict=existing&&String(existing[9])!=='CANCELADA'&&!inCsv?records.find(r=>planRealCsvRecord_(r)&&r.protocol!==String(existing[1])&&planCsvDate_(r.coleta)===x.coleta&&planRouteKey_(r.origin,r.destinations)===planRouteKey_(origin,destinations)):null;
  const etas=planHistoricalEtas_(origin,destinations,eta,records);
  const originActual=(inCsv&&inCsv.eta instanceof Date)?Utilities.formatDate(inCsv.eta,PLAN_TZ_,"yyyy-MM-dd'T'HH:mm"):x.etaOrigem;
  const etaActual=inCsv?inCsv.etas.slice(0,destinations.length).map(dt=>dt instanceof Date?Utilities.formatDate(dt,PLAN_TZ_,"yyyy-MM-dd'T'HH:mm"):'' ):(existing&&planSavedEtas_(existing[7],destinations.length))||etas.map(v=>v.datetime);
  const protocol=existing?String(existing[1]):inCsv?inCsv.protocol:'';
  const acRows=ac.get(protocol.toUpperCase())||[];
  const realCount=acRows.filter(r=>r.real).length;
  const duplicated=existing&&String(existing[9])!=='CANCELADA'&&realCount>1;
  const displaced=existing&&String(existing[9])!=='CANCELADA'&&acRows.length>1&&realCount===1;
  const incomplete=existing&&String(existing[9])!=='CANCELADA'&&(!inCsv||!planHasRealAcomp_(ac,protocol));
  const alerta=duplicated?`${protocol} possui mais de uma viagem real na ACOMPANHAMENTO (linhas ${acRows.map(r=>r.row).join(', ')}). Corrija a duplicidade antes de editar.`:displaced?`${protocol} já foi criada na linha ${acRows.find(r=>r.real).row}; a reserva na linha ${acRows.find(r=>!r.real).row} continua vazia. Não será criada outra viagem com esse número.`:routeConflict?`${protocol} está ausente, mas ${routeConflict.protocol} já tem a mesma data e rota na CSV. Confira se a viagem extra substituiu esta programação; o sistema não criará uma duplicata.`:incomplete?`${protocol} consta no controle, mas falta na CSV ou na ACOMPANHAMENTO. Use Gerar viagens restantes para reparar.`:'';
  return {...x,origin,destinations,tipologia,etaOrigem:originActual,etasp:etas,etas:etaActual,status:duplicated?'DUPLICADA':routeConflict?'CONFLITO_ROTA':incomplete?'INCOMPLETA':existing?String(existing[9]):inCsv?'JA_EXISTE':'NOVA',protocol,alerta,deslocada:!!displaced};
 });}
function planEffectiveTrips_(){return typeof getEffectiveMonitorTrips_==='function'?getEffectiveMonitorTrips_():getMonitorTrips_();}
function planCheckRevision_(protocol,payload,trip){if(typeof assertTripRevision_==='function')assertTripRevision_(trip||{protocol},payload||{});}
function planTouchRevision_(protocol){try{if(typeof touchTripRevision_==='function')touchTripRevision_(protocol);}catch(error){if(typeof invalidateOperationMemo_==='function')invalidateOperationMemo_();console.error('REVISION_AFTER_COMMIT',protocol,String(error.message||error));}}
function consultarProgramacaoFrotas(payload){const started=Date.now(),p=payload||{},week=planWeekStart_(p.semana||'');const csv=planCsvRecords_(),logs=planLogs_(planLog_(false)),ac=planAcompIndex_(),trips=new Map(planEffectiveTrips_().map(t=>[t.protocol,t]));const rows=planPreviewRows_(week,csv,logs,ac).map(t=>{const entry=logs.find(x=>String(x.v[1])===t.protocol);return {...t,observacoes:entry?String(entry.v[13]||''):'',revision:t.protocol&&typeof tripRevision_==='function'?tripRevision_(trips.get(t.protocol)||t.protocol):''};});return {ok:true,semana:week,programacao:rows,bases:planBases_(),historico:csv.length,timings:{totalMs:Date.now()-started}};}
function consultarBasesCadastroPetLove(){return {ok:true,bases:planBases_()};}
function planFixedDate_(coleta){
  const date=String(coleta||'');
  if(!/^\d{4}-\d\d-\d\d$/.test(date)||planDateAdd_(date,0)!==date)throw Error('Escolha uma data válida.');
  return {coleta:date,dow:new Date(date+'T12:00:00Z').getUTCDay()};
}
function consultarModelosDiaPetLove(payload){
  const {coleta,dow}=planFixedDate_((payload||{}).coleta);
  return {ok:true,coleta,modelos:(PLAN_FIXED_[dow]||[]).map(t=>({modelo:t[0],tipologia:t[1],origem:'PetLog/PE',destinos:t[2]}))};
}
/** Reconhece SOMENTE a fórmula antiga de pré-programação D:G da CSV.
 * O operador autorizou substituí-la ao cadastrar novas viagens. Não altera
 * histórico nem fórmulas calculadas de outras colunas.
 */
function planLegacyRouteFormula_(formula,row){
  const f=String(formula||'').replace(/\s+/g,'').replace(/\$/g,'').toUpperCase().replace(/_XLFN\./g,'');
  const matched=/^=(?:(?:SEERRO|IFERROR)\()?(?:PROCX|XLOOKUP)\(B(\d+)[;,]/.exec(f);
  return !!(matched&&Number(matched[1])===Number(row)&&/BASEROTAS['"]?!/.test(f));
}
/** Reutiliza linha sem protocolo que contenha apenas fórmulas-modelo autorizadas.
 * Fórmulas D:G referentes à BASE ROTAS e à mesma linha são substituíveis.
 * Conteúdos manuais, outras fórmulas em colunas de entrada, protocolos e
 * fórmulas distintas continuam protegidos. Não cria registros no diagnóstico.
 */
function planSlotKey_(sh,kind){return 'petlove.plan.slot.'+sh.getParent().getId()+'.'+sh.getSheetId()+'.'+kind;}
function planSlotHint_(sh,kind,start){try{const row=Number(CacheService.getScriptCache().get(planSlotKey_(sh,kind)));return Number.isInteger(row)&&row>=start&&row<=sh.getMaxRows()?row:0;}catch(_){return 0;}}
function planSaveSlotHint_(sh,kind,row){try{CacheService.getScriptCache().put(planSlotKey_(sh,kind),String(row),600);}catch(_){/* índice opcional, toda linha candidata é validada */}}
function planSafeCsvRow_(sh,commit,targetProtocol){
  const start=2,max=sh.getMaxRows(),width=Math.max(28,Math.min(48,sh.getLastColumn()));
  const inputs=new Set([1,4,5,6,7,8,12,16,17,18,19,20,21,22]);
  const skipExamples=[];let skipped=0;
  const colName=(n)=>{let s='';for(;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
  const target=String(targetProtocol||'').trim().toUpperCase();
  const matches=target?sh.getRange(start,1,max-start+1,1).getDisplayValues().map((v,i)=>String(v[0]||'').trim().toUpperCase()===target?start+i:0).filter(Boolean):[];
  if(matches.length>1)throw Error(`${target} aparece mais de uma vez na CSV; corrija a duplicidade antes de continuar.`);
  const hint=!matches.length&&commit?planSlotHint_(sh,'csv',start):0,blocks=[];
  if(matches.length)blocks.push([matches[0],1]);
  else{if(hint)blocks.push([hint,1]);for(let offset=start;offset<=max;offset+=100)blocks.push([offset,Math.min(100,max-offset+1)]);}
  for(const [offset,n] of blocks){
    const range=sh.getRange(offset,1,n,width);
    const displayed=range.getDisplayValues(),formulas=range.getFormulas();
    for(let i=0;i<n;i++){
      const row=offset+i,replaceable=[];let reason='';
      for(let j=0;j<width;j++){
        const col=j+1,f=String(formulas[i][j]||''),v=String(displayed[i][j]||'').trim();
        if(f){
          if(col>=4&&col<=7&&planLegacyRouteFormula_(f,row)){
            replaceable.push(colName(col)+row);continue;
          }
          if(inputs.has(col)){reason=colName(col)+row;break;}
          // Fórmulas calculadas próprias de outras colunas são preservadas.
          continue;
        }
        // O: resultado expandido pela fórmula de N; não é edição manual.
        const spill=(col===15&&!!formulas[i][13]);
        if(v&&!spill&&!(col===1&&target&&v.toUpperCase()===target)){reason=colName(col)+row;break;}
      }
      if(!reason)return {row,appended:false,skipped,examples:skipExamples,replaceable};
      if(matches.length)throw Error(`${target}: a linha reservada CSV!${row} contém dados em ${reason}; nada foi sobrescrito.`);
      skipped++;
      if(skipExamples.length===8)skipExamples.shift();
      skipExamples.push(reason);
    }
  }
  const newRow=max+1;
  if(commit)sh.insertRowsAfter(max,1);
  return {row:newRow,appended:true,skipped,examples:skipExamples,replaceable:[]};
}
function planEmptyRow_(sh,start,col,targetProtocol){
  // ACOMPANHAMENTO: linhas com fórmulas-modelo podem estar disponíveis mesmo
  // quando getLastRow() inclui centenas de linhas preformatadas. AB em diante
  // pertence ao financeiro e não impede ocupar a linha operacional.
  if(targetProtocol){
    const matches=planAcompIndex_().get(String(targetProtocol).toUpperCase())||[];
    if(matches.length>1)throw Error(`${targetProtocol} aparece mais de uma vez na ACOMPANHAMENTO; corrija a duplicidade antes de continuar.`);
    if(matches.length){if(matches[0].real)throw Error(`${targetProtocol} já possui viagem na ACOMPANHAMENTO.`);return matches[0].row;}
  }
  const max=sh.getMaxRows(),width=Math.max(col,Math.min(27,sh.getLastColumn()));
  // A linha em cache pode estar abaixo de uma lacuna criada pelo financeiro
  // ou por uma limpeza manual. Varra do topo para usar a primeira linha livre.
  const blocks=[];
  for(let offset=start;offset<=max;offset+=100)blocks.push([offset,Math.min(100,max-offset+1)]);
  for(const [offset,n]of blocks){
  const rg=sh.getRange(offset,1,n,width),values=rg.getDisplayValues(),formulas=rg.getFormulas();
  for(let i=0;i<n;i++){
    if(String(values[i][col-1]||'').trim()||formulas[i][col-1])continue;
    let occupied=false;
    for(let j=0;j<width;j++){
      const v=String(values[i][j]||'').trim(),f=formulas[i][j];
      if(!f&&v){
        const c=j+1;
        const parent=({15:14,17:16,18:16,20:19,21:19,22:19,44:43,45:43,48:47})[c];
        if(parent&&formulas[i][parent-1])continue;
        occupied=true;break;
      }
    }
    if(!occupied)return offset+i;
  }
  }
  sh.insertRowsAfter(max,1);return max+1;
}
function planReadRow_(sh,row,width){const rg=sh.getRange(row,1,1,width);return {values:rg.getValues()[0],shown:rg.getDisplayValues()[0],formulas:rg.getFormulas()[0],formats:rg.getNumberFormats()[0]};}
function planAssertRow_(sheet,row,cols,allowFormulas){const snapshot=planReadRow_(sheet,row,Math.max(...cols));for(const col of cols){const v=String(snapshot.shown[col-1]||'').trim(),f=snapshot.formulas[col-1];if((v&&!f)||(f&&!allowFormulas))throw Error(`${sheet.getName()}!linha ${row}, coluna ${col} está ocupada. Operação interrompida.`);}}
function planSnapshots_(sh,cells){const byRow={};cells.forEach(([r,c])=>(byRow[r]||(byRow[r]=[])).push(c));const out=[];for(const [r,cols]of Object.entries(byRow)){const snapshot=planReadRow_(sh,+r,Math.max(...cols));cols.forEach(c=>out.push({sh,row:+r,col:c,formula:snapshot.formulas[c-1],value:snapshot.values[c-1],format:snapshot.formats[c-1]}));}return out;}
/** Agrupa somente colunas adjacentes explicitamente pertencentes ao módulo. */
function planSparseWrite_(sh,row,updates,method){const entries=Object.entries(updates).map(([c,v])=>[+c,v]).sort((a,b)=>a[0]-b[0]);for(let i=0;i<entries.length;){let end=i+1;while(end<entries.length&&entries[end][0]===entries[end-1][0]+1)end++;const part=entries.slice(i,end),rg=sh.getRange(row,part[0][0],1,part.length);rg[method||'setValues']([part.map(x=>x[1])]);i=end;}}
function planRestore_(saved){const groups=[];saved.forEach(x=>{let g=groups.find(y=>y.sh===x.sh&&y.row===x.row);if(!g){g={sh:x.sh,row:x.row,values:{},formats:{}};groups.push(g);}g.values[x.col]=x.formula||x.value; if(x.format)g.formats[x.col]=x.format;});groups.reverse().forEach(g=>{planSparseWrite_(g.sh,g.row,g.formats,'setNumberFormats');planSparseWrite_(g.sh,g.row,g.values);});}
/** Valida as formulas novas ANTES de registrar a viagem no historico.
 * No Apps Script, algumas planilhas pt-BR aceitam nomes em ingles no setFormula,
 * porem exigem ponto e virgula. Prioridade e sempre a forma SEERRO/PROCX;
 * a forma canonica inglesa COM PONTO E VIRGULA so e usada se a localizada
 * retornar erro no proprio Google Sheets. Nunca usa virgulas na formula.
 */
/** Evita #NAME? em setFormula() de planilhas pt-BR: inglês + ponto e vírgula. */
function planFormulaParaAppsScript_(formula) {
  return String(formula || '')
    .replace(/\bSEERRO\s*\(/gi, 'IFERROR(')
    .replace(/\bPROCX\s*\(/gi, 'XLOOKUP(');
}
function planValidarFormulasNovas_(sh,row,cols){
  const invalida=/^#(?:ERROR!|ERRO!|NAME\?|NOME\?|REF!|VALUE!|VALOR!|NUM!|NÚM!|N\/A|N\/D)/i;
  SpreadsheetApp.flush();
  const width=Math.max(...cols),rg=sh.getRange(row,1,1,width);
  const shown=rg.getDisplayValues()[0],formulas=rg.getFormulas()[0];
  let substituidas=0;
  for(const col of cols){
    const exibido=String(shown[col-1]||'').trim();
    if(!invalida.test(exibido))continue;
    const original=formulas[col-1];
    // Compatibilidade entre traducoes do editor visual e setFormula do Apps Script.
    const canonica=String(original||'').replace(/\bSEERRO\(/gi,'IFERROR(').replace(/\bPROCX\(/gi,'XLOOKUP(');
    if(canonica!==original && !canonica.includes(',')){
      sh.getRange(row,col).setFormula(canonica);substituidas++;
    }
  }
  if(substituidas)SpreadsheetApp.flush();
  const finalShown=substituidas?rg.getDisplayValues()[0]:shown;
  for(const col of cols){
    const exibido=String(finalShown[col-1]||'').trim();
    if(invalida.test(exibido)){
      throw Error(`Formula gerada com erro em ${sh.getName()}!linha ${row}, coluna ${col} (${exibido}). Gravação interrompida para impedir #ERROR! e duplicação de viagens.`);
    }
  }
}
// A célula L da CSV precisa ser TEXTO antes de receber o valor literal 3/4.
// Caso contrário, o Sheets pode convertê-lo em 03/04/2026 (serial 46115).
function planGravarTipologiaTexto_(celula,valor){
  const esperado=String(valor||'').trim();
  celula.setNumberFormat('@');
  celula.setValue(esperado);
  SpreadsheetApp.flush();
  if(String(celula.getDisplayValue()||'').trim()!==esperado){
    throw Error('Tipologia convertida indevidamente em '+celula.getA1Notation()+'. Verifique o formato TEXTO.');
  }
}
function planFillCsv_(rec,row,eta,etas){const {sh}=planCsvLayout_();const updates={1:rec.protocol,4:rec.origin,5:rec.destinations[0]||'',6:rec.destinations[1]||'',7:rec.destinations[2]||'',8:rec.destinations[3]||'',12:rec.tipologia,16:planTimestamp_(Utilities.formatDate(eta,PLAN_TZ_,'yyyy-MM-dd')+' 00:00'),17:eta,18:planTimestamp_(Utilities.formatDate(eta,PLAN_TZ_,'yyyy-MM-dd')+' 00:00').getTime()+86400000,19:etas[0]||'',20:etas[1]||'',21:etas[2]||'',22:etas[3]||''};
  // CPT à meia-noite seguinte, independentemente do ETA na origem
  updates[18]=new Date(planTimestamp_(Utilities.formatDate(eta,PLAN_TZ_,'yyyy-MM-dd')+' 00:00').getTime()+86400000);
  // Somente D:G com PROCX/XLOOKUP(Blinha; BASE ROTAS...) podem ser trocadas.
  // Qualquer valor fixo ou outra fórmula em campo de entrada bloqueia a operação.
  const before=planReadRow_(sh,row,28);
  for(const col of Object.keys(updates).map(Number)){
    const f=before.formulas[col-1],v=String(before.shown[col-1]||'').trim();
    if(f&&col>=4&&col<=7&&planLegacyRouteFormula_(f,row))continue;
    if(f||(v&&!(col===1&&v.toUpperCase()===String(rec.protocol).toUpperCase())))throw Error(`CSV!linha ${row}, coluna ${col} está ocupada. Operação interrompida.`);
  }
  const snapshots=Object.keys(updates).map(c=>({sh,row,col:+c,formula:before.formulas[c-1],value:before.values[c-1],format:before.formats[c-1]}));
  try{
    // Fórmulas de CSV I,K,N,W:AB são individuais; modelo explícito por linha nova.
    const computed={
      9:`=SEERRO(PROCX(J${row};LEVANTAMENTO!B:B;LEVANTAMENTO!A:A);"")`,
      11:csvFrotistaFormula_(row),
      14:csvCarretasFormula_(row),
      23:`=SEERRO(PROCX(D${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
      24:`=SEERRO(PROCX(E${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
      25:`=SEERRO(PROCX(F${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
      26:`=SEERRO(PROCX(G${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
      27:`=SEERRO(PROCX(H${row};'BASE END'!B:B;'BASE END'!C:C);"")`
    };
    const writes={...updates};
    for(const [col,f] of Object.entries(computed)){
      const c=+col;
      if(before.formulas[c-1]||String(before.shown[c-1]||'').trim())continue;
      snapshots.push({sh,row,col:c,formula:before.formulas[c-1],value:before.values[c-1],format:before.formats[c-1]});
      writes[c]=planFormulaParaAppsScript_(f);
    }
    sh.getRange(row,12).setNumberFormat('@');
    planSparseWrite_(sh,row,writes);
    sh.getRange(row,16).setNumberFormat('dd/MM/yyyy');sh.getRange(row,17,1,6).setNumberFormat('dd/MM/yyyy HH:mm');
    planValidarFormulasNovas_(sh,row,Object.keys(computed).map(Number));
    if(String(sh.getRange(row,12).getDisplayValue()||'').trim()!==String(rec.tipologia).trim())throw Error('Tipologia convertida indevidamente na CSV.');
  }catch(err){planRestore_(snapshots);throw err;}
  return snapshots;
}
function planAcompServiceFormula_(row,reversa){
  const lookup=`PROCX(A${row};CSV!A:A;CSV!C:C)`;
  return `=SEERRO(${reversa?'"[REV] "&':''}${lookup};"")`;
}
function planFillAcomp_(rec,row){const sh=getProgramSheet_();const p=rec.protocol; const formula={
    // B (CARGA DT / ROTA) é preenchida pelo financeiro: nunca inventar fórmula.
    3:planAcompServiceFormula_(row,rec.reversa===true),
    4:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!D:D);"")`,
    5:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!E:E);"")`,
    6:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!F:F);"")`,
    7:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!G:G);"")`,
    8:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!H:H);"")`,
    9:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!I:I);"")`,
    10:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!J:J);"")`,
    11:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!K:K);"")`,
    12:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!L:L);"")`,
    13:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!M:M);"")`,
    14:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!N:O);"")`,
    16:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!P:R);"")`,
    19:`=SEERRO(PROCX(A${row};CSV!A:A;CSV!S:V);"")`,
    23:`=SEERRO(PROCX(D${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
    24:`=SEERRO(PROCX(E${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
    25:`=SEERRO(PROCX(F${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
    26:`=SEERRO(PROCX(G${row};'BASE END'!B:B;'BASE END'!C:C);"")`,
    27:`=SEERRO(PROCX(H${row};'BASE END'!B:B;'BASE END'!C:C);"")`
  };
  const anchorCols=Object.keys(formula).map(Number);
  const before=planReadRow_(sh,row,48);
  const current=String(before.shown[0]||'').trim();
  if(before.formulas[0]||(current&&current.toUpperCase()!==String(p).toUpperCase()))throw Error('ACOMPANHAMENTO: linha já contém outro protocolo.');
  if(current){
    const statusCol=headerIdx_(getHeaderMap_(sh,4),['STATUS'],true)+1;
    // Apenas B:AA precisa estar livre; AB:AV pode conter dados do financeiro.
    for(let col=2;col<=27;col++){
      const value=String(before.shown[col-1]||'').trim(),formula=before.formulas[col-1];
      if(!value||formula)continue;
      if(col===statusCol&&/^(AG\.? PROGRAMAÇÃO|AG\.? PROGRAMACAO)$/i.test(value))continue;
      const parent=({15:14,17:16,18:16,20:19,21:19,22:19,44:43,45:43,48:47})[col];
      if(parent&&before.formulas[parent-1])continue;
      throw Error(`ACOMPANHAMENTO!linha ${row}, coluna ${col} contém dados; o protocolo ${p} não será sobrescrito.`);
    }
  }
  // Sem sobrescrever dados manuais financeiros; nas colunas de PROCX só alteramos linha sem protocolo.
  const snapshots=[1,...anchorCols].map(c=>({sh,row,col:c,formula:before.formulas[c-1],value:before.values[c-1],format:before.formats[c-1]}));
  try{
    // Falha explícita se existir valor fixo ocupando alguma fórmula necessária.
    for(const col of anchorCols)if(String(before.shown[col-1]||'').trim()&&!before.formulas[col-1])throw Error('ACOMPANHAMENTO: dado manual ocupa coluna '+col+' da linha '+row+'.');
    // Células de derramamento do PROCX nunca recebem valores diretos;
    // uma célula fixa ocupada nessas colunas bloquearia a fórmula.
    for (const [col,anchor] of [[15,14],[17,16],[18,16],[20,19],[21,19],[22,19]]) {
      // Valores exibidos por uma fórmula expansível anterior não são dados fixos.
      // Se não houver âncora, o valor é um bloqueio real.
      if (before.formulas[col-1] || (String(before.shown[col-1]||'').trim() && !before.formulas[anchor-1])) {
        throw Error(`ACOMPANHAMENTO!linha ${row}, coluna ${col} bloqueia fórmula expansível. Revise a linha.`);
      }
    }
    planSparseWrite_(sh,row,Object.fromEntries(Object.entries(formula).map(([c,f])=>[c,planFormulaParaAppsScript_(f)])));
    // Fórmulas financeiras individuais: herdar a expressão R1C1 mais próxima, somente na nova linha.
    const first=Math.max(5,row-35),n=Math.max(0,row-first);
    const financial=n?sh.getRange(first,30,n,18).getFormulasR1C1():[],inherited={};
    for(const col of [30,31,36,38,39,43,46,47]){
      if(before.formulas[col-1]||String(before.shown[col-1]||'').trim())continue;
      for(let k=financial.length-1;k>=0;k--){const candidate=financial[k][col-30];if(candidate&&candidate.indexOf('#REF!')===-1){snapshots.push({sh,row,col,formula:before.formulas[col-1],value:before.values[col-1],format:before.formats[col-1]});inherited[col]=candidate;break;}}
    }
    planSparseWrite_(sh,row,inherited,'setFormulasR1C1');
    sh.getRange(row,1).setValue(p);
    planValidarFormulasNovas_(sh,row,anchorCols);
    // Pós-condição: uma gravação jamais pode ser considerada concluída se as
    // fórmulas que ligam ACOMPANHAMENTO à CSV desaparecerem ou não forem salvas.
    const formulasGravadas=sh.getRange(row,1,1,Math.max(...anchorCols)).getFormulas()[0];
    const formulasAusentes=anchorCols.filter(col=>!formulasGravadas[col-1]);
    if(formulasAusentes.length)throw Error(`ACOMPANHAMENTO: fórmulas obrigatórias ausentes nas colunas ${formulasAusentes.join(', ')}.`);
  }catch(err){planRestore_(snapshots);throw err;}
  return snapshots;
}
function planWriteOne_(input,operator,allRecords){
  const baseSet=new Set(planBases_());
  const dests=(input.destinations||[]).map(x=>String(x||'').trim()).filter(Boolean);
  const origin=String(input.origin||'').trim(),tipologia=String(input.tipologia||'').trim();
  if(!baseSet.has(origin)||!dests.length||dests.length>4||dests.some(x=>!baseSet.has(x)))throw Error('Origem ou destino inexistente em BASE END (máximo de quatro destinos).');
  if(!['TRUCK','TOCO','3/4','CARRETA','BITREM','RODOTREM','9 EIXOS'].includes(tipologia.toUpperCase()))throw Error('Tipologia inválida.');
  const eta=planTimestamp_(input.etaOrigem);
  const nowDay=planDateKey_(eta);
  const etas=(input.etas||[]).slice(0,dests.length).map(x=>planTimestamp_(x));
  if(etas.length!==dests.length||etas.some(x=>x<=eta))throw Error('Informe os ETAs de todos os destinos, após o ETA da origem.');
  for(let i=1;i<etas.length;i++)if(etas[i]<=etas[i-1])throw Error('Os ETAs precisam seguir a ordem das bases.');
  const duplicate=allRecords.find(r=>planCsvDate_(r.coleta)===nowDay&&planRouteKey_(r.origin,r.destinations)===planRouteKey_(origin,dests));
  if(duplicate&&input.repairProtocol)throw Error(`${input.repairProtocol}: a rota/data já pertence a ${duplicate.protocol}. Confira a programação antes de reparar.`);
  if(duplicate&&input.key&&String(input.key).startsWith('FIXA:'))return {skipped:true,protocol:duplicate.protocol,why:'Rota/data já existe no CSV'};
  if(duplicate&&input.preventSameRoute!==false)throw Error(`VIAGEM_DUPLICADA: ${duplicate.protocol} já tem o mesmo dia, origem e destinos. Confirme para cadastrar outra viagem extra.`);
  const key=input.key||'EXTRA:'+Utilities.getUuid();
  // Não usar o maior PETL digitado antecipadamente em linhas sem viagem.
  const protocol=input.repairProtocol?String(input.repairProtocol).toUpperCase():planNextProtocol_(allRecords);
  if(!/^PETL\d+$/.test(protocol))throw Error('Protocolo de reparo inválido.');
  const csv=planCsvLayout_().sh,ac=getProgramSheet_();
  const csvSlot=planSafeCsvRow_(csv,true,protocol);const rowCsv=csvSlot.row,rowAc=planEmptyRow_(ac,5,1,protocol);
  const rec={...input,key,protocol,origin,destinations:dests,tipologia,etaOrigem:input.etaOrigem,etas:input.etas};
  let s1=[],s2=[];
  try{
    s1=planFillCsv_(rec,rowCsv,eta,etas);
    s2=planFillAcomp_(rec,rowAc);
    // NOTA: o IMPORTRANGE na planilha externa pode demorar; sincronização 5min cuidará disso.
    if(!input.repairLogRow){
      const log=planLog_(true);
      log.getRange(log.getLastRow()+1,7).setNumberFormat('@');
      log.appendRow([key,protocol,nowDay,input.direction||'EXTRA',origin,dests.join(' | '),tipologia,etas.map(planTimeText_).join(' | '),operator,'AGUARDANDO_CONFIRMACAO',new Date(),'','',String(input.observacoes||'')]);
    }
    const old=allRecords.findIndex(r=>r.protocol===protocol);
    const record={protocol,origin,destinations:dests,coleta:planTimestamp_(Utilities.formatDate(eta,PLAN_TZ_,'yyyy-MM-dd')+' 00:00'),eta,etas};
    if(old>=0)allRecords[old]=record;else allRecords.push(record);
    planSaveSlotHint_(csv,'csv',rowCsv+1);planSaveSlotHint_(ac,'acomp',rowAc+1);
    planTouchRevision_(protocol);
    return {skipped:false,protocol};
  }catch(e){try{if(s2.length)planRestore_(s2);if(s1.length)planRestore_(s1);}catch(rollback){throw Error(e.message+'; reversão incompleta: '+rollback.message);}throw e;}
}
function planRepairOne_(item,entry,operator,records){
  const protocol=String(entry.v[1]||'').trim().toUpperCase();
  if(!/^PETL\d+$/.test(protocol)||String(entry.v[9])==='CANCELADA')throw Error('Registro de programação inválido para reparo.');
  const csvMatches=records.filter(r=>r.protocol.toUpperCase()===protocol&&planRealCsvRecord_(r));
  if(csvMatches.length>1)throw Error(`${protocol} está duplicado na CSV; nada foi alterado.`);
  const existing=csvMatches[0];
  if(existing){
    if(planCsvDate_(existing.coleta)!==item.coleta||planRouteKey_(existing.origin,existing.destinations)!==planRouteKey_(item.origin,item.destinations))throw Error(`${protocol}: CSV diverge da programação. Confira manualmente antes de reparar.`);
    const ac=planAcompIndex_();if(planHasRealAcomp_(ac,protocol))return {protocol,repaired:false};
    const row=planEmptyRow_(getProgramSheet_(),5,1,protocol);
    planFillAcomp_({...item,protocol,origin:existing.origin,destinations:existing.destinations,tipologia:existing.tipologia},row);
    planSaveSlotHint_(getProgramSheet_(),'acomp',row+1);planTouchRevision_(protocol);
    return {protocol,repaired:true};
  }
  const result=planWriteOne_({...item,repairProtocol:protocol,repairLogRow:entry.row},operator,records);
  return {protocol:result.protocol,repaired:!result.skipped};
}
/** Confirma somente modelos fixos existentes da semana, sem alterar status operacional.
 * As chaves, protocolos e rotas precisam coincidir com os dados já salvos na CSV.
 * CANCELADA e CONFIRMADA ficam intactas; não cria nem apaga viagem alguma.
 */
function planConfirmFixedWeek_(logSheet,week,operator,csvRecords){
  const templates=new Map(planDayDefaults_(week).map(x=>[x.key,x]));
  const csvByProtocol=new Map(csvRecords.map(r=>[r.protocol,r]));
  const toConfirm=[];
  // Primeiro valida todos os candidatos; nenhum status é modificado se houver
  // divergência de protocolo, origem, destinos ou data de coleta.
  for(const entry of planLogs_(logSheet)){
    const key=String(entry.v[0]||'');
    if(!templates.has(key) || String(entry.v[9]||'')!=='AGUARDANDO_CONFIRMACAO')continue;
    const tpl=templates.get(key),protocol=String(entry.v[1]||'');
    const record=csvByProtocol.get(protocol);
    // Em geração por lotes, um registro antigo pode estar aguardando reparo.
    // Confirme apenas depois de a viagem real existir; divergência real bloqueia.
    if(!record || !planRealCsvRecord_(record))continue;
    if(planCsvDate_(record.coleta)!==tpl.coleta ||
       planRouteKey_(record.origin,record.destinations)!==planRouteKey_(tpl.origin,tpl.destinations)){
      throw Error('Confirmação bloqueada: '+key+' / '+protocol+' não corresponde à viagem fixa na CSV.');
    }
    toConfirm.push(entry);
  }
  for(const entry of toConfirm){
    logSheet.getRange(entry.row,9,1,4).setValues([[operator,'CONFIRMADA',entry.v[10],new Date()]]);
  }
  return toConfirm.length;
}
/** Confirma somente os modelos fixos já cadastrados (uso excepcional no editor).
 * Não modifica CSV, ACOMPANHAMENTO ou MONITORAMENTO. Nunca confirma canceladas.
 */
function confirmarSemanaFixaExistentePetLove(semana){
  const week=planWeekStart_(semana||''),lock=LockService.getScriptLock();
  lock.waitLock(30000);
  try{
    const sh=planLog_(false);
    if(!sh)return {ok:true,semana:week,confirmed:0};
    const count=planConfirmFixedWeek_(sh,week,'CONFIRMAÇÃO AUTOMÁTICA DA PROGRAMAÇÃO',planCsvRecords_());
    return {ok:true,semana:week,confirmed:count};
  }finally{lock.releaseLock();}
}
function gerarProgramacaoSemanalPetLove(payload){const p=payload||{},operator=p.operator?planSafeOperator_(p.operator):'AGENDAMENTO AUTOMÁTICO';const week=planWeekStart_(p.semana||'');const lock=LockService.getScriptLock();lock.waitLock(30000);
  let result;try{
    const records=planCsvRecords_(),log=planLog_(true),logs=planLogs_(log),byKey=new Map(logs.map(x=>[String(x.v[0]),x]));
    const items=planPreviewRows_(week,records,logs),created=[],repaired=[],skipped=[],errors=[];
    const maxBatch=Math.max(1,Math.min(3,Math.floor(Number(p.batchSize)||3)));
    let attempted=0;
    for(const item of items){if(attempted>=maxBatch)break;if(!['NOVA','INCOMPLETA'].includes(item.status)){skipped.push({key:item.key,protocol:item.protocol||'',motivo:item.status});continue;}
      if(item.etas.some(x=>!x)){errors.push({key:item.key,erro:'Horário sem histórico. Use o cadastro manual e revise a programação.'});continue;}
      attempted++;
      try {if(item.status==='INCOMPLETA'){
        const entry=byKey.get(item.key);if(!entry)throw Error('Registro de controle não encontrado.');
        const r=planRepairOne_(item,entry,operator,records);
        if(r.repaired)repaired.push({key:item.key,protocol:r.protocol});
      }else{
        const r=planWriteOne_(item,operator,records);
        if(r.skipped)skipped.push({key:item.key,protocol:r.protocol,motivo:r.why});else created.push({key:item.key,protocol:r.protocol});
      }}
      catch(e){errors.push({key:item.key,erro:e.message});break;} // Uma falha interrompe o lote: não repetir em outras rotas.
    }
    // Confirmar automaticamente os modelos fixos da semana, incluindo aqueles
    // cadastrados em lotes anteriores. Não inicia viagem no MONITORAMENTO.
    // Em caso de erro na geração, manter pendências para análise antes de confirmar.
    let confirmed=0;
    if(errors.length===0){
      try{confirmed=planConfirmFixedWeek_(log,week,operator,records);}
      catch(e){errors.push({key:'CONFIRMACAO_SEMANAL',erro:e.message});}
    }
    result={ok:errors.length===0,semana:week,created,repaired,skipped,errors,confirmed};
  }finally{lock.releaseLock();}
  // O IMPORTRANGE é assíncrono: o gatilho normal fará a propagação, não inventamos sucesso imediato.
  return result;
}
function gerarProgramacaoQuintaPetLove(){
  return {ok:true,skipped:'Cadastro automático desativado; use Frotas > Programação semanal.'};
}
function desinstalarGatilhoSemanalPetLove(){assertAdminContext_();const handler='gerarProgramacaoQuintaPetLove';let removidos=0;ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===handler).forEach(t=>{ScriptApp.deleteTrigger(t);removidos++;});return {ok:true,removidos};}
function instalarGatilhoSemanalPetLove(){throw Error('Cadastro automático desativado. Use Frotas > Programação semanal.');}
function cadastrarViagemFixaPetLove(payload){
  const p=payload||{},operator=planSafeOperator_(p.operator),{coleta,dow}=planFixedDate_(p.coleta);
  const modelo=String(p.modelo||''),tpl=(PLAN_FIXED_[dow]||[]).find(t=>t[0]===modelo);
  if(!tpl)throw Error('Não existe rota fixa desse modelo no dia selecionado.');
  if(String(p.origin)!=='PetLog/PE'||String(p.tipologia).toUpperCase()!==tpl[1].toUpperCase()||JSON.stringify(p.destinations)!==JSON.stringify(tpl[2])||p.reversa===true)throw Error('A rota fixa foi alterada. Selecione novamente o modelo do dia.');
  if(String(p.etaOrigem||'').slice(0,10)!==coleta)throw Error('O ETA na origem deve ser no dia selecionado.');
  const lock=LockService.getScriptLock();lock.waitLock(30000);
  try{
    const key=`FIXA:${coleta}:${modelo}:${Utilities.getUuid()}`;
    return {ok:true,...planWriteOne_({...p,key,direction:modelo,repairProtocol:'',repairLogRow:0,reversa:false,preventSameRoute:true},operator,planCsvRecords_())};
  }finally{lock.releaseLock();}
}
function cadastrarViagemExtraPetLove(payload){const p=payload||{},operator=planSafeOperator_(p.operator),reversa=p.reversa===true;const lock=LockService.getScriptLock();lock.waitLock(30000);try{return {ok:true,...planWriteOne_({...p,reversa,repairProtocol:'',repairLogRow:0,direction:reversa?'EXTRA_REVERSA':'EXTRA',key:'EXTRA:'+Utilities.getUuid()},operator,planCsvRecords_())};}finally{lock.releaseLock();}}
/** Eventos de alocação seguidos do seu desfazimento são apenas auditoria.
 * Eventos de operação, sequências incompletas e fontes desconhecidas bloqueiam
 * alterações estruturais, mesmo que o status tenha voltado para programação.
 */
function planAssertOnlyUndoneFleetEvents_(protocol,createdAt,events){
  const born=createdAt instanceof Date?createdAt.getTime():NaN;
  if(!Number.isFinite(born))throw Error('Data de criação do cadastro ausente; confira o histórico antes de editar ou desfazer.');
  let allocated=false;
  for(const event of events){
    if(String(event.protocol||'').trim().toUpperCase()!==protocol)continue;
    const at=event.recordedAt instanceof Date?event.recordedAt.getTime():Number(event.eventAtMs)||0;
    if(at&&at<born)continue; // O mesmo número pode ter sido usado por outra viagem já desfeita.
    const type=String(event.eventType||'').toUpperCase();
    if(String(event.source||'').toUpperCase()!=='DASHBOARD_FROTAS')throw Error('A viagem possui evento operacional e não pode ser editada ou desfeita.');
    if(type==='ALOCACAO_FROTA'&&!allocated)allocated=true;
    else if(type==='DESFAZER_ALOCACAO_FROTA'&&allocated)allocated=false;
    else throw Error('O histórico de alocação está incompleto; confira os eventos antes de editar ou desfazer.');
  }
  if(allocated)throw Error('Há uma alocação sem desfazimento registrado; confira os eventos antes de editar ou desfazer.');
}
function consultarCadastroViagemPetLove(payload){
  const protocol=String((payload||{}).protocol||'').trim().toUpperCase();
  if(!/^PETL\d+$/.test(protocol))throw Error('Protocolo inválido.');
  const matches=planLogs_(planLog_(false)).filter(x=>String(x.v[1]||'').toUpperCase()===protocol&&['AGUARDANDO_CONFIRMACAO','CONFIRMADA'].includes(String(x.v[9]||'')));
  if(matches.length!==1)throw Error('Cadastro ativo não encontrado ou duplicado. Atualize o Frotas.');
  const entry=matches[0],mon=planEffectiveTrips_().find(t=>t.protocol===protocol),source=findProgramTripByProtocol_(protocol);
  if(!mon||[mon,source].some(t=>t&&(!isProgrammedStatus_(t.status)||isFleetAssigned_(t))))throw Error('A viagem já foi alocada ou iniciada. Atualize o Frotas.');
  planAssertOnlyUndoneFleetEvents_(protocol,entry.v[10],getEvents_(getSpreadsheet_()));
  const csv=planCsvRecords_().filter(x=>x.protocol.toUpperCase()===protocol&&planRealCsvRecord_(x));
  if(csv.length!==1)throw Error('Viagem ausente ou duplicada na CSV. Confira antes de editar.');
  const dateInput=value=>value instanceof Date&&!isNaN(value.getTime())?Utilities.formatDate(value,PLAN_TZ_,"yyyy-MM-dd'T'HH:mm"):'';
  const r=csv[0],etas=r.etas.slice(0,r.destinations.length).map(dateInput);
  if(!dateInput(r.eta)||etas.some(x=>!x))throw Error('Horários da viagem incompletos na CSV. Confira antes de editar.');
  return {ok:true,protocol,key:String(entry.v[0]),modelo:String(entry.v[3]),revision:tripRevision_(mon),origin:r.origin,destinations:r.destinations,
    tipologia:r.tipologia,etaOrigem:dateInput(r.eta),etas,reversa:String(entry.v[3])==='EXTRA_REVERSA',
    observacoes:String(entry.v[13]||'')};
}
function atualizarProgramacaoPetLove(payload){const p=payload||{},operator=planSafeOperator_(p.operator),key=String(p.key||'');const lock=LockService.getScriptLock();lock.waitLock(30000);try{
  const sh=planLog_(false),entry=planLogs_(sh).find(x=>x.v[0]===key);if(!entry)throw Error('Programação não encontrada.');if(!['AGUARDANDO_CONFIRMACAO','CONFIRMADA'].includes(String(entry.v[9]||'')))throw Error('Somente uma viagem programada pode ser editada.');
  const protocol=String(entry.v[1]);const mon=planEffectiveTrips_().find(x=>x.protocol===protocol),source=findProgramTripByProtocol_(protocol);planCheckRevision_(protocol,p,mon);if(!mon||[mon,source].some(t=>t&&(!isProgrammedStatus_(t.status)||isFleetAssigned_(t))))throw Error('Viagem alocada, já em andamento ou ausente do monitoramento; alterações estruturais estão bloqueadas.');
  if(p.protocol&&String(p.protocol).trim().toUpperCase()!==protocol)throw Error('O protocolo mudou durante a edição. Atualize o Frotas.');
  planAssertOnlyUndoneFleetEvents_(protocol,entry.v[10],getEvents_(getSpreadsheet_()));
  const currentMode=String(entry.v[3]||''),isExtra=['EXTRA','EXTRA_REVERSA'].includes(currentMode);
  if(!isExtra&&p.reversa===true)throw Error('Uma rota fixa não pode ser marcada como reversa.');
  const reversa=isExtra?p.reversa===true:false,mode=isExtra?(reversa?'EXTRA_REVERSA':'EXTRA'):currentMode;
  const csv=planCsvLayout_().sh;const rows=planCsvRecords_();const existing=rows.find(x=>x.protocol===protocol&&planRealCsvRecord_(x));
  if(!existing){
    const repair=planWriteOne_({...p,reversa,key,repairProtocol:protocol,repairLogRow:entry.row,direction:mode},operator,rows);
    if(repair.skipped)throw Error(`${protocol}: a viagem não foi reparada. Confira a rota/data na CSV.`);
    const eta=planTimestamp_(p.etaOrigem),dests=(p.destinations||[]).filter(Boolean),etas=(p.etas||[]).map(planTimestamp_);
    sh.getRange(entry.row,7).setNumberFormat('@');
    sh.getRange(entry.row,3,1,12).setValues([[planDateKey_(eta),mode,p.origin,dests.join(' | '),p.tipologia,etas.map(planTimeText_).join(' | '),operator,entry.v[9],entry.v[10],entry.v[11],new Date(),String(p.observacoes==null?entry.v[13]||'':p.observacoes)]]);
    return {ok:true,protocol,message:`${protocol} recuperada e editada.`};
  }
  if(!planHasRealAcomp_(planAcompIndex_(),protocol)){
    const row=planEmptyRow_(getProgramSheet_(),5,1,protocol);
    planFillAcomp_({...p,reversa,protocol,origin:existing.origin,destinations:existing.destinations,tipologia:existing.tipologia},row);
  }
  const dests=(p.destinations||existing.destinations).filter(Boolean),origin=p.origin||existing.origin,baseSet=new Set(planBases_());
  if(!baseSet.has(origin)||!dests.length||dests.length>4||dests.some(x=>!baseSet.has(x)))throw Error('Base inválida.');
  const eta=planTimestamp_(p.etaOrigem||Utilities.formatDate(existing.eta,PLAN_TZ_,"yyyy-MM-dd'T'HH:mm"));
  const etas=(p.etas||[]).slice(0,dests.length).map(planTimestamp_);if(etas.length!==dests.length||etas.some(x=>x<=eta))throw Error('Preencha todos os ETAs após o horário da origem.');
  for(let i=1;i<etas.length;i++)if(etas[i]<=etas[i-1])throw Error('ETAs fora de ordem.');
  const type=String(p.tipologia||existing.tipologia);if(!['TRUCK','TOCO','3/4','CARRETA','BITREM','RODOTREM','9 EIXOS'].includes(type.toUpperCase()))throw Error('Tipologia inválida.');
  const inputs={4:origin,5:dests[0]||'',6:dests[1]||'',7:dests[2]||'',8:dests[3]||'',12:type,16:planTimestamp_(Utilities.formatDate(eta,PLAN_TZ_,'yyyy-MM-dd')+' 00:00'),17:eta,18:new Date(planTimestamp_(Utilities.formatDate(eta,PLAN_TZ_,'yyyy-MM-dd')+' 00:00').getTime()+86400000),19:etas[0]||'',20:etas[1]||'',21:etas[2]||'',22:etas[3]||''};
  const saved=planSnapshots_(csv,Object.keys(inputs).map(c=>[existing.row,+c]));
  const logBefore=sh.getRange(entry.row,3,1,12).getValues();
  const ac=getProgramSheet_(),acRows=planAcompIndex_().get(protocol.toUpperCase())||[];
  if(acRows.length!==1||!acRows[0].real)throw Error('Protocolo ausente ou duplicado na ACOMPANHAMENTO. Confira antes de editar.');
  const serviceCell=ac.getRange(acRows[0].row,3),serviceBefore=serviceCell.getFormula();
  if(mode!==currentMode&&(!serviceBefore||!/CSV!/i.test(serviceBefore)))throw Error('Fórmula de serviço inesperada na ACOMPANHAMENTO; reversa não foi alterada.');
  try{
    if(saved.some(x=>x.formula))throw Error('Fórmula existente: edição bloqueada para proteger o CSV.');
    csv.getRange(existing.row,12).setNumberFormat('@');
    planSparseWrite_(csv,existing.row,inputs);
    if(mode!==currentMode)serviceCell.setFormula(planFormulaParaAppsScript_(planAcompServiceFormula_(acRows[0].row,reversa)));
    sh.getRange(entry.row,7).setNumberFormat('@');
    sh.getRange(entry.row,3,1,12).setValues([[planDateKey_(eta),mode,origin,dests.join(' | '),type,etas.map(planTimeText_).join(' | '),operator,entry.v[9],entry.v[10],entry.v[11],new Date(),String(p.observacoes==null?entry.v[13]||'':p.observacoes)]]);
    SpreadsheetApp.flush();
  }catch(e){const failures=[];try{planRestore_(saved);}catch(r){failures.push('CSV: '+r.message);}try{if(mode!==currentMode)serviceCell.setFormula(serviceBefore);}catch(r){failures.push('ACOMPANHAMENTO: '+r.message);}try{sh.getRange(entry.row,3,1,12).setValues(logBefore);}catch(r){failures.push('controle: '+r.message);}throw Error(e.message+(failures.length?'; reversão incompleta: '+failures.join(', '):''));}
  planTouchRevision_(protocol);
  return {ok:true,protocol,message:`${protocol} atualizada no Frotas.`};
 }finally{lock.releaseLock();}}
function confirmarProgramacaoDiaPetLove(payload){const p=payload||{},operator=planSafeOperator_(p.operator),coleta=String(p.coleta||'');if(!/^\d{4}-\d\d-\d\d$/.test(coleta))throw Error('Data inválida.');const lock=LockService.getScriptLock();lock.waitLock(30000);try{
  const sh=planLog_(false),records=planLogs_(sh);const selected=records.filter(x=>String(x.v[2])===coleta&&x.v[9]==='AGUARDANDO_CONFIRMACAO');
  const tripMap=new Map(planEffectiveTrips_().map(t=>[t.protocol,t]));
  for(const item of selected){const protocol=String(item.v[1]),trip=tripMap.get(protocol);planCheckRevision_(protocol,{expectedRevision:p.expectedRevisions&&p.expectedRevisions[protocol]},trip);if(trip&&!isProgrammedStatus_(trip.status))throw Error(`Não é possível confirmar ${trip.protocol}: já iniciou ou foi cancelada.`);}
  selected.forEach(x=>{sh.getRange(x.row,9,1,4).setValues([[operator,'CONFIRMADA',x.v[10],new Date()]]);planTouchRevision_(String(x.v[1]));});return {ok:true,confirmed:selected.length,message:`${selected.length} viagem(ns) confirmada(s) para ${coleta}.`};
 }finally{lock.releaseLock();}}
function cancelarProgramacaoPetLove(payload){const p=payload||{},operator=planSafeOperator_(p.operator),key=String(p.key||'');const lock=LockService.getScriptLock();lock.waitLock(30000);try{
  const sh=planLog_(false),x=planLogs_(sh).find(x=>x.v[0]===key);if(!x)throw Error('Programação inexistente.');
  if(x.v[9]==='CANCELADA')return {ok:true,message:'Viagem já cancelada.'};
  const protocol=String(x.v[1]),mon=planEffectiveTrips_().find(t=>t.protocol===protocol),source=findProgramTripByProtocol_(protocol);planCheckRevision_(protocol,p,mon);
  const monitorSource=getMonitorTrips_().find(t=>t.protocol===protocol);
  if([mon,source].some(t=>t&&(!isProgrammedStatus_(t.status)||isFleetAssigned_(t))))throw Error('Viagem já alocada ou iniciada: cancelamento deve seguir o fluxo operacional.');
  const ac=getProgramSheet_(),matches=planAcompIndex_().get(protocol.toUpperCase())||[];
  if(matches.filter(r=>r.real).length>1)throw Error(`${protocol} possui mais de uma viagem real na ACOMPANHAMENTO; cancelamento bloqueado até corrigir a duplicidade.`);
  const statusCol=headerIdx_(getHeaderMap_(ac,4),['STATUS'],true)+1;
  const cells=matches.map(r=>ac.getRange(r.row,statusCol)),old=cells.map(cell=>cell.getValue());
  if(cells.some(cell=>!!cell.getFormula()))throw Error('Status financeiro contém fórmula. Não sobrescrever.');
  const logSnapshot=sh.getRange(x.row,9,1,5).getValues();let monitorWritten=false;
  try {cells.forEach(cell=>cell.setValue('CANCELADO'));if(monitorSource){writeSourceStatus_(protocol,PETLOVE_CFG.CANCEL_STATUS,monitorSource.status);monitorWritten=true;}sh.getRange(x.row,9,1,5).setValues([[operator,'CANCELADA',x.v[10],x.v[11],new Date()]]);SpreadsheetApp.flush();}
  catch(e){let rollback='';try{sh.getRange(x.row,9,1,5).setValues(logSnapshot);}catch(r){rollback+=' log: '+r.message;}if(monitorWritten)try{writeSourceStatus_(protocol,monitorSource.status,PETLOVE_CFG.CANCEL_STATUS);}catch(r){rollback+=' status: '+r.message;}cells.forEach((cell,i)=>{try{cell.setValue(old[i]);}catch(r){rollback+=' acompanhamento: '+r.message;}});try{SpreadsheetApp.flush();}catch(r){rollback+=' flush: '+r.message;}throw Error(String(e.message||e)+(rollback?' ALERTA: reversão incompleta:'+rollback:''));}
  planTouchRevision_(protocol);
  return {ok:true,message:`${protocol} cancelada; não será recriada automaticamente.`};
 }finally{lock.releaseLock();}}

/** Desfaz somente um cadastro do dashboard ainda sem alocação ou evento.
 * Preserva AB em diante na ACOMPANHAMENTO e mantém o histórico de auditoria.
 */
function desfazerCadastroViagemPetLove(payload){
  const p=payload||{},operator=planSafeOperator_(p.operator),protocol=String(p.protocol||'').trim().toUpperCase();
  if(!/^PETL\d+$/.test(protocol))throw Error('Protocolo inválido.');
  const lock=LockService.getScriptLock();lock.waitLock(30000);
  try{
    const log=planLog_(false),entries=planLogs_(log).filter(x=>String(x.v[1]||'').toUpperCase()===protocol&&String(x.v[9]||'')!=='DESFEITA');
    if(entries.length!==1||!['AGUARDANDO_CONFIRMACAO','CONFIRMADA'].includes(String(entries[0].v[9]||'')))throw Error('Somente um cadastro do dashboard ainda aberto pode ser desfeito.');
    const mon=planEffectiveTrips_().find(t=>t.protocol===protocol),source=findProgramTripByProtocol_(protocol);
    planCheckRevision_(protocol,p,mon);
    if(!mon||[mon,source].some(t=>t&&(!isProgrammedStatus_(t.status)||isFleetAssigned_(t))))throw Error('Viagem já alocada, iniciada ou fora da programação; use o fluxo operacional.');
    planAssertOnlyUndoneFleetEvents_(protocol,entries[0].v[10],getEvents_(getSpreadsheet_()));
    const csvRows=planCsvRecords_().filter(x=>x.protocol.toUpperCase()===protocol),acRows=planAcompIndex_().get(protocol)||[];
    if(csvRows.length!==1||!planRealCsvRecord_(csvRows[0])||acRows.length!==1||!acRows[0].real)throw Error('Protocolo ausente ou duplicado nas planilhas. Revise antes de desfazer.');
    const csv=planCsvLayout_().sh,ac=getProgramSheet_(),csvRow=csvRows[0].row,acRow=acRows[0].row;
    const csvBefore=planReadRow_(csv,csvRow,27),acBefore=planReadRow_(ac,acRow,27);
    const csvInputs=new Set([1,4,5,6,7,8,12,16,17,18,19,20,21,22]);
    const csvServiceArray=/ARRAYFORMULA/i.test(String(csv.getRange(2,3).getFormula()||''));
    const spillParents={15:14,17:16,18:16,20:19,21:19,22:19};
    for(let col=1;col<=27;col++){
      const cv=String(csvBefore.shown[col-1]||'').trim(),av=String(acBefore.shown[col-1]||'').trim();
      if(cv&&!csvBefore.formulas[col-1]&&!csvInputs.has(col)&&!(col===3&&csvServiceArray)&&!(col===15&&csvBefore.formulas[13]))throw Error(`CSV!${col} contém informação adicional; exclusão bloqueada.`);
      if(av&&!acBefore.formulas[col-1]&&col!==1&&!(spillParents[col]&&acBefore.formulas[spillParents[col]-1]))throw Error(`ACOMPANHAMENTO!${col} contém informação adicional; exclusão bloqueada.`);
    }
    if(String(csvBefore.shown[0]||'').trim().toUpperCase()!==protocol||String(acBefore.shown[0]||'').trim().toUpperCase()!==protocol)throw Error('Protocolo mudou durante a conferência.');
    const savedLog=log.getRange(entries[0].row,9,1,6).getValues();
    // C da CSV é resultado da ARRAYFORMULA em C2; O expande a fórmula de N.
    // Apagar essas células ou todas as fórmulas da linha quebraria o modelo.
    const csvClear=[...csvInputs].sort((a,b)=>a-b);
    const acClear=[1,3]; // C contém a marca [REV] na própria fórmula da viagem.
    const clearCells=(sh,row,cols)=>cols.forEach(c=>sh.getRange(row,c).clearContent());
    const restore=(sh,row,before,cols)=>{const updates={};cols.forEach(c=>updates[c]=before.formulas[c-1]||before.values[c-1]);planSparseWrite_(sh,row,updates);};
    let clearedAc=false,clearedCsv=false,monitorSnapshot=null;
    try{
      monitorSnapshot=clearProgrammedMonitorPlaceholder_(protocol);
      clearedAc=true;clearCells(ac,acRow,acClear);
      clearedCsv=true;clearCells(csv,csvRow,csvClear);
      log.getRange(entries[0].row,9,1,6).setValues([[operator,'DESFEITA',entries[0].v[10],entries[0].v[11],new Date(),String(entries[0].v[13]||'')+' | Cadastro desfeito por '+operator]]);
      SpreadsheetApp.flush();
    }catch(error){
      const failures=[];
      try{if(clearedCsv)restore(csv,csvRow,csvBefore,csvClear);}catch(e){failures.push('CSV: '+e.message);}
      try{if(clearedAc)restore(ac,acRow,acBefore,acClear);}catch(e){failures.push('ACOMPANHAMENTO: '+e.message);}
      try{restoreProgrammedMonitorPlaceholder_(monitorSnapshot);}catch(e){failures.push('MONITORAMENTO: '+e.message);}
      try{log.getRange(entries[0].row,9,1,6).setValues(savedLog);}catch(e){failures.push('log: '+e.message);}
      throw Error(error.message+(failures.length?'; reversão incompleta: '+failures.join(', '):''));
    }
    planTouchRevision_(protocol);
    return {ok:true,protocol,message:`Cadastro de ${protocol} desfeito. O protocolo está disponível para nova viagem.`};
  }finally{lock.releaseLock();}
}

/** Prévia sem gravação: confirma a próxima linha realmente livre na CSV. */
function diagnosticarProximaLinhaCsvPetLove(){
  const sh=planCsvLayout_().sh;
  const slot=planSafeCsvRow_(sh,false);
  const info={ok:true,aba:'CSV',proximaLinha:slot.row,celulaProtocolo:'A'+slot.row,
    linhasDescartadas:slot.skipped,exemplosOcupados:slot.examples,
    formulasModeloSubstituiveis:slot.replaceable,
    precisaAcrescentarLinha:slot.appended,
    proximoProtocolo:planNextProtocol_(planCsvRecords_()),
    mensagem:'Somente leitura. Nenhuma viagem foi cadastrada.'};
  console.log(JSON.stringify(info,null,2));return info;
}

/**
 * LIMPEZA ÚNICA DOS RASCUNHOS — autorização operacional confirmada.
 * CSV: preserva 1:136; limpa A:B e D:última coluna a partir de 137.
 * C fica INTACTA (ARRAYFORMULA em C2 e resultados expandidos).
 * ACOMPANHAMENTO: preserva 1:139; limpa conteúdos de 140 em diante.
 * clearContent() mantém as linhas físicas, formatação e validações de dados.
 * NUNCA é executada pelos gatilhos, botões ou pelo gerador automático.
 */
const PLAN_CLEAN_CSV_FROM_=137;
const PLAN_CLEAN_AC_FROM_=140;
const PLAN_CLEAN_PHRASE_='CONFIRMO LIMPAR RASCUNHOS PETL136';
function planCleanupPreflight_(){
  const csv=getProgramAuxSheet_('CSV'),ac=getProgramSheet_();
  const issues=[],ignored={csvProtocols:0,acProtocols:0,acCargas:0};
  if(csv.getRange(1,1).getDisplayValue().trim().toUpperCase()!=='PROTOCOLO')issues.push('CSV!A1 não é PROTOCOLO');
  if(ac.getRange(4,1).getDisplayValue().trim().toUpperCase()!=='PROTOCOLO')issues.push('ACOMPANHAMENTO!A4 não é Protocolo');
  if(String(csv.getRange(136,1).getDisplayValue()||'').trim().toUpperCase()!=='PETL135')issues.push('CSV!A136 deve ser PETL135; houve mudança na base');
  if(String(ac.getRange(139,1).getDisplayValue()||'').trim().toUpperCase()!=='PETL135')issues.push('ACOMPANHAMENTO!A139 deve ser PETL135; houve mudança na base');
  if(!/ARRAYFORMULA/i.test(csv.getRange(2,3).getFormula()))issues.push('CSV!C2 não contém ARRAYFORMULA; conferir antes de limpar');
  const log=planLog_(false);
  const existing=planLogs_(log).filter(x=>/^PETL\d+$/i.test(String(x.v[1]||'')) && Number(String(x.v[1]).replace(/\D/g,''))>=136);
  if(existing.length)issues.push('VIAGENS_PROGRAMADAS_DASH já possui '+existing.length+' viagem(ns) com PETL136 ou superior: limpeza bloqueada');
  function scan(sh,start,kind){
    const end=sh.getMaxRows(),width=sh.getMaxColumns();
    for(let from=start;from<=end;from+=100){
      const n=Math.min(100,end-from+1);
      const values=sh.getRange(from,1,n,width).getDisplayValues();
      const formulas=sh.getRange(from,1,n,width).getFormulas();
      for(let k=0;k<n;k++){
        const row=from+k,cols=values[k],forms=formulas[k];
        const id=String(cols[0]||'').trim();
        if(id){
          if(!/^PETL\d+$/i.test(id))issues.push(kind+'!A'+row+' contém '+id.slice(0,32));
          else if(kind==='CSV')ignored.csvProtocols++;
          else ignored.acProtocols++;
        }
        if(forms[0])issues.push(kind+'!A'+row+' contém fórmula inesperada');
        if(kind==='ACOMPANHAMENTO'){
          if(String(cols[1]||'').trim())ignored.acCargas++;
          // Um roteiro completo é uma possível viagem real, mesmo que os campos
          // sejam produzidos por PROCX. Não apagar sem nova revisão.
          if(String(cols[3]||'').trim() && String(cols[4]||'').trim()){
            issues.push('ACOMPANHAMENTO!D'+row+':E'+row+' apresenta viagem preenchida; limpeza bloqueada');
          }
        }
        for(let j=1;j<width;j++){
          const c=j+1,f=String(forms[j]||''),v=String(cols[j]||'').trim();
          if(kind==='CSV'){
            if(c===3){
              // C2 é uma ARRAYFORMULA vertical; seus resultados não são conteúdo manual.
              if(f)issues.push('CSV!C'+row+' contém fórmula própria além de C2');
              continue;
            }
            if(f)continue; // fórmulas auxiliares futuras autorizadas à limpeza
            if(v){
              // Em O pode haver resultado expandido de N; não há edição manual.
              if(c===15&&!!forms[13])continue;
              issues.push('CSV!'+planColLetter_(c)+row+' contém valor manual não esperado');
            }
          }else{
            if(c===2||f)continue; // CARGA DT errada, fórmulas individuais e demais campos descartáveis.
            const anchor=({15:14,17:16,18:16,20:19,21:19,22:19,44:43,45:43,48:47})[c];
            if(anchor&&!!forms[anchor-1])continue;
            // O financeiro deixou valores incorretos inclusive "0" em células
            // futuras. Eles foram expressamente autorizados para limpeza.
            // Porém dados operacionais completos/status real requerem revisão.
            if(v && ([9,10,13,16,17,19,41].includes(c)))
              issues.push('ACOMPANHAMENTO!'+planColLetter_(c)+row+' contém possível informação operacional');
          }
          if(issues.length>30)return;
        }
        if(issues.length>30)return;
      }
    }
  }
  scan(csv,PLAN_CLEAN_CSV_FROM_,'CSV');
  if(issues.length<30)scan(ac,PLAN_CLEAN_AC_FROM_,'ACOMPANHAMENTO');
  return {ok:issues.length===0,podeLimpar:issues.length===0,
    limites:{csv:{preservarAte:136,limparDesde:137,excecao:'coluna C, ARRAYFORMULA'},acompanhamento:{preservarAte:139,limparDesde:140}},
    protocolosAntecipados:ignored,erros:issues.slice(0,30),proximoProtocolo:planNextProtocol_(planCsvRecords_()),
    aviso:'SOMENTE LEITURA. Nenhuma alteração realizada. Faça cópia da planilha antes da limpeza.'};
}
function planColLetter_(n){let s='';for(;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}
function diagnosticarLimpezaRascunhosPetLove(){
  const info=planCleanupPreflight_();console.log(JSON.stringify(info,null,2));return info;
}
/** Limpeza permanente; exige confirmação textual explícita e backup prévio. */
function executarLimpezaRascunhosPetLove(confirmacao){
  if(String(confirmacao||'')!==PLAN_CLEAN_PHRASE_)throw Error('Confirmação ausente. Execute primeiro diagnosticarLimpezaRascunhosPetLove().');
  const lock=LockService.getScriptLock();lock.waitLock(30000);
  try{
    const check=planCleanupPreflight_();
    if(!check.podeLimpar)throw Error('Limpeza bloqueada: '+check.erros.join('; '));
    const csv=getProgramAuxSheet_('CSV'),ac=getProgramSheet_();
    const csvSize=csv.getMaxRows()-PLAN_CLEAN_CSV_FROM_+1;
    const acSize=ac.getMaxRows()-PLAN_CLEAN_AC_FROM_+1;
    if(csvSize<=0||acSize<=0)throw Error('Planilhas sem linhas esperadas; revisar estrutura.');
    // Não apagar linhas nem C2; C137:C continuará sob controle da ARRAYFORMULA.
    try{
      csv.getRange(PLAN_CLEAN_CSV_FROM_,1,csvSize,2).clearContent();
      csv.getRange(PLAN_CLEAN_CSV_FROM_,4,csvSize,csv.getMaxColumns()-3).clearContent();
      ac.getRange(PLAN_CLEAN_AC_FROM_,1,acSize,ac.getMaxColumns()).clearContent();
      SpreadsheetApp.flush();
    }catch(err){throw Error('LIMPEZA PARCIAL POSSÍVEL: confira o backup antes de repetir. '+err.message);}
    const protocol=planNextProtocol_(planCsvRecords_());
    const slot=planSafeCsvRow_(csv,false).row;
    const acomp=planEmptyRow_(ac,5,1);
    if(protocol!=='PETL136'||slot!==137||acomp!==140){
      throw Error('Limpeza executada mas validação final diferente do esperado: '+protocol+', CSV '+slot+', ACOMPANHAMENTO '+acomp+'. NÃO gere viagens até conferir.');
    }
    const result={ok:true,proximoProtocolo:protocol,proximaLinhaCsv:slot,proximaLinhaAcompanhamento:acomp,
      preservado:'CSV linhas 1:136, coluna C inteira; ACOMPANHAMENTO linhas 1:139',
      mensagem:'Rascunhos limpos. NÃO gere 12 viagens de uma vez: teste uma viagem e confira as duas abas.'};
    console.log(JSON.stringify(result,null,2));return result;
  }finally{lock.releaseLock();}
}

/** Selecionar manualmente no editor APÓS ler o diagnóstico e fazer backup.
 * Esta função NÃO é chamada pelo dashboard ou por gatilhos. */
function aplicarLimpezaRascunhosConfirmadaPetLove(){
  return executarLimpezaRascunhosPetLove(PLAN_CLEAN_PHRASE_);
}

/** ETAs sugeridos para o formulário de viagem extra; somente leitura. */
function sugerirEtasViagemPetLove(payload){const p=payload||{};const ds=(p.destinations||[]).filter(Boolean);const origin=String(p.origin||'');const bases=new Set(planBases_());if(!bases.has(origin)||!ds.length||ds.length>4||ds.some(x=>!bases.has(x)))throw Error('Escolha origem e destinos válidos.');const eta=planTimestamp_(p.etaOrigem);return {ok:true,etas:planHistoricalEtas_(origin,ds,eta,planCsvRecords_())};}

/** Diagnóstico sem escrita para executar ANTES de ativar o agendamento. */
function diagnosticarCadastroSemGravarPetLove(){
  const csv=planCsvLayout_(),ac=getProgramSheet_();
  const dados=consultarProgramacaoFrotas({});
  const faltantes=dados.programacao.filter(x=>(x.etas||[]).some(v=>!v));
  const avisos=dados.programacao.filter(x=>(x.etasp||[]).some(e=>e.warning)).map(x=>({coleta:x.coleta,modelo:x.direction,avisos:x.etasp.filter(e=>e.warning).map(e=>e.warning)}));
  const info={ok:true,semana:dados.semana,rotas:dados.programacao.length,bases:dados.bases.length,semEta:faltantes.map(x=>x.key),avisos,
    csv:csv.sh.getName(),colunaC2:csv.sh.getRange(2,3).getFormula().slice(0,95),acompanhamento:ac.getName(),
    proximoProtocolo:planNextProtocol_(planCsvRecords_())};
  console.log(JSON.stringify(info,null,2));return info;
}


/**
 * Repara APENAS PETL144 e PETL145, agendadas quinta 22/10/2026.
 * Não altera motoristas, placas, horários, outras viagens ou fórmulas.
 * Execute manualmente UMA VEZ no editor do Apps Script após backup.
 */
function corrigirTipologiaTresQuartosPetLove(){
  assertAdminContext_();
  const lock=LockService.getScriptLock();lock.waitLock(30000);
  try{
  const alvos=[
    {protocolo:'PETL144',destino:'PetLog12/AL'},
    {protocolo:'PETL145',destino:'PetLog10/PB'}
  ];
  const {sh,header,col}=planCsvLayout_(),ultimo=sh.getLastRow();
  if(ultimo<=header)throw Error('CSV sem viagens. Nada foi alterado.');
  const registros=sh.getRange(header+1,1,ultimo-header,Math.max(col.coleta,col.tipologia,col.d1)).getDisplayValues();
  const propostas=[];
  for(const alvo of alvos){
    const linhas=registros.map((v,i)=>({row:header+1+i,protocolo:String(v[col.protocol-1]||'').trim()})).filter(x=>x.protocolo===alvo.protocolo);
    if(linhas.length!==1)throw Error(`${alvo.protocolo}: esperado exatamente um protocolo na CSV, encontrados ${linhas.length}. Nada foi alterado.`);
    const linha=linhas[0].row;
    const orig=String(sh.getRange(linha,col.origin).getDisplayValue()||'').trim();
    const dest=String(sh.getRange(linha,col.d1).getDisplayValue()||'').trim();
    const destinosAdicionais=[1,2,3].map(k=>String(sh.getRange(linha,col.d1+k).getDisplayValue()||'').trim());
    const coleta=sh.getRange(linha,col.coleta).getValue();
    const day=coleta instanceof Date&&!isNaN(coleta)?planDateKey_(coleta):'';
    if(day!=='2026-10-22'||orig!=='PetLog/PE'||dest!==alvo.destino||destinosAdicionais.some(Boolean)){
      throw Error(`${alvo.protocolo}: data/origem/destino divergentes. Nada foi alterado.`);
    }
    const celula=sh.getRange(linha,col.tipologia);
    if(celula.getFormula())throw Error(`${alvo.protocolo}: TIPOLOGIA contém fórmula; não substituir.`);
    const exibido=String(celula.getDisplayValue()||'').trim();
    if(!['3/4','46115','03/04/2026','3/4/2026','03/04'].includes(exibido)){
      throw Error(`${alvo.protocolo}: tipologia inesperada (${exibido}). Nada foi alterado.`);
    }
    propostas.push({alvo,celula,exibido});
  }
  const log=planLog_(false),registrosLog=planLogs_(log),toWrite=[];
  for(const p of propostas){
    const matches=registrosLog.filter(x=>String(x.v[1])===p.alvo.protocolo);
    if(matches.length>1)throw Error(`${p.alvo.protocolo}: duplicado na aba de controle. Nada foi alterado.`);
    if(matches.length===1){
      const c=log.getRange(matches[0].row,7),v=String(c.getDisplayValue()||'').trim();
      if(v!=='3/4'&&!['46115','03/04/2026','3/4/2026','03/04'].includes(v)){
        throw Error(`${p.alvo.protocolo}: tipologia inesperada na aba de controle (${v}). Nada foi alterado.`);
      }
      if(c.getFormula())throw Error('Tipologia da aba de controle contém fórmula; nada foi alterado.');
      toWrite.push(c);
    }
  }
  const cells=[...propostas.map(x=>x.celula),...toWrite];
  const backup=cells.map(c=>({c,value:c.getValue(),format:c.getNumberFormat()}));
  try{
    for(const c of cells)planGravarTipologiaTexto_(c,'3/4');
    return {ok:true,protocolos:propostas.map(x=>x.alvo.protocolo),alteradas:cells.length,
      mensagem:'Tipologia 3/4 corrigida na CSV e aba de programação; aguarde a atualização das fórmulas e do IMPORTRANGE.'};
  }catch(err){
    for(const b of backup){try{b.c.setNumberFormat(b.format);b.c.setValue(b.value);}catch(_){}}
    throw err;
  }
  }finally{lock.releaseLock();}
}
