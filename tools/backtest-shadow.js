'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { avaliarComModelo } = require('../services/shadowMonitor');

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

async function main() {
  if (!config.shadow?.apiKey) throw new Error('Chave da API ausente na configuração local.');
  const day = process.argv[2] || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Use uma data AAAA-MM-DD.');
  const dir = path.join(path.dirname(config.arquivos.estado), 'shadow');
  const rows = readLines(path.join(dir, `${day}.ndjson`));
  const votes = new Map(readLines(path.join(dir, `${day}.feedback.ndjson`)).map(x => [x.id, x]));
  const labeled = rows.filter(x => x.evento !== 'OUTRO' && ['CONFIRMADO', 'REJEITADO'].includes(votes.get(x.mensagemIdHash)?.decision));
  const results = [];
  for (const item of labeled) {
    const viagem = item.protocolo && item.placa ? {
      protocolo: item.protocolo, cavalo: item.placa,
      statusOrigem: item.statusAtual, baseDestino: item.etapaDestino?.base || ''
    } : null;
    const ai = await avaliarComModelo({
      texto: item.trecho, grupo: item.grupo, viagem,
      regra: { evento: item.evento }, modelo: config.shadow.modelo,
      chave: config.shadow.apiKey, log: () => {}
    });
    results.push({
      id: item.mensagemIdHash, horarioMensagem: item.horarioMensagem,
      eventoRegra: item.evento, decisaoHumana: votes.get(item.mensagemIdHash).decision,
      eventoIA: ai?.evento || 'ERRO_API', certezaIA: ai?.certeza || '',
      resumoIA: ai?.resumo || '', evidenciasFaltantesIA: ai?.evidencias_faltantes || ''
    });
  }
  const out = path.join(dir, `${day}.backtest.json`);
  fs.writeFileSync(out, JSON.stringify({ day, model: config.shadow.modelo, createdAt: new Date().toISOString(), results }, null, 2), 'utf8');
  const confirmed = results.filter(x => x.decisaoHumana === 'CONFIRMADO');
  const rejected = results.filter(x => x.decisaoHumana === 'REJEITADO');
  const preserved = confirmed.filter(x => x.eventoIA === x.eventoRegra).length;
  const dismissed = rejected.filter(x => ['OUTRO', 'NENHUM'].includes(x.eventoIA)).length;
  console.log(`Backtest ${day}: ${results.length} avaliações; ${preserved}/${confirmed.length} confirmações mantidas; ${dismissed}/${rejected.length} falsos alertas descartados pela IA.`);
  console.log(`Resultado local: ${out}`);
}

main().catch(e => { console.error(`Backtest falhou: ${e.message}`); process.exitCode = 1; });
