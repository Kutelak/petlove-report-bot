const { esperar, normalizarPlaca } = require('../lib/utils');
const { extrairCoordenadas: parseCoords, coordsDaUrl: coordsFromMapsUrl, parseHorarioBrasil } = require('../lib/coordinates');

// Limitação HTTP 429: compartilhar o cooldown entre todas as placas da instância.
// Não insistir com F5/login em loop: pioraria o limite imposto pelo servidor.
let limiteAteMs_ = 0;
let numero429_ = 0;
let ultimo429Ms_ = 0;
// Um único refresh forçado da frota a cada 60s, mesmo consultando várias placas.
let ultimaAtualizacaoForcadaMs_ = 0;
let ultimaRecuperacaoPaginaMs_ = 0;
const pageLocks_ = new WeakMap();

async function withTrackingPageLock_(page,action) {
  const previous=pageLocks_.get(page)||Promise.resolve();
  let release;
  const current=new Promise(resolve=>{release=resolve});
  pageLocks_.set(page,current);
  await previous.catch(()=>{});
  try{return await action()}
  finally{release();if(pageLocks_.get(page)===current)pageLocks_.delete(page)}
}

function erro429_(delayMs) {
  const e = new Error(`Losung Tracking limitou acessos (HTTP 429). Nova tentativa após ${Math.ceil(delayMs / 1000)}s; BRK/manual permanece disponível.`);
  e.code = 'TRACKING_RATE_LIMIT';
  e.retryAfterMs = delayMs;
  return e;
}

function verificarCooldownTracking_() {
  const restam = limiteAteMs_ - Date.now();
  if (restam > 0) throw erro429_(restam);
}

function retryAfterMs_(response) {
  try {
    const value = response?.headers?.()['retry-after'];
    if (!value) return 0;
    const secs = Number(value);
    if (Number.isFinite(secs) && secs >= 0) return secs * 1000;
    const when = Date.parse(String(value));
    return Number.isFinite(when) ? Math.max(0, when - Date.now()) : 0;
  } catch (_) { return 0; }
}

async function verificarRateLimitTracking_(page, response, config, log) {
  const status = typeof response?.status === 'function' ? response.status() : 0;
  // Uma página 429 pode ficar aberta com status anterior desconhecido.
  // Só lemos o texto quando o controle da frota não existe.
  let bloqueado = status === 429;
  if (!bloqueado && !await estaLogado(page)) {
    const trecho = await page.locator('body').innerText({ timeout: 1500 }).catch(() => '');
    bloqueado = /(?:429\s*Too\s*Many\s*Requests|Too\s*Many\s*Requests\s*\(?429\)?)/i.test(String(trecho).slice(0, 1600));
  }
  if (!bloqueado) return;
  const agora = Date.now();
  numero429_ = agora - ultimo429Ms_ > 15 * 60 * 1000 ? 1 : Math.min(4, numero429_ + 1);
  ultimo429Ms_ = agora;
  const preferencia = retryAfterMs_(response);
  const padrao = Math.min(10 * 60 * 1000, 90 * 1000 * Math.pow(2, numero429_ - 1));
  const esperaMs = Math.max(preferencia, padrao);
  limiteAteMs_ = Math.max(limiteAteMs_, agora + esperaMs);
  const headers = response?.headers?.() || {};
  const servidor = String(headers.server || '').slice(0, 80);
  const retryAfter = String(headers['retry-after'] || '').slice(0, 80);
  log(`🛑 Tracking HTTP 429 detectado: pausa de ${Math.ceil(esperaMs/1000)}s antes de nova tentativa (sem recarregamentos repetidos).` +
    `${servidor ? ` Servidor: ${servidor}.` : ''}${retryAfter ? ` Retry-After: ${retryAfter}.` : ''}`);
  throw erro429_(esperaMs);
}

async function verificarIndisponibilidadeTracking_(page, response) {
  const status = typeof response?.status === 'function' ? response.status() : 0;
  let erroHttp = status === 404 || status >= 500;
  if (!erroHttp && !await estaLogado(page)) {
    const body = await page.locator('body').innerText({ timeout: 1500 }).catch(() => '');
    erroHttp = /^(?:404 Not Found|50[0-9] (?:Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error))/i
      .test(String(body).trim());
  }
  if (!erroHttp) return;
  const error = new Error(`Losung Tracking indisponível (HTTP ${status || '404/5xx'}). Acionando fallback BRK.`);
  error.code = 'TRACKING_HTTP_ERROR';
  throw error;
}

