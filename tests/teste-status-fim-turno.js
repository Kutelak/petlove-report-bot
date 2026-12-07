const assert = require('assert');
const config = require('../config');
const { StateStore } = require('../lib/state');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ehStatusOperacionalAtivo } = require('../services/sheets');
const { linhaOperacionalChecklist } = require('../services/checklist');
const { selecionarViagensAtivas } = require('../services/petlove');
const { precisaTracking } = require('../services/cycle');

const statusesVisiveis = [
  'Em andamento D1', 'Em andamento D2', 'Em andamento D3',
  'Na origem', 'No destino', 'No destino 2', 'No destino 3',
  'AG descarga', 'Pernoite', 'Permite', 'Parado', 'Posto Fiscal', 'Ag. apresentação'
];
for (const status of statusesVisiveis) {
  assert.strictEqual(ehStatusOperacionalAtivo(status), true, `deveria ser operacional: ${status}`);
}
for (const status of ['Finalizado', 'Cancelado', 'Ag. programação']) {
  assert.strictEqual(ehStatusOperacionalAtivo(status), false, `não deveria ser operacional ativo: ${status}`);
}

const rawPernoite = {
  travelId: 'PETLTEST', servico: 'PetLog/PE - PetLog10/PB', origem: 'PetLog/PE',
  destino: 'PetLog10/PB', enderecoDestino: 'Rua Teste, 1', motorista1: 'MOTORISTA TESTE',
  cavalo: 'ABC1D23', statusViagem: 'Pernoite'
};
const item = linhaOperacionalChecklist(rawPernoite, null);
assert(item && item.texto.includes('REINÍCIO PREVISTO NÃO INFORMADO'), 'Pernoite antigo deve alertar falta de previsão');
const withRestart = linhaOperacionalChecklist({...rawPernoite,reinicioPrevisto:'01/11/2026 07:00'},null);
assert.strictEqual(withRestart.texto,'PERNOITE - REINÍCIO PREVISTO: 01/11/2026 07:00');

const selecao = selecionarViagensAtivas([rawPernoite], { obterEtapaAnterior: () => 1 });
assert.strictEqual(selecao.viagens.length, 1, 'Pernoite agora precisa gerar report operacional');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petlove-state-status-'));
const state = new StateStore(path.join(dir, 'state.json'));
assert.strictEqual(precisaTracking(selecao.viagens[0], state), false, 'Pernoite não deve solicitar posição à Tracking');

const moving = selecionarViagensAtivas([{...rawPernoite,statusViagem:'Em andamento D1'}]).viagens[0];
assert.strictEqual(precisaTracking(moving, state), true, 'Em andamento deve solicitar Tracking');


const fiscalRaw = {
  ...rawPernoite,
  travelId: 'PETLFISCAL',
  statusViagem: 'Posto Fiscal D1',
  statusEventId: 'EV-FISCAL-1'
};
const fiscal = selecionarViagensAtivas([fiscalRaw]).viagens[0];
assert.strictEqual(precisaTracking(fiscal, state), true, 'Primeiro report do posto fiscal precisa de posição Tracking');
state.setVehiclePosition('ABC1D23', {
  coords: { lat: -7.1, lng: -34.9 },
  source: 'TRACKING',
  statusOrigem: 'Posto Fiscal D1',
  statusEventId: 'EV-FISCAL-1'
});
state.setTripState('PETLFISCAL', 'ABC1D23', {
  tipoEtapa: 'POSTO_FISCAL',
  etapaDestino: 1,
  statusOrigem: 'Posto Fiscal D1'
});
assert.strictEqual(precisaTracking(fiscal, state), false, 'Mesmo evento de posto fiscal deve reutilizar a posição já conhecida');
const fiscalNovo = selecionarViagensAtivas([{...fiscalRaw, statusEventId:'EV-FISCAL-2'}]).viagens[0];
assert.strictEqual(precisaTracking(fiscalNovo, state), true, 'Novo evento de posto fiscal precisa de nova posição');

assert.strictEqual(config.fimTurno.ciclo, '14:50');
assert.strictEqual(config.fimTurno.checklist, '15:00');
assert.strictEqual(config.fimTurno.encerrarAte, '15:35');

console.log('✅ Todos os status operacionais entram no report');
console.log('✅ Pernoite entra no checklist e no report, sem gerar solicitação Tracking');
console.log('✅ Em andamento continua exigindo Tracking');
console.log('✅ Posto fiscal reutiliza posição apenas enquanto o mesmo evento permanece ativo');
console.log('✅ Fim de turno mantém ciclo 14:50, checklist 15:00 e janela técnica até 15:35');
