'use strict';

// Disparo avulso do checklist Petlove. Não altera os horários do robô.
// Uso: node tools/checklist-23h.js       (hoje às 23:00, horário do computador)
//      node tools/checklist-23h.js --now (envio imediato, somente se ainda não executado hoje)

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const config = require('../config');
const { criarLogger } = require('../lib/utils');
const { StateStore } = require('../lib/state');
const { esperarWhatsApp, withWhatsappLock } = require('../services/whatsapp');
const { executarChecklistFimTurno } = require('../services/checklist');

const root = path.resolve(__dirname, '..');
const now = new Date();
const day = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
const marker = path.join(root, 'state', `checklist-23h-${day}.json`);
const logFile = path.join(root, 'logs', `checklist-23h-${day}.log`);
const immediate = process.argv.includes('--now');
const target = new Date(now);
target.setHours(23, 0, 0, 0);

if (process.argv.some(x => x.startsWith('--') && x !== '--now')) {
  console.error('Opção desconhecida. Use sem argumentos ou --now.');
  process.exit(2);
}
if (!immediate && now >= target) {
  console.error('As 23h de hoje já passaram. Use --now se quiser enviar imediatamente.');
  process.exit(2);
}

fs.mkdirSync(path.dirname(marker), { recursive: true });
fs.mkdirSync(path.dirname(logFile), { recursive: true });
try {
  fs.writeFileSync(marker, JSON.stringify({ day, target: target.toISOString(), status: 'AGENDADO', createdAt: now.toISOString() }, null, 2), { flag: 'wx' });
} catch (error) {
  if (error.code === 'EEXIST') {
    console.error(`Disparo já registrado para ${day}: ${marker}. Confira o log antes de tentar novamente.`);
    process.exit(2);
  }
  throw error;
}

function mark(status, detail = '') {
  fs.writeFileSync(marker, JSON.stringify({ day, target: target.toISOString(), status, detail, updatedAt: new Date().toISOString(), logFile }, null, 2));
}

async function run() {
  mark('INICIADO');
  const out = fs.createWriteStream(logFile, { flags: 'a' });
  const normalLog = criarLogger(config.arquivos.logsDir);
  const log = message => {
    normalLog(message);
    out.write(`[${new Date().toISOString()}] ${message}\n`);
  };
  let context;
  try {
    log('📋 Iniciando checklist avulso, sem iniciar ciclos, MELI ou modo sombra.');
    const state = new StateStore(config.arquivos.estado, {
      reterCiclosDias: config.persistencia?.reterCiclosDias || 21
    });
    context = await chromium.launchPersistentContext(config.navegador.perfilDir, {
      headless: config.navegador.headless,
      viewport: null,
      args: ['--start-maximized']
    });
    const whatsappPage = context.pages()[0] || await context.newPage();
    await whatsappPage.goto(config.urls.whatsapp, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await esperarWhatsApp(whatsappPage, config, log);
    const result = await withWhatsappLock(whatsappPage, () => executarChecklistFimTurno({
      browserContext: context, whatsappPage, config, state, log
    }));
    if (!result?.ok) throw Error('O fluxo de checklist não confirmou a conclusão.');
    mark('CONFIRMADO', `Foto: ${result.comImagem ? 'sim' : 'não'}; texto confirmado no histórico: ${result.confirmacaoVisual ? 'sim' : 'não (composer confirmou)'}`);
    log('✅ Checklist avulso concluído; encerrando somente esta sessão.');
    console.log(`Checklist CONFIRMADO. Log: ${logFile}`);
  } catch (error) {
    mark('CONFERIR', String(error.message || error));
    log(`❌ Checklist avulso inconclusivo: ${error.message || error}. Não reenviar automaticamente.`);
    process.exitCode = 1;
  } finally {
    if (context) await context.close().catch(error => log(`⚠️ Falha ao fechar a sessão: ${error.message || error}`));
    await new Promise(resolve => out.end(resolve));
  }
}

const delay = immediate ? 0 : Math.max(0, target.getTime() - Date.now());
console.log(`Checklist avulso ${day}: ${immediate ? 'agora' : 'às 23:00'}; log em ${logFile}`);
setTimeout(() => { void run(); }, delay);