function trackingConfig(config) {
  const c = config?.tracking || {};
  return {
    url: String(c.url || config?.urls?.tracking || 'https://losungdados.site/tracking/').trim(),
    usuario: String(c.usuario || process.env.LOSUNG_TRACKING_USER || '').trim(),
    senha: String(c.senha || process.env.LOSUNG_TRACKING_PASSWORD || '').trim(),
    loginTimeoutMs: Math.max(5000, Number(c.loginTimeoutMs || 90000)),
    // O ciclo encurta a espera geral, mas um login já enviado precisa de
    // tempo próprio para a sessão e a frota terminarem de carregar.
    authTimeoutMs: Math.max(5000, Number(c.authTimeoutMs || 90000)),
    navigationTimeoutMs: Math.max(5000, Number(c.navigationTimeoutMs || 60000)),
    lookupTimeoutMs: Math.max(5000, Number(c.lookupTimeoutMs || 18000)),
    maxTentativas: Math.max(1, Number(c.maxTentativas || 3)),
    intervaloRetryMs: Math.max(500, Number(c.intervaloRetryMs || 1800)),
    esperaFiltroMs: Math.max(150, Number(c.esperaFiltroMs || 450)),
    toleranciaFuturoMin: c.toleranciaFuturoMin != null && String(c.toleranciaFuturoMin).trim() !== '' && Number.isFinite(Number(c.toleranciaFuturoMin)) ? Math.max(0, Number(c.toleranciaFuturoMin)) : 5,
    horarioDesconhecido: c.horarioDesconhecido === 'aceitar' ? 'aceitar' : 'rejeitar'
  };
}

function validarHorarioPosicao(resultado, c, agora = Date.now()) {
  const ms = parseHorarioBrasil(resultado.horarioPosicao);
  let code = '', detalhe = '';
  if (ms === null && c.horarioDesconhecido !== 'aceitar') {
    code = 'TRACKING_TIMESTAMP_UNKNOWN';
    detalhe = 'horário da posição ausente ou não reconhecido';
  } else if (ms !== null && ms - agora > c.toleranciaFuturoMin * 60000) {
    code = 'TRACKING_TIMESTAMP_INVALID';
    detalhe = 'horário da posição no futuro';
  }
  if (code) {
    const error = new Error(`Tracking ${resultado.placa}: ${detalhe}; necessária localização BRK/manual atualizada.`);
    error.code = code;
    throw error;
  }
  return { ...resultado, positionAt: ms === null ? null : new Date(ms).toISOString() };
}

async function estaLogado(page) {
  return await page.locator('#placaBusca').isVisible().catch(() => false);
}

