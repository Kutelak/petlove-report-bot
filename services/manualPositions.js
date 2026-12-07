'use strict';
const fs = require('fs');
const path = require('path');
const { normalizarPlaca } = require('../lib/utils');
const { extrairCoordenadas, coordsDaUrl, normalizarCoords, limparLinkMaps } = require('../lib/coordinates');

const PLACA_VALIDA = /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/;

function arquivoPosicoes(config) {
  // Ao lado de reports.json, mas em arquivo separado: nunca sobrescreve o histórico de reports.
  return path.join(path.dirname(config.arquivos.estado), 'localizacoes-manuais.json');
}

function lerArquivo(config) {
  const file = arquivoPosicoes(config);
  if (!fs.existsSync(file)) return {};
  const dados = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) throw new Error('Arquivo de localizações manuais inválido.');
  return dados;
}

function prepararEntrada(placa, informacao, agora = new Date()) {
  const chave = normalizarPlaca(placa);
  if (!PLACA_VALIDA.test(chave)) throw new Error('Informe uma placa brasileira de 7 caracteres (ex.: ABC1D23).');
  const texto = String(informacao || '').trim();
  // Evita aceitar números soltos dentro de textos arbitrários como coordenadas.
  const coords = extrairCoordenadas(texto, { somenteCoordenadas: true });
  let url = '';
  if (!coords) url = limparLinkMaps(texto);
  return { placa: chave, posicao: { coords: coords || (url ? coordsDaUrl(url) : null), url, informadaEm: agora.toISOString() } };
}

function gravarPosicaoManual(config, placa, informacao, agora = new Date()) {
  const { placa: chave, posicao } = prepararEntrada(placa, informacao, agora);
  const file = arquivoPosicoes(config);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const dados = lerArquivo(config);
  dados[chave] = posicao;
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(dados, null, 2) + '\n', 'utf8');
  fs.renameSync(temp, file);
  return { placa: chave, ...posicao, arquivo: file };
}

function obterPosicaoManual(config, placa, { agora = Date.now(), minimoMs = 0, maxIdadeMin = 60 } = {}) {
  const chave = normalizarPlaca(placa);
  if (!PLACA_VALIDA.test(chave)) return null;
  const entrada = lerArquivo(config)[chave];
  if (!entrada) return null;
  const at = new Date(entrada.informadaEm).getTime();
  if (!Number.isFinite(at) || at > agora + 60000 || at < minimoMs || agora - at > maxIdadeMin * 60000) return null;
  const coords = normalizarCoords(entrada.coords);
  if (coords) {
    return { placa: chave, coords, url: entrada.url || '', source: 'MANUAL', informadoEm: entrada.informadaEm };
  }
  if (entrada.url) {
    const url = limparLinkMaps(entrada.url);
    return { placa: chave, url, coords: null, source: 'MANUAL', informadoEm: entrada.informadaEm };
  }
  return null;
}

module.exports = { arquivoPosicoes, prepararEntrada, gravarPosicaoManual, obterPosicaoManual, limparLinkMaps };
