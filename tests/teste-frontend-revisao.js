'use strict';

// Exercita os scripts reais em DOM/Apps Script simulados; não abre navegador nem acessa a rede.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function decode(text) {
  return String(text || '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function attributes(html) {
  const out = {};
  for (const match of html.matchAll(/([\w-]+)="([^"]*)"/g)) out[match[1]] = decode(match[2]);
  return out;
}
class Element {
  constructor(id = '') {
    this.id = id; this.value = ''; this.textContent = ''; this.dataset = {}; this.style = {};
    this.disabled = false; this.files = []; this.inputs = []; this.events = {}; this.children = [];
    const classes = new Set();
    this.classList = {add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name), toggle(name, enabled) { if (enabled ?? !classes.has(name)) classes.add(name); else classes.delete(name); }};
  }
  set innerHTML(value) {
    this.html = value;
    this.inputs = [...String(value).matchAll(/<(input|textarea)\b([^>]*)(?:>([\s\S]*?)<\/textarea>)?/g)].map(match => {
      const attrs = attributes(match[2]), input = new Element(attrs.id);
      input.value = attrs.value || decode(match[3] || '');
      for (const [key, val] of Object.entries(attrs)) if (key.startsWith('data-')) input.dataset[key.slice(5).replace(/-([a-z])/g, (_, x) => x.toUpperCase())] = val;
      return input;
    });
    const options = [...String(value).matchAll(/<option\b([^>]*)>/g)];
    if (options.length) {
      const selected = options.find(match => /\bselected\b/.test(match[1])) || options[0];
      this.value = attributes(selected[1]).value || '';
    }
  }
  get innerHTML() { return this.html || ''; }
  querySelectorAll() { return this.inputs; }
  addEventListener(name, fn) { this.events[name] = fn; }
  setAttribute(name, value) { this[name] = value; }
  appendChild(child) { this.children.push(child); return child; }
  focus() {}
  remove() {}
  contains() { return true; }
}
function runtime(filename, {now} = {}) {
  const nodes = new Map(), calls = [], timers = new Map(), get = id => { if (!nodes.has(id)) nodes.set(id, new Element(id)); return nodes.get(id); };
  const document = {
    visibilityState: 'visible', head: new Element('head'), body: new Element('body'),
    getElementById: get, createElement: tag => new Element(tag), addEventListener() {},
    querySelector(selector) { const match = selector.match(/data-for="([^"]+)"/); return match ? get('label:' + match[1]) : null; },
    querySelectorAll(selector) {
      if (selector === '#planExtraEtaInputs input') return get('planExtraEtaInputs').inputs;
      if (selector === '.checklistTripObs') return get('checklistTripNotes').inputs;
      return [];
    }
  };
  const runner = (success, failure) => new Proxy({}, {get(_, name) {
    if (name === 'withSuccessHandler') return fn => runner(fn, failure);
    if (name === 'withFailureHandler') return fn => runner(success, fn);
    return arg => calls.push({name, arg, resolve: success, reject: failure});
  }});
  const clock = now == null ? Date : class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } };
  const globals = {
    console, document, google: {script: {run: runner()}}, Date: clock, Intl, URL, Blob, Map, Set,
    localStorage: {getItem() { return ''; }, setItem() {}}, navigator: {}, confirm() { return true; },
    setInterval() {}, clearInterval() {},
    setTimeout(fn) { const key = timers.size + 1; timers.set(key, fn); return key; }, clearTimeout(key) { timers.delete(key); },
    addEventListener() {}
  };
  globals.window = globals;
  const context = vm.createContext(globals);
  const html = fs.readFileSync(path.join(__dirname, '..', 'AppsScript', filename), 'utf8');
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].filter(match => match[1].trim());
  for (const script of scripts) vm.runInContext(script[1], context, {filename});
  return {context, nodes, calls, document, get, timers, eval: code => vm.runInContext(code, context)};
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
const operation = (tag, trips = []) => ({ok: true, updatedAt: tag, active: trips, programmed: [], counts: {active: trips.length}, evidence: {enabled: true}});