async function paginaLogin(page) {
  if (/\/tracking\/login(?:[/?#]|$)/i.test(page.url())) return true;
  return await page.locator('input[type="password"]').first().isVisible().catch(() => false);
}

async function preencherLogin(page, usuario, senha, log) {
  const userSelectors = [
    'input[autocomplete="username"]',
    'input[name="username"]',
    'input[name="usuario"]',
    'input[name="user"]',
    'input[type="text"]'
  ];
  let user = null;
  for (const sel of userSelectors) {
    const loc = page.locator(sel).first();
    if (await loc.isVisible().catch(() => false)) { user = loc; break; }
  }

  const pass = page.locator('input[type="password"]').first();
  if (!user || !(await pass.isVisible().catch(() => false))) {
    throw new Error('Tela de login do Losung Tracking encontrada, mas os campos de acesso não foram identificados.');
  }

  await user.fill(usuario);
  await pass.fill(senha);

  const submitSelectors = [
    'button[type="submit"]',
    'input[type="submit"]',
    'button:has-text("Entrar")'
  ];
  let clicked = false;
  for (const sel of submitSelectors) {
    const btn = page.locator(sel).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      clicked = true;
      break;
    }
  }
  if (!clicked) await pass.press('Enter');
  log('🔐 Autenticação no monitoramento de frota enviada.');
}

async function aguardarAcessoTracking(page, config, log) {
  const c = trackingConfig(config);
  let navegouAgora = false;
  let loginEnviado = false;

  verificarCooldownTracking_();
  if (await estaLogado(page)) { numero429_=0; ultimo429Ms_=0; return true; }
  // Após o cooldown, refaz UMA navegação para sair da página HTTP 429.
  // Sem isso o navegador ficaria parado no erro mesmo após o servidor recuperar.
  if (ultimo429Ms_ > 0 && Date.now() >= limiteAteMs_) {
    log('🔄 Tracking: fim da pausa HTTP 429; tentando recuperar a página uma vez.');
    const resp=await page.reload({ waitUntil:'domcontentloaded', timeout:c.navigationTimeoutMs });
    navegouAgora = true;
    await verificarRateLimitTracking_(page, resp, config, log);
    await verificarIndisponibilidadeTracking_(page, resp);
    ultimo429Ms_=0;numero429_=0;limiteAteMs_=0;
    if (await estaLogado(page)) { log('✅ Tracking recuperado após erro 429.'); return true; }
  }
  await verificarRateLimitTracking_(page, null, config, log);

  const atual = page.url();
  if (!/^https?:\/\//i.test(atual) || atual.replace(/\/+$/, '') !== c.url.replace(/\/+$/, '')) {
    const resp = await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: c.navigationTimeoutMs });
    navegouAgora = true;
    await verificarRateLimitTracking_(page, resp, config, log);
    await verificarIndisponibilidadeTracking_(page, resp);
  }

  if (await estaLogado(page)) return true;
  await verificarRateLimitTracking_(page, null, config, log);
  try {
    await verificarIndisponibilidadeTracking_(page, null);
  } catch (e) {
    if (e.code !== 'TRACKING_HTTP_ERROR' ||
        Date.now() - ultimaRecuperacaoPaginaMs_ < 60000) throw e;
    ultimaRecuperacaoPaginaMs_ = Date.now();
    log('🔄 Tracking em erro HTTP; testando recuperação com um único F5.');
    const resp = await page.reload({ waitUntil:'domcontentloaded', timeout:c.navigationTimeoutMs });
    await verificarRateLimitTracking_(page, resp, config, log);
    await verificarIndisponibilidadeTracking_(page, resp);
  }

  // A URL pode continuar em /tracking/ mesmo quando o conteúdo da aba ficou
  // vazio ou em uma página de erro. Uma navegação espaçada recupera a sessão
  // sem tratar a ausência do campo de busca como ausência de veículo.
  if (!navegouAgora && !await paginaLogin(page) &&
      Date.now() - Math.max(ultimaAtualizacaoForcadaMs_, ultimaRecuperacaoPaginaMs_) >= 60000) {
    ultimaRecuperacaoPaginaMs_ = Date.now();
    log('🔄 Tracking: tela da frota indisponível; reabrindo a página uma vez.');
    const resp = await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: c.navigationTimeoutMs });
    await verificarRateLimitTracking_(page, resp, config, log);
    await verificarIndisponibilidadeTracking_(page, resp);
    if (await estaLogado(page)) return true;
  }

  if (await paginaLogin(page)) {
    if (c.usuario && c.senha) {
      await preencherLogin(page, c.usuario, c.senha, log);
      loginEnviado = true;
    } else {
      log('⚠️ Losung Tracking exige login. Faça o login manualmente nesta aba; a sessão ficará salva no perfil do robô.');
    }
  }

  const deadline = Date.now() + (loginEnviado ? c.authTimeoutMs : c.loginTimeoutMs);
  while (Date.now() < deadline) {
    verificarCooldownTracking_();
    if (await estaLogado(page)) {
      log('✅ Losung Tracking disponível.');
      return true;
    }
    await verificarRateLimitTracking_(page, null, config, log);
    await esperar(700);
  }

  const loginAindaAberto = await paginaLogin(page);
  const error = new Error(loginEnviado && loginAindaAberto
    ? 'Login enviado ao Losung Tracking, mas a tela de acesso continuou aberta após a espera. Verifique se o site aceitou as credenciais.'
    : 'Não foi possível acessar o Losung Tracking dentro do tempo limite.');
  error.code = 'TRACKING_TECHNICAL';
  throw error;
}

async function localizarLinhaPlaca(page, placa, timeoutMs) {
  const alvo = normalizarPlaca(placa);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const dataIndex = await page.evaluate(target => {
      const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      for (const row of document.querySelectorAll('#veiculosBody tr')) {
        const plate = row.querySelector('.plate');
        if (plate && norm(plate.textContent) === target) {
          const btn = row.querySelector('button.locate-btn');
          return btn ? String(btn.dataset.index || '') : '';
        }
      }
      return '';
    }, alvo).catch(() => '');

    if (dataIndex !== '') {
      const btn = page.locator(`#veiculosBody button.locate-btn[data-index="${dataIndex}"]`).first();
      if (await btn.count().catch(() => 0)) return btn.locator('xpath=ancestor::tr');
    }
    await esperar(250);
  }
  return null;
}

