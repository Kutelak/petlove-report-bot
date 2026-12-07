'use strict';
const { esperar } = require('../lib/utils');
const {randomUUID}=require('node:crypto');

function cfgMeli(config) {
  const defaults = {
    url: 'https://losungexpress.app.br/programacao-meli.php',
    loginUrl: 'https://losungexpress.app.br/login.php'
  };
  return {
    url: String(config?.meli?.url || defaults.url).trim(),
    loginUrl: String(config?.meli?.loginUrl || defaults.loginUrl).trim(),
    horario: String(config?.meli?.horario || '12:00').trim(),
    timeoutLoginMs: Number(config?.meli?.timeoutLoginMs || 600000),
    apiPath: String(config?.meli?.apiPath || 'api/programacao-meli/listar.php').trim(),
    limite: Math.max(20, Math.min(Number(config?.meli?.limite || 100), 200)),
    concorrencia: Math.max(1, Math.min(Number(config?.meli?.concorrencia || 3), 5)),
    apiTimeoutMs: Number(config?.meli?.apiTimeoutMs || 35000)
  };
}

function apiUrl(cfg, pagina, limite) {
  const base = new URL(cfg.url);
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('URL da Programação MELI inválida.');
  const url = new URL(cfg.apiPath, base);
  if (url.origin !== base.origin) throw new Error('A API do MELI deve estar na mesma origem da Programação.');
  url.searchParams.set('pagina', String(pagina));
  url.searchParams.set('limite', String(limite));
  return url.toString();
}

