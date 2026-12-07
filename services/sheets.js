const http = require('http');
const https = require('https');
const { esperar } = require('../lib/utils');

const BOT_UA = 'PetLoveReportBot/2.1.0';

function ehStatusOperacionalAtivo(status) {
  const s = String(status || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();

  return (
    s.startsWith('EM ANDAMENTO') ||
    s.startsWith('NO DESTINO') ||
    s.startsWith('POSTO FISCAL') ||
    s === 'NA ORIGEM' ||
    s === 'AG DESCARGA' ||
    s === 'PERNOITE' ||
    s === 'PERMITE' ||
    s === 'PARADO' ||
    s === 'AG APRESENTACAO' ||
    s === 'AG. APRESENTACAO'
  );
}

function validarConfig(config) {
  const url = String(config?.webApp?.url || '').trim();
  const token = String(config?.webApp?.apiToken || '').trim();

  if (!url || /COLE_AQUI/i.test(url)) {
    throw new Error('A URL do Web App ainda não foi configurada em config.js. Cole em config.webApp.url a URL terminada em /exec.');
  }
  if (!/^https:\/\//i.test(url)) throw new Error('config.webApp.url precisa ser uma URL HTTPS válida.');
  if (/\/dev(?:[?#]|$)/i.test(url)) throw new Error('A URL configurada termina em /dev. Use a URL pública da implantação terminada em /exec.');
  if (!/\/exec(?:[?#]|$)/i.test(url)) throw new Error('A URL do Web App precisa ser a URL pública da implantação, terminada em /exec.');
  if (!token) throw new Error('config.webApp.apiToken está vazio.');
  return { url, token };
}

function montarUrlApi(config, modo = 'viagens', params = {}) {
  const { url, token } = validarConfig(config);
  const u = new URL(url);
  u.searchParams.set('api', modo);
  u.searchParams.set('token', token);
  for (const [k, v] of Object.entries(params || {})) {
    if (v == null || String(v) === '') continue;
    u.searchParams.set(k, String(v));
  }
  u.searchParams.set('_t', Date.now().toString());
  return u.toString();
}

function requestViaNode(url, timeoutMs, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 6) return reject(new Error('Muitos redirecionamentos ao consultar o Web App.'));
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, {
      headers: {
        'User-Agent': BOT_UA,
        'Accept': 'application/json,text/plain,*/*',
        'Cache-Control': 'no-cache'
      }
    }, res => {
      const status = Number(res.statusCode || 0);
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        res.resume();
        return requestViaNode(new URL(location, url).toString(), timeoutMs, redirects + 1).then(resolve, reject);
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status, body }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timeout de ${timeoutMs} ms ao consultar o Web App.`)));
    req.on('error', reject);
  });
}

async function requestJson(url, timeoutMs) {
  if (typeof fetch === 'function') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        cache: 'no-store',
        headers: { 'Accept': 'application/json,text/plain,*/*', 'User-Agent': BOT_UA },
        signal: controller.signal
      });
      return { status: res.status, body: await res.text() };
    } finally {
      clearTimeout(timer);
    }
  }
  return requestViaNode(url, timeoutMs);
}

async function postarApi(config, modo, payload) {
  const { url, token } = validarConfig(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(5000, Number(config?.webApp?.timeoutMs || 30000)));
  try {
    const response = await fetch(url, {method:'POST',redirect:'follow',signal:controller.signal,
      headers:{'Content-Type':'application/json','Accept':'application/json'},
      body:JSON.stringify({api:modo,token,...payload})});
    if (!response.ok) throw new Error(`Web App respondeu HTTP ${response.status}.`);
    const result = await response.json();
    if (!result?.ok) throw new Error(String(result?.error || 'Web App recusou a gravação.'));
    return result;
  } finally { clearTimeout(timer); }
}

function erroTransitórioHttp(status) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function consultarApi(config, modo = 'viagens', log = () => {}, params = {}) {
  const inicio=Date.now();
  const timeoutMs = Math.max(5000, Number(config?.webApp?.timeoutMs || 30000));
  const maxTentativas = 3;
  let ultimoErro = null;

  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    const url = montarUrlApi(config, modo, params);
    try {
      const resposta = await requestJson(url, timeoutMs);
      if (resposta.status < 200 || resposta.status >= 300) {
        const err = new Error(`Web App respondeu HTTP ${resposta.status}.`);
        err.transitorio = erroTransitórioHttp(resposta.status);
        throw err;
      }

      let json;
      try {
        json = JSON.parse(resposta.body);
      } catch {
        const corpo = String(resposta.body || '');
        const amostra = corpo.replace(/\s+/g, ' ').slice(0, 220);
        if (/accounts\.google\.com|sign in|fazer login|google accounts/i.test(corpo)) {
          throw new Error('O Web App redirecionou para login Google. Confirme que a implantação usa /exec e acesso sem login.');
        }
        throw new Error(`Web App não retornou JSON válido. Resposta: ${amostra}`);
      }

      if (!json || json.ok !== true) {
        throw new Error(`Web App retornou erro: ${json?.error || 'resposta desconhecida'}`);
      }
      if(config.desempenho?.logTempos)log(`⏱️ API ${modo}: ${Date.now()-inicio}ms (${tentativa} tentativa(s)).`);
      return json;
    } catch (e) {
      ultimoErro = e;
      const transitorio = e?.transitorio || /timeout|aborted|fetch failed|ECONN|EAI_AGAIN|socket/i.test(String(e?.message || e));
      if (!transitorio || tentativa >= maxTentativas) throw e;
      const esperaMs = 1000 * (2 ** (tentativa - 1));
      log(`⚠️ Falha temporária ao consultar a API (${tentativa}/${maxTentativas}): ${e.message || e}. Nova tentativa em ${esperaMs / 1000}s.`);
      await esperar(esperaMs);
    }
  }
  throw ultimoErro || new Error('Falha desconhecida ao consultar o Web App.');
}

async function aguardarAcessoApi(_page, config, log) {
  const health = await consultarApi(config, 'health', log);
  log(`✅ API PetLove acessível sem login Google. Viagens ativas informadas: ${Number(health.activeTrips || 0)}.`);
  return true;
}

async function buscarViagensApi(_page, config, log, { silent = false } = {}) {
  const json = await consultarApi(config, 'viagens', log);
  const dados = Array.isArray(json.data) ? json.data : [];
  const ativas = dados.filter(v => ehStatusOperacionalAtivo(v.statusViagem));
  if (!silent) log(`Web App PetLove: ${dados.length} viagem(ns) recebida(s); ${ativas.length} operacionalmente ativa(s).`);
  return ativas;
}

async function buscarEvidenciaApi(config, { protocolo, status, statusEventId, lastEventId, sentEvidenceIds }, log = () => {}) {
  const json = await consultarApi(config, 'evidencia', log, {
    protocol: protocolo,
    status,
    statusEventId,
    lastEventId,
    sentEvidenceIds
  });
  return json;
}

async function consultarAvisosFiscais(config, { afterRow = 1, baseline = false, replayFrom = '', limit = 200 } = {}, log = () => {}) {
  return consultarApi(config, 'fiscal_alertas', log, { afterRow, baseline: baseline ? '1' : '', replayFrom, limit });
}

async function baixarPrimeiraEvidenciaFiscal(config, { row, eventId }, log = () => {}) {
  return consultarApi(config, 'fiscal_evidencia', log, { row, eventId });
}

async function buscarObsChecklist(config,log=()=>{}) {
  return consultarApi(config,'checklist_obs',log);
}
async function registrarBatimentoManual(config,{busy=false}={},log=()=>{}) {
  return consultarApi(config,'manual_ping',log,{busy:busy?'1':'0'});
}
async function buscarPedidoManual(config,log=()=>{}) {
  return consultarApi(config,'manual_claim',log);
}
async function confirmarPedidoManual(config,{id,claimToken,status,detail},log=()=>{}) {
  return consultarApi(config,'manual_finish',log,{id,claimToken,status,detail});
}

module.exports = {
  buscarObsChecklist,
  registrarBatimentoManual,
  buscarPedidoManual,
  confirmarPedidoManual,
  consultarAvisosFiscais,
  baixarPrimeiraEvidenciaFiscal,
  ehStatusOperacionalAtivo,
  validarConfig,
  montarUrlApi,
  consultarApi,
  postarApi,
  aguardarAcessoApi,
  buscarViagensApi,
  buscarEvidenciaApi
};