async function clicarPlacaSemCorridaDom_(page, placa, timeoutMs) {
  const alvo = normalizarPlaca(placa);
  const until = Date.now() + timeoutMs;
  // A tabela é refeita periodicamente pelo Tracking. O botão é localizado e
  // acionado numa única tarefa no navegador, sem reter um Locator obsoleto.
  while (Date.now() < until) {
    const clicked = await page.evaluate(target => {
      const norm = v => String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
      for (const row of document.querySelectorAll('#veiculosBody tr')) {
        if (norm(row.querySelector('.plate')?.textContent) !== target) continue;
        const button = row.querySelector('button.locate-btn');
        if (!button || button.disabled) return false;
        button.click();
        return true;
      }
      return false;
    },alvo).catch(()=>false);
    if (clicked) return true;
    await esperar(200);
  }
  return false;
}

async function lerCardVeiculo(page, placa, timeoutMs) {
  const alvo = normalizarPlaca(placa);
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const visible = await page.locator('#vehicleCard').isVisible().catch(() => false);
    const cardPlate = normalizarPlaca(await page.locator('#cardPlaca').innerText().catch(() => ''));
    if (visible && cardPlate === alvo) {
      const coordsText = await page.locator('#cardCoords').innerText().catch(() => '');
      const mapHref = await page.locator('#cardGoogleMaps').getAttribute('href').catch(() => '');
      const coords = parseCoords(coordsText) || coordsFromMapsUrl(mapHref);
      if (!coords) throw new Error(`Veículo ${alvo} foi localizado, mas a página não forneceu coordenadas válidas.`);

      return {
        placa: alvo,
        coords,
        horarioPosicao: String(await page.locator('#cardHorarioPosicao').innerText().catch(() => '') || '').trim(),
        posicao: String(await page.locator('#cardPosicao').innerText().catch(() => '') || '').trim(),
        situacaoVeiculo: String(await page.locator('#cardSituacaoVeiculo').innerText().catch(() => '') || '').trim(),
        motorista: String(await page.locator('#cardMotorista').innerText().catch(() => '') || '').trim(),
        viagem: String(await page.locator('#cardViagem').innerText().catch(() => '') || '').trim(),
        googleMapsUrl: String(mapHref || '').trim()
      };
    }
    await esperar(180);
  }
  throw new Error(`O card de localização de ${alvo} não ficou disponível no tempo limite.`);
}

