const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const { StateStore } = require('../lib/state');
const { parseCoords, coordsFromMapsUrl } = require('../services/tracking');
const { validarRotaCalculada, distanciaEmMetros } = require('../services/maps');
const { montarViagemMonitoravel } = require('../services/petlove');
const { extensaoPorMime } = require('../services/evidence');

function ok(nome) { console.log(`✅ ${nome}`); }

(function testeStateBackupEPosicao() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petlove-state-'));
  const file = path.join(dir, 'reports.json');
  const st = new StateStore(file, { reterCiclosDias: 21 });
  st.markReportSent('2026-10-06_1350', 'PETL1', { placa:'ABC1D23', statusReport:'Em andamento D2' });
  st.setRouteStage('PETL1', 'ABC1D23', 2);
  st.setVehiclePosition('ABC1D23', { coords:{lat:-7,lng:-34}, source:'TRACKING', statusEventId:'EV1' });
  st.addError('2026-10-06_1350', 'teste');
  assert(fs.existsSync(`${file}.bak`));
  fs.writeFileSync(file, '{corrompido', 'utf8');
  const recovered = new StateStore(file, { reterCiclosDias: 21 });
  assert(recovered.getLoadWarning());
  assert.strictEqual(recovered.getRouteStage('PETL1','ABC1D23'), 2);
  assert.strictEqual(recovered.getVehiclePosition('ABC1D23').statusEventId, 'EV1');
  ok('StateStore recupera backup e posição persistente');
})();

(function testeTrackingCoords() {
  assert.deepStrictEqual(parseCoords('-7.12345, -34.98765'), { lat:-7.12345, lng:-34.98765 });
  assert.deepStrictEqual(coordsFromMapsUrl('https://www.google.com/maps?q=-7.12345,-34.98765'), { lat:-7.12345, lng:-34.98765 });
  ok('Parser de coordenadas do Losung Tracking');
})();

(function testeMaps() {
  assert.strictEqual(distanciaEmMetros('134 Km'), 134000);
  assert.strictEqual(distanciaEmMetros('46,3 km'), 46300);
  assert.doesNotThrow(() => validarRotaCalculada(
    { distance:'134 Km', duration:'1h 47 min' },
    'https://www.google.com/maps/dir/abc',
    '-7,-34',
    'Rua X'
  ));
  assert.throws(() => validarRotaCalculada(
    { distance:'0 km', duration:'1 min' },
    'https://www.google.com/maps/dir/abc',
    '-7,-34',
    'Rua X'
  ));
  ok('Validação defensiva das rotas do Google Maps');
})();

(function testeDestinoEBaseConhecida() {
  const base = {
    travelId:'PETL112', cavalo:'ZXD5J04', motorista1:'MOTORISTA EXEMPLO D',
    servico:'PE - PB - CE', origem:'PetLog/PE', enderecoOrigem:'Rua PE',
    origemMeta:{lat:'-8.0',lon:'-34.0'},
    destino:'PetLog10/PB', destino2:'PetLog14/CE',
    enderecoDestino:'Rua PB', enderecoDestino2:'Rua CE',
    destinoMeta:[{lat:'-7',lon:'-35'},{lat:'-3',lon:'-38'}]
  };
  let r = montarViagemMonitoravel({ ...base, statusViagem:'Em andamento D1' });
  assert.strictEqual(r.viagem.baseDestino, 'PetLog10/PB');
  assert.strictEqual(r.viagem.fontePosicao, 'TRACKING');
  r = montarViagemMonitoravel({ ...base, statusViagem:'Na origem' });
  assert.strictEqual(r.viagem.baseAtual, 'PetLog/PE');
  assert.strictEqual(r.viagem.baseDestino, 'PetLog10/PB');
  assert.strictEqual(r.viagem.fontePosicao, 'BASE');
  r = montarViagemMonitoravel({ ...base, statusViagem:'No destino 1' });
  assert.strictEqual(r.viagem.baseAtual, 'PetLog10/PB');
  assert.strictEqual(r.viagem.baseDestino, 'PetLog14/CE');
  assert.strictEqual(r.viagem.fontePosicao, 'BASE');
  r = montarViagemMonitoravel({ ...base, statusViagem:'No destino 2' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.viagem.baseAtual, 'PetLog14/CE');
  assert.strictEqual(r.viagem.destinoFinal, true);
  assert.strictEqual(r.viagem.baseDestino, '');
  ok('Origem, destino parado e destino final são reportáveis sem consulta externa');
})();


(function testeEvidenciaNaoRepete() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petlove-evidence-state-'));
  const file = path.join(dir, 'reports.json');
  const st = new StateStore(file);
  st.markEvidenceSent('EVID-1', { eventId:'EV1', protocolo:'PETL1', placa:'ABC1D23' });
  assert.strictEqual(st.evidenceWasSent('EVID-1'), true);
  assert.deepStrictEqual(st.getSentEvidenceIdsForEvent('EV1'), ['EVID-1']);
  ok('Evidência enviada fica persistida e não será repetida');
})();

(function testeEvidenciaArquivo() {
  assert.strictEqual(extensaoPorMime('image/jpeg'), '.jpg');
  assert.strictEqual(extensaoPorMime('image/png'), '.png');
  ok('Evidência do dashboard prepara extensão segura');
})();

console.log('\nTodos os testes de estabilização passaram.');
