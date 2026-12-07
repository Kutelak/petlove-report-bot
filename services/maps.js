const { esperar } = require('../lib/utils');
const { coordsDaUrl, normalizarCoords, limparLinkMaps } = require('../lib/coordinates');

function limparUrlPosicao(url) {
  let s = String(url || '').trim().replace(/[),.;]+$/, '');
  if (/^https?:\/\/maps\.app\.goo\.gl\//i.test(s)) s = s.replace(/-+$/, '');
  return s;
}

async function aceitarCookiesSeAparecer(page) {
  for (const nome of ['Aceitar tudo', 'Accept all', 'Concordo', 'I agree']) {
    const b = page.getByRole('button', { name: nome, exact: false });
    if (await b.count() && await b.first().isVisible().catch(() => false)) {
      await b.first().click().catch(() => null);
      await esperar(400);
      return;
    }
  }
}

async function resolverCoordenadas(page, posicao, log) {
  const coordenadas = normalizarCoords(posicao.coords);
  if (coordenadas) return coordenadas;
  if (!posicao.url) throw new Error('Posição BRK sem link e sem coordenadas.');

  const urlPosicao = limparLinkMaps(posicao.url);
  const diretas = coordsDaUrl(urlPosicao);
  if (diretas) return diretas;
  log(`Abrindo link de posição da BRK para resolver coordenadas (${posicao.placa}).`);
  await page.goto(urlPosicao, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await aceitarCookiesSeAparecer(page);
  await esperar(1500);

  let c = coordsDaUrl(page.url());
  if (c) return c;

  const href = await page.evaluate(() => location.href).catch(() => '');
  c = coordsDaUrl(href);
  if (c) return c;

  // Alguns links só materializam as coordenadas após a UI terminar de navegar.
  for (let i = 0; i < 10; i++) {
    await esperar(700);
    c = coordsDaUrl(page.url());
    if (c) return c;
  }

  throw new Error(`Não consegui extrair latitude/longitude do link da BRK. URL final: ${page.url()}`);
}

function ehDuracao(linha) {
  return /\b\d+\s*(?:h|hora|horas)\b/i.test(linha) || /\b\d+\s*min\b/i.test(linha);
}

function ehDistancia(linha) {
  return /\b\d+(?:[.,]\d+)?\s*(?:km|m)\b/i.test(linha);
}

function extrairParDistanciaTempo(texto) {
  const linhas = String(texto || '')
    .split(/\r?\n/)
    .map(x => x.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  // Procura primeiro pares próximos, que correspondem aos cards de rota.
  for (let i = 0; i < linhas.length; i++) {
    const a = linhas[i];
    const b = linhas[i + 1] || '';
    const c = linhas[i + 2] || '';

    if (ehDuracao(a) && ehDistancia(b)) return { duration: a, distance: b };
    if (ehDistancia(a) && ehDuracao(b)) return { duration: b, distance: a };
    if (ehDuracao(a) && ehDistancia(c)) return { duration: a, distance: c };
    if (ehDistancia(a) && ehDuracao(c)) return { duration: c, distance: a };
  }

  return null;
}

function formatarDistancia(v) {
  return String(v || '').replace(/\bkm\b/i, 'Km').trim();
}

function formatarDuracao(v) {
  return String(v || '')
    .replace(/\s+horas?\b/gi, 'h')
    .replace(/\s+h\b/gi, 'h')
    .replace(/\s+min\b/gi, 'min')
    .trim();
}


function distanciaEmMetros(v) {
  const s = String(v || '').trim().toLowerCase().replace(',', '.');
  const m = s.match(/(\d+(?:\.\d+)?)\s*(km|m)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return m[2].toLowerCase() === 'km' ? n * 1000 : n;
}

function validarRotaCalculada(par, routeUrl, origem, destino) {
  if (!par || !par.distance || !par.duration) {
    throw new Error('Rota sem distância/duração válidas.');
  }

  const metros = distanciaEmMetros(par.distance);
  if (!Number.isFinite(metros) || metros <= 0) {
    throw new Error(`Distância inválida retornada pelo Google Maps: ${par.distance || 'vazio'}.`);
  }

  // Barreira defensiva contra cards estranhos do Maps. As rotas PetLove atuais
  // são rodoviárias dentro do Brasil; 5.000 km é um teto conservador.
  if (metros > 5000000) {
    throw new Error(`Distância improvável retornada pelo Google Maps: ${par.distance}.`);
  }

  const u = String(routeUrl || '');
  if (!/google\.[^/]+\/maps|google\.com\/maps/i.test(u)) {
    throw new Error('O Google Maps não permaneceu em uma página de rota válida.');
  }

  if (!String(origem || '').trim() || !String(destino || '').trim()) {
    throw new Error('Origem/destino vazios na validação da rota.');
  }

  return metros;
}

async function calcularRotaOrigem(page, origem, enderecoDestino, config, log) {
  if (typeof origem !== 'string' && !normalizarCoords(origem)) throw new Error('Coordenadas da origem inválidas.');
  const origin = typeof origem === 'string'
    ? origem
    : `${origem.lat},${origem.lng}`;
  const url = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(enderecoDestino)}&travelmode=driving`;

  log(`Calculando rota Google Maps: ${origin} -> ${enderecoDestino}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await aceitarCookiesSeAparecer(page);

  const limite = Date.now() + config.mapas.timeoutRotaMs;
  let par = null;

  while (Date.now() < limite) {
    const pane = page.locator('#pane');
    const texto = await pane.innerText().catch(async () => {
      return await page.locator('body').innerText().catch(() => '');
    });

    par = extrairParDistanciaTempo(texto);
    if (par) break;
    await esperar(1000);
  }

  if (!par) {
    throw new Error('Google Maps abriu, mas não consegui identificar distância e duração da rota recomendada.');
  }

  const routeUrl = page.url();
  validarRotaCalculada(par, routeUrl, origin, enderecoDestino);

  return {
    distanceRaw: par.distance,
    durationRaw: par.duration,
    distanceReport: formatarDistancia(par.distance),
    durationReport: formatarDuracao(par.duration),
    routeUrl
  };
}


async function calcularRota(page, coords, enderecoDestino, config, log) {
  return calcularRotaOrigem(page, coords, enderecoDestino, config, log);
}

module.exports = {
  coordsDaUrl,
  extrairParDistanciaTempo,
  resolverCoordenadas,
  calcularRota,
  calcularRotaOrigem,
  formatarDistancia,
  formatarDuracao,
  distanciaEmMetros,
  validarRotaCalculada,
  limparUrlPosicao
};
