// Apenas leitura da API. Não utiliza o WhatsApp e não altera planilhas.
'use strict';
const config = require('../config');
const { buscarObsChecklist, buscarViagensApi } = require('../services/sheets');
const { diagnosticarObservacoes } = require('../services/checklist');

async function main() {
  const registro = await buscarObsChecklist(config, msg => console.log(msg));
  const viagens = await buscarViagensApi(null, config, () => {}, { silent: true });
  const result = diagnosticarObservacoes(viagens, registro.notas);
  console.log('=== DIAGNÓSTICO SOMENTE LEITURA: OBS DO CHECKLIST ===');
  console.log('Dia informado pelo Apps Script:', registro.day || '(não informado)');
  console.log('Total de observações não vazias:', result.total);
  console.log('Observações gerais:', result.geral ? 'SIM' : 'NÃO');
  console.log('Protocolos ativos com observação:', result.ativos.join(', ') || '(nenhum)');
  console.log('Protocolos com observação fora das viagens ativas:', result.naoAtivos.join(', ') || '(nenhum)');
  console.log('OBS: este teste não imprime o conteúdo das observações, não envia WhatsApp e não modifica planilhas.');
  if (result.total === 0) console.log('ATENÇÃO: a API não devolveu nenhuma observação para o dia informado.');
}
main().catch(e => { console.error('Falha no diagnóstico:', e.message || e); process.exitCode = 1; });