async function run() {
  const r = runtime('Index.html');
  assert.equal(r.calls[0].name, 'getOperationData', 'Operação deve consultar dados sem Google Charts');
  assert.equal(r.document.head.children.length, 0, 'Gráficos não carregam na tela operacional');
  r.calls[0].resolve(operation('inicial')); await flush();
  assert.equal(r.eval('operationData.updatedAt'), 'inicial');

  const observed = [];
  const one = r.context.readLatest('race', 'read', {id: 1}, value => observed.push(value));
  const duplicate = r.context.readLatest('race', 'read', {id: 1}, () => assert.fail('não duplicar callback'));
  assert.equal(one, duplicate, 'Consultas idênticas em voo devem compartilhar promessa');
  const two = r.context.readLatest('race', 'read', {id: 2}, value => observed.push(value));
  const reads = r.calls.filter(call => call.name === 'read');
  assert.equal(reads.length, 2);
  reads[1].resolve('nova'); await two; reads[0].resolve('antiga'); await one;
  assert.deepEqual(observed, ['nova'], 'Resposta antiga não pode substituir nova');

  const operationBeforeReport=r.context.loadOperation(),operationBeforeReportCall=r.calls.at(-1);
  const reportRefresh=r.context.refreshManualReportStatuses(),reportCall=r.calls.at(-1);
  reportCall.resolve({ok:true,requests:{PETL9:{status:'ENVIADO'}},robot:{online:true}});await reportRefresh;
  operationBeforeReportCall.resolve({...operation('snapshot anterior'),manualReports:{PETL9:{status:'PENDENTE'}}});await operationBeforeReport;
  assert.equal(r.eval('operationData.manualReports.PETL9.status'),'ENVIADO','Snapshot operacional não reverte status de report mais recente');

  // A leitura iniciada antes de uma gravação não pode reverter o delta confirmado.
  r.eval("operationData.active=[{protocol:'PETL1',revision:'r1',status:'EM ANDAMENTO D1',driver:'A'}]");
  const loadsBeforeDelta=r.calls.filter(call=>call.name==='getOperationData').length;
  const oldRead = r.context.loadOperation();
  const staleCall = r.calls.at(-1);
  const save = r.context.writeGs('saveTripSm', {protocol: 'PETL1', sm: 'SM123', operator: 'Teste'});
  const saveCall = r.calls.at(-1);
  assert.equal(saveCall.arg.expectedRevision, 'r1');
  const saved = {ok: true, operationDelta: {protocol: 'PETL1', trip: {protocol: 'PETL1', revision: 'r2', status: 'NO DESTINO 1', sm: {value: 'SM123'}}, programmedTrip: null, updatedAt: 'nova'}};
  saveCall.resolve(saved); r.context.applyMutationResult(await save);
  staleCall.resolve(operation('antiga')); await oldRead;
  assert.equal(r.eval('operationData.active[0].revision'), 'r2');
  assert.equal(r.eval('operationData.counts.atDestination'), 1);
  assert.equal(r.calls.filter(call => call.name === 'getOperationData').length, loadsBeforeDelta+1, 'Delta não dispara leitura completa');
  assert.equal(r.eval('analyticsData'), null, 'SM invalida cache gerencial');

  // As referências não crescem em cada render da mesma base/evento.
  assert.equal(r.context.stashBaseAddress('Base', 'Rua'), r.context.stashBaseAddress('Base', 'Rua'));
  assert.equal(r.context.stashOperationEventRef({id: 'evento'}), r.context.stashOperationEventRef({id: 'evento'}));
  assert.equal(r.eval('Object.keys(baseAddressCache).length'), 1);
  assert.equal(r.eval('Object.keys(operationEventRefCache).length'), 1);

  r.get('operatorName').value = 'Teste';
  r.eval("dadosPlanPetLove={bases:['PetLog/MG','PetLog/PE','B','C'],programacao:[]}");
  await r.context.abrirExtraPetLove({skipAuto: true});
  let inputs = r.get('planExtraEtaInputs').inputs;
  inputs[0].value = '2026-10-21T09:00'; inputs[0].dataset.auto = '0';
  r.get('planExtraReverse').checked = true;
  await r.context.abrirExtraPetLove({skipAuto: true});
  assert.equal(r.get('planExtraEtaInputs').inputs[0].value, '', 'Novo formulário não herda ETA anterior');
  assert.equal(r.get('planExtraReverse').checked, false, 'Nova viagem não herda a marca reversa anterior');
  r.get('planExtraDest1').value = 'B'; r.get('planExtraDest2').value = 'C'; r.context.planExtraInputsPetLove();
  inputs = r.get('planExtraEtaInputs').inputs; inputs[0].value = '2026-10-24T09:00'; inputs[0].dataset.auto = '0'; inputs[1].value = '2026-10-25T09:00'; inputs[1].dataset.auto = '0';
  r.context.planExtraInputsPetLove();
  assert.equal(r.get('planExtraEtaInputs').inputs[0].value, '2026-10-24T09:00', 'Rota igual preserva digitação');
  r.get('planExtraReverse').checked = true;
  assert.equal(r.context.extraPayloadPetLove().reversa, true, 'Cadastro extra envia a marcação reversa');
  assert.match(r.context.renderRouteBases({service:'[REV] PetLog/PE - PetLog/MG',routeBases:[{name:'PetLog/PE'},{name:'PetLog/MG'}]}), /class="routeReverse">\[REV\]</, 'Rota reversa exibe a identificação antes da primeira base');
  assert.doesNotMatch(r.context.renderRouteBases({service:'PetLog/PE - PetLog/MG',routeBases:[{name:'PetLog/PE'},{name:'PetLog/MG'}]}), /routeReverse/, 'Rota comum não recebe identificação');
  r.get('planExtraDest1').value = ''; r.context.planExtraInputsPetLove();
  assert.equal(r.get('planExtraEtaInputs').inputs[0].value, '', 'Alterar prefixo da rota invalida ETA da nova parada');
  r.eval("dadosPlanPetLove.programacao=[{key:'k',protocol:'PETL2',revision:'rev2',tipologia:'Bitrem',origin:'PetLog/MG',etaOrigem:'2026-10-24T08:00',destinations:['B'],etas:['2026-10-24T12:00'],observacoes:'Preservar observação'}]");
  await r.context.editarProgramacaoPetLove('k');
  assert.equal(r.get('planExtraNotes').value, 'Preservar observação');
  assert.equal(r.context.extraPayloadPetLove().expectedRevision, 'rev2');

  // Ranking usa índice interno; o nome nunca é interpolado em código/atributo de evento.
  const owner = "D'Ávila <img src=x onerror=alert(1)>";
  r.context.renderRank('ranking', [{label: owner, count: 1}], 'frotista');
  const html = r.get('ranking').innerHTML;
  assert.ok(!html.includes('onclick=')); assert.ok(!html.includes('<img'));
  let selected;
  r.context.applyManagerFilter = (type, value) => { selected = {type, value}; };
  const button = {dataset: {rankIndex: '0'}};
  r.get('ranking').onclick({target: {closest: () => button}});
  assert.deepEqual(selected, {type: 'frotista', value: owner});

  r.eval("fleetData.assigned=[{protocol:'PETL3',revision:'a',driver:'A',plate:'ABC1D23'}]");
  r.context.cachePostIt('PETL3', 'antigo');
  r.eval("fleetData.assigned[0].revision='b';fleetData.assigned[0].plate='DEF4G56'");
  r.context.invalidatePostIts();
  assert.equal(r.eval('postItCache.PETL3'), undefined, 'Nova composição invalida POST-IT');

  // A imagem é preparada na seleção e reutilizada ao salvar, sem duas compressões.
  let compressions = 0;
  r.context.prepareImageFile = async () => { compressions++; return {type: 'image/jpeg', size: 10}; };
  r.context.blobToBase64 = async () => 'base64';
  const photo = {name: 'foto.jpg', size: 100, type: 'image/jpeg'};
  r.get('eventEvidence').files = [photo];
  r.context.validateEvidenceSelection(r.get('eventEvidence'));
  await flush();
  const evidence = await r.context.prepareEvidencePayloads('eventEvidence');
  assert.equal(compressions, 1); assert.equal(evidence[0].dataBase64, 'base64');
  r.context.prepareImageFile = async () => { throw new Error('imagem inválida'); };
  r.get('eventEvidence').files = [{...photo, name: 'erro.jpg'}]; r.context.validateEvidenceSelection(r.get('eventEvidence')); await flush();
  await assert.rejects(r.context.prepareEvidencePayloads('eventEvidence'), /imagem inválida/);

  // Checklist envia apenas diferenças e guarda texto local se o servidor detectar conflito.
  const notesLoad = r.context.openChecklistNotes();
  r.calls.at(-1).resolve({day: '2026-10-23', revision: 'revNotas', notas: {GERAL: 'original', PETL1: 'inalterada'}, viagens: [{protocol: 'PETL1', driver: 'A', status: 'EM ANDAMENTO D1'}]});
  await notesLoad;
  r.get('checklistGeneralNote').value = 'rascunho';
  const notesSave = r.context.saveChecklistNotes(); const notesCall = r.calls.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(notesCall.arg.notas)), {GERAL: 'rascunho'});
  assert.deepEqual(JSON.parse(JSON.stringify(notesCall.arg.originalNotas)), {GERAL: 'original'});
  assert.equal(notesCall.arg.day, '2026-10-23'); assert.equal(notesCall.arg.expectedRevision, 'revNotas');
  notesCall.reject({message: 'CONFLITO: atualizado por outro operador'}); await notesSave;
  assert.equal(r.get('checklistGeneralNote').value, 'rascunho'); assert.equal(r.get('checklistNotesOverlay').classList.contains('show'), true);

  r.eval("managerPane='trips';analyticsData={kpis:{},filterOptions:{},routes:Array.from({length:120},(_,i)=>({protocol:'PETL'+i,status:'EM ANDAMENTO D1',stops:[]})),recentEvents:[]}");
  r.context.renderAnalytics();
  assert.equal((r.get('managerRoutesWrap').innerHTML.match(/<tr onclick=/g)||[]).length, 50, 'Render gerencial limita DOM à página');
  assert.match(r.get('managerRouteCount').textContent, /120/);
  r.context.changeManagerPage('routes', 1);
  assert.match(r.get('managerRoutesWrap').innerHTML, /PETL50/);
  assert.ok(!r.get('managerRoutesWrap').innerHTML.includes('<strong>PETL0</strong>'));
  const details1=r.context.openManagerTrip('PETL1',1),detailsCall1=r.calls.at(-1);
  const details2=r.context.openManagerTrip('PETL2',2),detailsCall2=r.calls.at(-1);
  assert.equal(detailsCall2.arg.page,2);assert.equal(detailsCall2.arg.pageSize,50);
  const dossier=protocol=>({ok:true,trip:{protocol,stops:[]},events:[],pagination:{page:2,pageSize:50,total:120,totalPages:3}});
  detailsCall2.resolve(dossier('PETL2'));await details2;detailsCall1.resolve(dossier('PETL1'));await details1;
  assert.match(r.get('managerTripTitle').textContent,/PETL2/,'Dossiê anterior não sobrepõe o recém aberto');
  assert.match(r.get('managerTripPagination').innerHTML,/Página 2 de 3/);

  const m = runtime('Meli.html', {now: Date.parse('2026-10-24T01:00:00Z')});
  assert.equal(m.get('to').value, '2026-10-23', 'Filtro inicial usa calendário brasileiro às 22h');
  assert.equal(m.calls[0].name, 'getMeliDashboardData', 'Meli consulta sem aguardar gráficos');
  assert.equal(m.document.head.children.length, 0);
  m.get('search').value = 'nova'; const meliNew = m.context.loadMeli();
  const response = tag => ({ok: true, summary: {total: tag, today: 0, lanes: 0}, lanes: [], cancellations: [], pagination: {page: 1, totalPages: 1, total: 0}, lastRun: {at: '22/10/2026 12:00:00', timestampMs: Date.parse('2026-10-22T15:00:00Z')}, laneRanking: []});
  m.calls[1].resolve(response(2)); await meliNew; m.calls[0].resolve(response(1)); await flush();
  assert.equal(m.get('sTotal').textContent, 2, 'Resposta Meli antiga não sobrescreve filtros novos');
  assert.match(m.get('freshness').innerHTML, /dot stale/);
  assert.equal(m.document.head.children.length, 1, 'Gráficos carregam depois dos dados');
  const meliChartPromise = m.context.renderCharts();
  m.document.head.children[0].onerror(); await meliChartPromise;
  assert.equal(m.get('sTotal').textContent, 2, 'Falha de gráficos não remove dados');
  assert.match(m.get('detectedChart').innerHTML, /indisponíveis/);
  console.log('OK: frontend revisão — dados independentes de gráficos, dedup/race/delta, ETAs, revisões, ranking seguro, cache, anexos e conflitos.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
