'use strict';

function numeroCoordenada(valor) {
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (typeof valor !== 'string') return null;
  const texto = String(valor).trim();
  if (!texto || !/^[+-]?\d+(?:[.,]\d+)?$/.test(texto)) return null;
  const numero = Number(texto.replace(',', '.'));
  return Number.isFinite(numero) ? numero : null;
}

function normalizarCoords(coords) {
  if (!coords || typeof coords !== 'object') return null;
  const lat = numeroCoordenada(coords.lat);
  const lng = numeroCoordenada(coords.lng === undefined ? coords.lon : coords.lng);
  if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

function extrairCoordenadas(texto, { somenteCoordenadas = false } = {}) {
  const numeroLat = '([+-]?\\d{1,2}(?:[.,]\\d+)?)';
  const numeroLng = '([+-]?\\d{1,3}(?:[.,]\\d+)?)';
  const corpo = `${numeroLat}\\s*[,;]\\s*${numeroLng}`;
  const regex = new RegExp(somenteCoordenadas ? `^\\s*${corpo}\\s*$` : `(?:^|[^\\d.,])${corpo}(?![\\d.,])`);
  const match = String(texto || '').replace(/−/g, '-').match(regex);
  return match ? normalizarCoords({ lat: match[1], lng: match[2] }) : null;
}

function coordsDaUrl(url) {
  let texto = String(url || '').trim();
  try { texto = decodeURIComponent(texto); } catch (_) { /* Ainda tenta formatos não codificados. */ }
  // O ponto selecionado tem prioridade sobre @lat,lng, que pode ser apenas
  // o centro deslocado da visualização do mapa.
  const pontos = [...texto.matchAll(/!3d([+-]?\d+(?:\.\d+)?)!4d([+-]?\d+(?:\.\d+)?)/g)];
  for (let i = pontos.length - 1; i >= 0; i--) {
    const coords = normalizarCoords({ lat: pontos[i][1], lng: pontos[i][2] });
    if (coords) return coords;
  }
  for (const parametro of ['query', 'q', 'destination', 'origin']) {
    const match = texto.match(new RegExp(`[?&]${parametro}=([^&#]+)`, 'i'));
    if (match) {
      const coords = extrairCoordenadas(match[1].replace(/\+/g, ' '), { somenteCoordenadas: true });
      if (coords) return coords;
    }
  }
  for (const regex of [
    /\/place\/([+-]?\d+(?:\.\d+)?),([+-]?\d+(?:\.\d+)?)/i,
    /@([+-]?\d+(?:\.\d+)?),([+-]?\d+(?:\.\d+)?)/i
  ]) {
    const match = texto.match(regex);
    const coords = match && normalizarCoords({ lat: match[1], lng: match[2] });
    if (coords) return coords;
  }
  return null;
}

function limparLinkMaps(texto) {
  const valor = String(texto || '').trim().replace(/[),.;]+$/, '');
  let url;
  try { url = new URL(valor); } catch (_) { throw new Error('Informe coordenadas ou um link do Google Maps válido.'); }
  const host = url.hostname.toLowerCase();
  // Domínios de países com sufixo de duas letras, sem aceitar google.com.exemplo.com.
  const google = /^(?:(?:www|maps)\.)?google\.(?:com|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})$/.test(host);
  const permitido = host === 'maps.app.goo.gl' ||
    (host === 'goo.gl' && /^\/maps(?:\/|$)/.test(url.pathname)) ||
    (google && (host.startsWith('maps.') || /^\/maps(?:\/|$)/.test(url.pathname)));
  if (url.protocol !== 'https:' || url.username || url.password || !permitido) {
    throw new Error('Por segurança, utilize apenas links HTTPS do Google Maps.');
  }
  return host === 'maps.app.goo.gl' ? valor.replace(/-+$/, '') : valor;
}

// Datas do card são horários brasileiros sem fuso. O UTC-03 é explícito,
// independente do fuso horário do Windows que estiver executando o robô.
function parseHorarioBrasil(valor) {
  const texto = String(valor || '').trim();
  const match = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (match) {
    const [, dia, mes, ano, hora, minuto, segundo = '0'] = match;
    const partes = [ano, mes, dia, hora, minuto, segundo].map(Number);
    const [y, m, d, h, min, sec] = partes;
    if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || min > 59 || sec > 59) return null;
    const ms = Date.UTC(y, m - 1, d, h + 3, min, sec);
    const local = new Date(ms - 3 * 60 * 60 * 1000);
    if (local.getUTCFullYear() !== y || local.getUTCMonth() !== m - 1 || local.getUTCDate() !== d) return null;
    return ms;
  }
  // ISO sem fuso também é local; formatos ambíguos não passam pelo Date.parse.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(texto)) {
    const ms = Date.parse(texto);
    return Number.isFinite(ms) ? ms : null;
  }
  const isoLocal = texto.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (isoLocal) return parseHorarioBrasil(`${isoLocal[3]}/${isoLocal[2]}/${isoLocal[1]} ${isoLocal[4]}:${isoLocal[5]}:${isoLocal[6] || '00'}`);
  return null;
}

module.exports = { normalizarCoords, extrairCoordenadas, coordsDaUrl, limparLinkMaps, parseHorarioBrasil };