async function buscarPosicaoTrackingSemLock_(page, placa, config, log) {
  const c = trackingConfig(config);
  const alvo = normalizarPlaca(placa);
  if (!alvo) throw new Error('Placa inválida para consulta no Losung Tracking.');
  verificarCooldownTracking_();

  let ultimoErro = null;
  for (let tentativa = 1; tentativa <= c.maxTentativas; tentativa++) {
    try {
      await aguardarAcessoTracking(page, config, log);

      // Primeiro usa os dados já carregados. Se não encontrar a placa, NÃO
      // podemos assumir que a frota segue ausente: o site pode ter voltado
      // do ar enquanto a aba do robô mantinha um snapshot antigo em memória.
      let busca = page.locator('#placaBusca');
      await busca.fill('');
      await busca.fill(alvo);
      await esperar(c.esperaFiltroMs);
      let row = await localizarLinhaPlaca(page, alvo, Math.min(c.lookupTimeoutMs, 2500));

      if (!row) {
        if (Date.now() - ultimaAtualizacaoForcadaMs_ >= 60000) {
          ultimaAtualizacaoForcadaMs_ = Date.now();
          log(`🔄 Tracking: ${alvo} não apareceu; recarregando o snapshot (refresh compartilhado por 60s).`);
          const resp = await page.reload({ waitUntil: 'domcontentloaded', timeout: c.navigationTimeoutMs });
          await verificarRateLimitTracking_(page, resp, config, log);
          await verificarIndisponibilidadeTracking_(page, resp);
          await aguardarAcessoTracking(page, config, log);
        } else {
          log(`ℹ️ Tracking: ${alvo} não apareceu; evitando novo refresh para não sobrecarregar o servidor.`);
        }
        busca = page.locator('#placaBusca');
        await busca.fill('');
        await busca.fill(alvo);
        await esperar(c.esperaFiltroMs);
        row = await localizarLinhaPlaca(page, alvo, c.lookupTimeoutMs);
      }
      if (!row) {
        // Diferencia veículo ausente de frota ainda não carregada após reload.
        await busca.fill('');
        await esperar(500);
        const quantidade = await page.locator('#veiculosBody tr .plate').count().catch(()=>0);
        const err = new Error(quantidade > 0
          ? `Placa ${alvo} não encontrada no monitoramento de frota, mesmo após atualização da página.`
          : `Lista da frota vazia ou ainda carregando após atualização do Tracking (${alvo}).`);
        err.code = quantidade > 0 ? 'TRACKING_NOT_FOUND' : 'TRACKING_TECHNICAL';
        throw err;
      }

      // Botões data-index não são estáveis durante atualização automática.
      // Refaz a seleção da placa a cada tentativa, sem aguardar 30s em um
      // locator que já foi removido do DOM.
      let result = null;
      for (let clickAttempt = 1; clickAttempt <= 4; clickAttempt++) {
        if (!await clicarPlacaSemCorridaDom_(page, alvo, 1000)) {
          await esperar(250);
          continue;
        }
        try {
          result = await lerCardVeiculo(page, alvo, Math.min(2500, c.lookupTimeoutMs));
          break;
        } catch(e) {
          if (clickAttempt === 4) throw e;
          await esperar(350);
        }
      }
      if (!result) {
        const err = new Error(`O Tracking apresentou a placa ${alvo}, mas o botão Localizar mudou enquanto a tabela era atualizada.`);
        err.code = 'TRACKING_TECHNICAL';
        throw err;
      }

      result = validarHorarioPosicao(result, c);
      if (!result.positionAt) log(`⚠️ Tracking ${alvo}: horário desconhecido aceito pela configuração explícita.`);

      // Limpa o filtro para deixar a página pronta para a próxima placa.
      await busca.fill('').catch(() => null);

      log(`📍 Tracking: ${alvo} localizado${result.horarioPosicao ? ` (${result.horarioPosicao})` : ''}.`);
      return result;
    } catch (e) {
      ultimoErro = e;
      if (e?.code === 'TRACKING_TIMESTAMP_UNKNOWN' || e?.code === 'TRACKING_TIMESTAMP_INVALID') {
        log(`⚠️ ${e.message}`);
        throw e;
      }
      if (e?.code === 'TRACKING_RATE_LIMIT' || e?.code === 'TRACKING_HTTP_ERROR') {
        log(`⚠️ Tracking: ${alvo} aguardará recuperação do servidor (${e.code === 'TRACKING_RATE_LIMIT' ? '429' : 'HTTP'}); sem nova tentativa imediata.`);
        throw e;
      }
      const msg = String(e?.message || e);
      // Se um clique/espera falhou mas a tabela segue aberta, não se trata
      // de veículo fora de rastreamento; devolva erro técnico para reconsulta.
      if (e.code !== 'TRACKING_NOT_FOUND' && !e.code && await estaLogado(page)) {
        e.code = 'TRACKING_TECHNICAL';
      }
      if (!e.code && /(?:timeout|tempo limite|Target closed|net::ERR_)/i.test(msg)) {
        e.code = 'TRACKING_TECHNICAL';
      }
      log(`⚠️ Consulta Tracking ${alvo} falhou (${tentativa}/${c.maxTentativas}): ${msg}`);

      if (tentativa < c.maxTentativas &&
          (/login|acesso|sessão|placaBusca/i.test(msg) || await paginaLogin(page).catch(() => false))) {
        await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: c.navigationTimeoutMs }).catch(() => null);
      }

      if (tentativa < c.maxTentativas) await esperar(c.intervaloRetryMs);
    }
  }

  throw ultimoErro || new Error(`Falha ao consultar ${alvo} no Losung Tracking.`);
}

async function buscarPosicaoTracking(page,placa,config,log) {
  return withTrackingPageLock_(page,()=>buscarPosicaoTrackingSemLock_(page,placa,config,log));
}

module.exports = {
  trackingConfig,
  parseCoords,
  coordsFromMapsUrl,
  validarHorarioPosicao,
  aguardarAcessoTracking,
  buscarPosicaoTracking
};