function routeIsLogin(url) {
  return /\/login(?:\.php)?(?:[?#]|$)/i.test(String(url || ''));
}

// page.request compartilha os cookies do contexto persistente do navegador.
// Ao contrário de page.evaluate(), NÃO é interrompido por navegação após login.
async function buscarPaginaApi(page, cfg, pagina, limite, tentativas = 3) {
  const url = apiUrl(cfg, pagina, limite);
  let lastError;
  for (let attempt = 1; attempt <= tentativas; attempt++) {
    try {
      const response = await page.request.get(url, {
        headers: { Accept: 'application/json' },
        timeout: cfg.apiTimeoutMs,
        maxRedirects: 5
      });
      const contentType = String(response.headers()['content-type'] || '').toLowerCase();
      if (!contentType.includes('json')) {
        throw new Error(`Página ${pagina}: sessão não autenticada ou resposta não JSON (HTTP ${response.status()}).`);
      }
      const json = await response.json();
      if (!response.ok() || !json || json.success !== true) {
        throw new Error(String(json?.message || `Falha no endpoint MELI (HTTP ${response.status()})`));
      }
      return json.data || {};
    } catch (err) {
      lastError = err;
      if (attempt < tentativas) await esperar(Math.min(900 * attempt, 2500));
    }
  }
  throw lastError || new Error(`Falha consultando página ${pagina}.`);
}

async function apiDisponivel(page, cfg) {
  try {
    await buscarPaginaApi(page, cfg, 1, 1, 1);
    return true;
  } catch (_) {
    return false;
  }
}

async function aguardarAcessoMeli(page, config, log) {
  const cfg = cfgMeli(config);
  if (!cfg.url) throw new Error('URL da Programação do Mercado Livre ausente no config.js.');

  // Abra primeiro a rota interna. Em uma sessão expirada, o servidor normalmente
  // redirecionará para login.php, e o operador poderá autenticar-se manualmente.
  await page.goto(cfg.url, { waitUntil: 'domcontentloaded', timeout: 60000 })
    .catch(err => log(`MELI: abertura inicial com ressalva (${err.message}).`));
  if (await apiDisponivel(page, cfg)) {
    log('✅ Programação Mercado Livre disponível para coleta.');
    return true;
  }

  let showedLogin = false;
  let lastNotice = 0;
  const start = Date.now();
  while (Date.now() - start < cfg.timeoutLoginMs) {
    if (!showedLogin) {
      log('🔐 Faça login no LosungWeb na aba aberta. A coleta aguardará a autenticação, sem enviar mensagens.');
      showedLogin = true;
      if (cfg.loginUrl && !routeIsLogin(page.url())) {
        // Se o portal não tiver redirecionado automaticamente, mostramos o formulário.
        await page.goto(cfg.loginUrl, { waitUntil: 'domcontentloaded', timeout: 45000 })
          .catch(() => {});
      }
    }
    // A resposta HTTP autenticada é a fonte de verdade; não usar page.evaluate.
    if (await apiDisponivel(page, cfg)) {
      log('✅ Login reconhecido. Programação Mercado Livre disponível para coleta.');
      return true;
    }
    if (Date.now() - lastNotice > 60000) {
      const remaining = Math.max(0, Math.ceil((cfg.timeoutLoginMs - (Date.now() - start))/60000));
      log(`⏳ Aguardando autenticação LosungWeb (${remaining} min restantes).`);
      lastNotice = Date.now();
    }
    await esperar(2500);
  }
  throw new Error('Tempo limite aguardando login manual no LosungWeb. Repita o teste após autenticar-se.');
}

function minimizarRota(r) {
  return {
    route_id: String(r?.route_id ?? ''),
    code: String(r?.code ?? ''),
    status: String(r?.status ?? ''),
    general_status: String(r?.general_status ?? ''),
    motivo_cancelamento: String(r?.motivo_cancelamento ?? ''),
    data_prog: String(r?.data_prog ?? ''),
    origem_facility_id: String(r?.origem_facility_id ?? ''),
    destino_facility_id: String(r?.destino_facility_id ?? ''),
    carrier: String(r?.carrier ?? ''),
    perfil_contratado: String(r?.perfil_contratado ?? r?.perfil ?? '')
  };
}

async function buscarTodasRotasMeli(page, config, log) {
  const cfg = cfgMeli(config);
  const first = await buscarPaginaApi(page, cfg, 1, cfg.limite);
  const total = Number(first.total || 0);
  const pageLimit = Number(first.limite || cfg.limite) || cfg.limite;
  const totalPages = Math.max(1, Math.ceil(total / pageLimit));
  if (totalPages > 400 || total > 20000) throw new Error('Quantidade de páginas MELI acima do limite de segurança.');
  const all = Array.isArray(first.rotas) ? first.rotas.map(minimizarRota) : [];

  for (let start = 2; start <= totalPages; start += cfg.concorrencia) {
    const ps = [];
    for (let i = start; i < start + cfg.concorrencia && i <= totalPages; i++) {
      ps.push(buscarPaginaApi(page, cfg, i, cfg.limite));
    }
    // Lotes pequenos, com retry por página, para evitar sobrecarga no portal.
    const batch = await Promise.all(ps);
    for (const part of batch) if (Array.isArray(part.rotas)) all.push(...part.rotas.map(minimizarRota));
  }
  const routes = all.filter(r => r.route_id);
  if (routes.length < total && routes.length < total * 0.9) {
    throw new Error(`Coleta incompleta: ${routes.length} de ${total} rotas recebidas. Snapshot NÃO enviado.`);
  }
  log(`📦 MELI: ${routes.length} rota(s) coletada(s) em ${totalPages} página(s).`);
  return routes;
}

async function enviarSnapshotDashboard(routes, config, log) {
  const baseUrl = String(config?.webApp?.url || '').trim();
  const token = String(config?.webApp?.apiToken || '').trim();
  if (!baseUrl || !token) throw new Error('Web App/API token não configurados no config.js.');
  const u = new URL(baseUrl);
  const now = new Date();
  const collectionId = `MELI_${now.toISOString().slice(0,10)}_${randomUUID()}`;
  const bodyPayload=JSON.stringify({api:'meli-ingest',token,collectionId,source:'LOSUNG_MELI',routes});
  const timeout=Math.max(5000,Number(config.meli?.apiTimeoutMs||35000));
  let json;
  for(let attempt=1;attempt<=3;attempt++){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
  try {
  const res = await fetch(u.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: bodyPayload,
    redirect: 'follow',signal:controller.signal
  });
  const body = await res.text();
  try { json = JSON.parse(body); } catch (_) { throw new Error(`Dashboard respondeu conteúdo inesperado (HTTP ${res.status}).`); }
  if (!json || json.ok !== true) throw new Error(json?.error || `Falha ao gravar snapshot (HTTP ${res.status}).`);
  break;
  }catch(error){
    if(attempt===3||/unauthorized|token|inválid|invalid|acima do limite/i.test(String(error.message||error)))throw error;
    log(`⚠️ MELI: confirmação da coleta falhou (${attempt}/3); recuperando a mesma coleta, sem criar outro identificador.`);
    await esperar(attempt*1000);
  }finally{clearTimeout(timer);}
  }
  log(`✅ MELI: snapshot salvo. ${json.total} rota(s), ${json.canceled} cancelada(s), ${json.newCanceled} ocorrência(s) registrada(s).`);
  return json;
}

async function executarColetaMeli({ page, config, log }) {
  await aguardarAcessoMeli(page, config, log);
  const routes = await buscarTodasRotasMeli(page, config, log);
  if (!routes.length) throw new Error('A coleta do Mercado Livre retornou zero rotas; snapshot descartado por segurança.');
  return enviarSnapshotDashboard(routes, config, log);
}

module.exports = {
  cfgMeli,
  minimizarRota,
  apiUrl,
  buscarPaginaApi,
  aguardarAcessoMeli,
  buscarTodasRotasMeli,
  enviarSnapshotDashboard,
  executarColetaMeli
};
