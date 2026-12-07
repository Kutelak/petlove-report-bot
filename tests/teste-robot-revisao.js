'use strict';
// Somente funções locais e dependências simuladas: sem navegador, rede ou mensagens.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const coords = require('../lib/coordinates');
const { BrkParser } = require('../parsers/brkParser');
const { trackingConfig, validarHorarioPosicao } = require('../services/tracking');
const { prepararEntrada } = require('../services/manualPositions');
const { executarOperacaoWhatsapp, iniciarEnvioWhatsapp, confirmarEnvio, esperarWhatsApp, withWhatsappLock } = require('../services/whatsapp');
const { monitorarFallback } = require('../services/brkFallback');
const { StateStore } = require('../lib/state');

function horarioPre(ms) {
  const d = new Date(ms - 3 * 3600000);
  const pad = n => String(n).padStart(2, '0');
  return `[${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}, ${pad(d.getUTCDate())}/${pad(d.getUTCMonth()+1)}/${d.getUTCFullYear()}] Base:`;
}

async function run() {
  assert.equal(coords.normalizarCoords({ lat:'', lon:'' }), null);
  assert.equal(coords.normalizarCoords({ lat:null, lng:null }), null);
  assert.equal(coords.normalizarCoords({ lat:true, lng:false }), null);
  assert.equal(coords.normalizarCoords({ lat:-91, lng:-34 }), null);
  assert.deepEqual(coords.normalizarCoords({ lat:'0', lon:'-34,25' }), { lat:0, lng:-34.25 });
  assert.deepEqual(coords.extrairCoordenadas('-7,123; -34,567'), { lat:-7.123, lng:-34.567 });
  assert.equal(coords.extrairCoordenadas('-100,-34'), null);
  const mapa = 'https://www.google.com/maps/place/X/@-23.5,-46.6,14z/data=!3d-23.555!4d-46.633';
  assert.deepEqual(coords.coordsDaUrl(mapa), { lat:-23.555, lng:-46.633 });
  assert.deepEqual(coords.coordsDaUrl('https://www.google.com/maps?q=-7%2C-34'), { lat:-7, lng:-34 });
  assert.equal(coords.coordsDaUrl('https://www.google.com/maps?q=%invalido'), null);
  assert.throws(() => coords.limparLinkMaps('https://google.com.exemplo.com/maps?q=-7,-34'));
  assert.deepEqual(prepararEntrada('ABC1D23', mapa).posicao.coords, { lat:-23.555, lng:-46.633 });

  const parser = new BrkParser(['ABC1D23', 'XYZ1234']);
  parser.consumir({ autor:'Base', texto:'ABC1D23' });
  assert.equal(parser.consumir({ autor:'Base', texto:'XYZ-1234 -7.1,-35.2' })[0].placa, 'XYZ1234');
  assert.equal(parser.consumir({ autor:'Base', texto:'ABC 1D23 -7.3,-35.4' })[0].placa, 'ABC1D23');
  assert.equal(parser.consumir({ autor:'Base', texto:'XYZ - 1234 -7.3,-35.4' })[0].placa, 'XYZ1234');
  assert.equal(parser.consumir({ autor:'Base', texto:'XYZ-123 -7.5,-35.6' }).length, 0);
  assert.equal(parser.consumir({ autor:'Base', texto:'-7.7,-35.8' }).length, 0, 'placa ilegível deve limpar o contexto');
  const ponto = parser.consumir({ autor:'Base', texto:'ABC1D23 ' + mapa })[0];
  assert.deepEqual(ponto.coords, { lat:-23.555, lng:-46.633 });
  console.log('✅ Coordenadas unificadas, pin do Maps e placas com hífen/espaço sem misturar caminhões.');

  const agora = Date.parse('2026-10-23T13:50:00-03:00');
  assert.equal(coords.parseHorarioBrasil('23/10/2026 13:50:00'), agora);
  assert.equal(coords.parseHorarioBrasil('2026-10-23 13:50:00'), agora);
  assert.equal(coords.parseHorarioBrasil('31/02/2026 10:00:00'), null);
  const cfg = trackingConfig({ tracking:{} });
  for (const idadeMin of [10, 23, 40, 24 * 60]) {
    const data = new Date(agora - idadeMin * 60000).toISOString();
    assert.equal(validarHorarioPosicao({ placa:'ABC1D23', horarioPosicao:data }, cfg, agora).positionAt, data);
  }
  assert.throws(() => validarHorarioPosicao({ placa:'ABC1D23', horarioPosicao:'' }, cfg, agora), { code:'TRACKING_TIMESTAMP_UNKNOWN' });
  assert.throws(() => validarHorarioPosicao({ placa:'ABC1D23', horarioPosicao:'23/10/2026 14:10:00' }, cfg, agora), { code:'TRACKING_TIMESTAMP_INVALID' });
  assert.equal(validarHorarioPosicao({ placa:'ABC1D23', horarioPosicao:'' }, { ...cfg, horarioDesconhecido:'aceitar' }, agora).positionAt, null);
  console.log('✅ Posições com 23 min, 40 min e 24 h aceitas; validação do horário preservada.');

  const page = {};
  await assert.rejects(() => executarOperacaoWhatsapp(page, {}, { timeoutMs:40 }, async () => {
    await iniciarEnvioWhatsapp(async () => {});
    await confirmarEnvio(page, { isVisible:async()=>true, innerText:async()=>{throw Error('DOM desconectado');} });
  }), { code:'WHATSAPP_SEND_UNCERTAIN' });
  let cliques = 0, reservas = 0;
  await assert.rejects(() => executarOperacaoWhatsapp(page, {}, { onBeforeSend:()=>{reservas++;} }, async () => {
    await iniciarEnvioWhatsapp(async () => { cliques++; throw Error('click sem confirmação'); });
  }), { code:'WHATSAPP_SEND_UNCERTAIN' });
  assert.equal(cliques, 1); assert.equal(reservas, 1);
  await assert.rejects(() => executarOperacaoWhatsapp(page, {}, {}, async () => { throw Error('sem menção'); }), { code:'WHATSAPP_PRE_SEND' });
  const offline = { url:()=> 'https://web.whatsapp.com', locator:()=>({isVisible:async()=>false}) };
  const inicio = Date.now();
  await assert.rejects(() => executarOperacaoWhatsapp(offline, {}, { timeoutMs:50 }, () => esperarWhatsApp(offline, {}, ()=>{})), { code:'WHATSAPP_PRE_SEND' });
  assert(Date.now()-inicio < 1000, 'desconexão durante operação não pode esperar login indefinidamente');
  let liberar, executou = false;
  const ocupado = withWhatsappLock(page, () => new Promise(resolve => { liberar = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(() => executarOperacaoWhatsapp(page, {}, { timeoutMs:40 }, async () => { executou=true; }), { code:'WHATSAPP_PRE_SEND' });
  liberar(); await ocupado;
  await withWhatsappLock(page, async () => {});
  assert.equal(executou, false, 'operação vencida na fila não deve tocar a interface depois');
  console.log('✅ WhatsApp: DOM não confirma envio, um clique, reserva, prazos e exclusão da fila preservados.');

  const tempPrefix = path.join(__dirname, '.tmp-robot-review-');
  const dir = fs.mkdtempSync(tempPrefix);
  const nowOriginal = Date.now;
  let clock = Date.now(), requests = 0;
  const config = { arquivos:{ estado:path.join(dir,'state.json') }, brk:{ modo:'auto',intervaloLeituraMs:1000 }, whatsapp:{grupoBrk:'TESTE'} };
  const state = new StateStore(config.arquivos.estado);
  try {
    Date.now = () => clock;
    const baseDeps = { baseline:async()=>new Set(), abrir:async()=>{}, ler:async()=>[], lerManual:()=>null, pausa:async ms=>{clock+=ms;} };
    const simulate = (id, solicitar, extras={}) => monitorarFallback({
      whatsappPage:page, config,state,cycleId:id,log:()=>{},pendentes:new Set(['ABC1D23']),
      deadline:new Date(clock+100),inicioCicloMs:clock,ausenciaConfirmada:['ABC1D23'],protocolosPorPlaca:{ABC1D23:['PETL1']},
      onPosition:async()=>{},dependencias:{...baseDeps,solicitar},...extras
    });
    await simulate('2026-10-23_0750', async()=>{requests++;throw Object.assign(Error('menção não encontrada'),{code:'WHATSAPP_PRE_SEND'});});
    assert.equal(state.wasBrkAbsenceRequested('2026-10-23','PETL1','ABC1D23'),false);
    await simulate('2026-10-23_0850', async(_p,_g,_t,_c,_l,opts)=>{requests++;opts.onBeforeSend();});
    assert.equal(requests,2,'falha anterior ao clique precisa permitir pedido no próximo ciclo');
    assert.equal(state.wasBrkAbsenceRequested('2026-10-23','PETL1','ABC1D23'),true);
    assert.equal(state.getBrkRequest('2026-10-23_0850','ABC1D23').status,'confirmed');

    let uncertainRequests=0, received=0;
    const technical = { ausenciaConfirmada:[] };
    await simulate('2026-10-23_0950', async(_p,_g,_t,_c,_l,opts)=>{uncertainRequests++;opts.onBeforeSend();throw Object.assign(Error('UI caiu após clique'),{code:'WHATSAPP_SEND_UNCERTAIN'});}, technical);
    assert.equal(state.getBrkRequest('2026-10-23_0950','ABC1D23').status,'uncertain');
    await simulate('2026-10-23_0950', async()=>{uncertainRequests++;}, {
      ...technical,
      onPosition:async()=>{received++;},
      dependencias:{...baseDeps,solicitar:async()=>{uncertainRequests++;},ler:async()=>[{dataId:'resposta',direcao:'in',autor:'Base',texto:'ABC1D23 -7.1,-35.2',pre:horarioPre(clock)}]}
    });
    assert.equal(uncertainRequests,1,'retomar envio incerto não pode duplicar pedido');
    assert.equal(received,1,'resposta posterior à reserva não pode virar baseline ao reiniciar');
    console.log('✅ BRK: pré-envio libera retry; entrega incerta persiste e resposta após reinício é aproveitada.');
  } finally {
    Date.now = nowOriginal;
    state.close?.();
    assert(path.resolve(dir).startsWith(tempPrefix));
    fs.rmSync(dir, { recursive:true, force:true });
  }
}

run().catch(error => { console.error(error); process.exitCode=1; });
