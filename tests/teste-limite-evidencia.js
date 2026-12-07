'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { StateStore } = require('../lib/state');

let requests = 0;
const originalLoad = Module._load;
Module._load = function(request, parent, isMain) {
  if (request === './sheets' && /[\\/]services[\\/]evidence\.js$/.test(parent?.filename || '')) {
    return {
      async buscarEvidenciaApi(config, params) {
        requests++;
        // Simula API contendo seis fotos por ocorrência.
        const id = params.statusEventId;
        return {
          found: true, eventId: id, evidenceId: `${id}_FOTO1`,
          eventType: 'CHEGADA_DESTINO', stage: 2, evidenceCount: 6,
          mime: 'image/jpeg', name: 'foto.jpg', dataBase64: Buffer.from('imagem de teste').toString('base64')
        };
      }
    };
  }
  return originalLoad.apply(this, arguments);
};
let evidence;
try { evidence = require('../services/evidence'); }
finally { Module._load = originalLoad; }

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'petlove-uma-foto-'));
  const stateFile = path.join(dir, 'reports.json');
  const state = new StateStore(stateFile);
  const config = { evidencias: { maxPorReport: 6 } };
  const log = () => {};
  const make = event => ({ viagem: { protocolo: 'PETL999', cavalo: 'ABC1D23', statusOrigem: 'No destino 2', statusEventId: event }, config, state, log });
  const lista = await evidence.buscarEvidenciasParaViagem(make('EV1'));
  assert.equal(lista.length, 1, 'Deve escolher apenas uma das seis fotos');
  assert.equal(requests, 1, 'Deve consultar a API somente uma vez');
  const first = lista[0];
  assert(fs.existsSync(first.filePath));
  assert.equal(first.legenda.includes('(1/6)'), false, 'Legenda não deve sugerir que as outras cinco serão enviadas');
  state.markEvidenceSent(first.evidenceId, { eventId: first.eventId, protocolo: 'PETL999', deliveryStatus:'attempted' });
  evidence.limparArquivoEvidencia(first);

  // Reinício do robô: o mesmo estado persistente continua bloqueando o evento.
  const restarted = new StateStore(stateFile);
  const next = await evidence.buscarEvidenciasParaViagem({...make('EV1'), state:restarted});
  assert.equal(next.length, 0, 'Segunda foto da mesma ocorrência não pode ser enviada após reiniciar');
  assert.equal(requests, 1, 'Nem é preciso consultar novamente o backend da mesma ocorrência');

  // Uma ocorrência nova volta a permitir uma única foto.
  const outro = await evidence.buscarEvidenciasParaViagem({...make('EV2'), state:restarted});
  assert.equal(outro.length, 1);
  assert.equal(requests, 2);
  evidence.limparArquivoEvidencia(outro[0]);
  fs.rmSync(dir, {recursive:true, force:true});
  console.log('✅ 6 anexos no dashboard → 1 foto no WhatsApp');
  console.log('✅ Mesma ocorrência não envia as outras 5 em ciclos posteriores ou após reinício');
  console.log('✅ Nova ocorrência permite uma nova foto');
})().catch(err => { console.error(err); process.exitCode=1; });
