const fs = require('fs');
const path = require('path');

function pad(n) {
  return String(n).padStart(2, '0');
}

function esperar(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function dataISO(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dataHoraLocal(d = new Date()) {
  return `${dataISO(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function horaCurta(d = new Date()) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function normalizarTexto(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t ]+/g, ' ')
    .trim();
}

function normalizarChave(v) {
  return normalizarTexto(v).toUpperCase();
}

function normalizarPlaca(v) {
  return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function isValorReal(v) {
  const s = String(v || '').trim();
  return !!s && s !== '-';
}

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function criarLogger(logsDir) {
  ensureDir(logsDir);
  return function log(msg = '') {
    const agora = new Date();
    const linha = `[${dataHoraLocal(agora)}] ${msg}`;
    console.log(linha);
    fs.appendFileSync(path.join(logsDir, `${dataISO(agora)}.log`), linha + '\n', 'utf8');
  };
}

function parseHHMM(hhmm, base = new Date()) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m, 0, 0);
}

function cicloId(data, hhmm) {
  return `${dataISO(data)}_${String(hhmm).replace(':', '')}`;
}

function proximoHorarioDoDia(horarios, agora = new Date()) {
  for (const h of horarios) {
    const d = parseHHMM(h, agora);
    if (d.getTime() >= agora.getTime()) return { label: h, date: d };
  }
  return null;
}

function diaPermitido(config, d = new Date()) {
  if (require('./operation').isContinuous(config)) return true;
  if (!Array.isArray(config.diasSemanaAtivos)) return true;
  return config.diasSemanaAtivos.includes(d.getDay());
}

module.exports = {
  pad,
  esperar,
  dataISO,
  dataHoraLocal,
  horaCurta,
  normalizarTexto,
  normalizarChave,
  normalizarPlaca,
  isValorReal,
  ensureDir,
  criarLogger,
  parseHHMM,
  cicloId,
  proximoHorarioDoDia,
  diaPermitido
};
