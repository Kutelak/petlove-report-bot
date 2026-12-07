'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { collectHandoffCases, generateHandoffDraft, confirmedHandoffSection } = require('../services/handoffDraft');

(async () => {
  const now = new Date('2026-10-24T14:35:00-03:00');
  const trips = [
    { travelId: 'PETL161', cavalo: 'ZXF9D79', motorista1: 'Motorista Exemplo F', statusViagem: 'Na origem' },
    { travelId: 'PETL146', cavalo: 'ZXJ2E14', motorista1: 'Motorista Exemplo E', statusViagem: 'Em andamento D2' },
    { travelId: 'PETL148', cavalo: 'ZXE4C46', motorista1: 'Motorista Exemplo C', statusViagem: 'Posto fiscal D1' }
  ];
  const suggestion = { mensagemIdHash: 'a'.repeat(64), protocolo: 'PETL146', evento: 'PEDIDO_ATUALIZACAO',
    estado: 'REVISAR', horarioMensagem: '2026-10-24T16:45:00.000Z', trecho: 'Poderiam atualizar esse veículo?' };
  const cases = collectHandoffCases({ trips, observations: { PETL146: 'Acompanhar posição com o cliente' },
    suggestions: [suggestion, { ...suggestion, mensagemIdHash: 'b'.repeat(64), protocolo: 'PETL999' }],
    feedback: [{ id: 'a'.repeat(64), decision: 'CONFIRMADO' }],
    loading: { PETL161: { notified: true, startAt: '2026-10-24T15:08:00.000Z' } }, now });
  assert.deepEqual(cases.map(x => x.protocol), ['PETL161', 'PETL146', 'PETL148']);
  assert.equal(cases[0].priority, 'ALTA');
  assert(cases[0].sources.some(x => x.source === 'prazo_sem_resposta'));
  assert(cases[1].sources.some(x => x.certainty === 'CONFIRMADO_PELO_OPERADOR'));
  assert(!cases.some(x => x.protocol === 'PETL999'));
  const rejected = collectHandoffCases({ trips, suggestions: [suggestion],
    feedback: [{ id: 'a'.repeat(64), decision: 'REJEITADO' }], now });
  assert(!rejected.some(x => x.protocol === 'PETL146'), 'Sinal rejeitado não deve virar prioridade no rascunho');
  const falseRequest = collectHandoffCases({ trips, suggestions: [{ ...suggestion,
    trecho: 'Favor enviar todas as evidências solicitadas pela equipe' }], now });
  assert(!falseRequest.some(x => x.protocol === 'PETL146'),
    'Pedido genérico classificado equivocadamente como atualização não deve ir ao rascunho');
  const withCycle = collectHandoffCases({ trips, now, cycle: {
    brkDeliveries: { ZXJ2E14: { status: 'confirmed' } }, reportsSent: {} } });
  assert(withCycle.find(x => x.protocol === 'PETL146').sources.some(x => x.source === 'ciclo_final'));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'petlove-handoff-'));
  try {
    const shadow = path.join(tmp, 'shadow');
    fs.mkdirSync(shadow);
    fs.writeFileSync(path.join(shadow, '2026-10-24.ndjson'), JSON.stringify(suggestion) + '\n');
    fs.writeFileSync(path.join(shadow, '2026-10-24.feedback.ndjson'),
      JSON.stringify({ id: suggestion.mensagemIdHash, decision: 'CONFIRMADO' }) + '\n');
    const config = { arquivos: { estado: path.join(tmp, 'reports.json') }, shadow: { apiKey: '' } };
    const draft = await generateHandoffDraft({ config, now: () => now,
      deps: { trips: async () => trips, observations: async () => ({ notas: { PETL146: 'Acompanhar posição' } }),
        summarize: async () => new Map([['PETL146', { summary: 'Pedido do cliente confirmado para acompanhamento.', priority: 'ALTA' }]]) } });
    assert.equal(draft.status, 'RASCUNHO_PARA_CONFERENCIA');
    assert.equal(draft.cases.find(x => x.protocol === 'PETL146').aiSummary,
      'Pedido do cliente confirmado para acompanhamento.');
    assert(fs.existsSync(path.join(tmp, 'handoff', '2026-10-24.json')));
    const feedbackFile = path.join(tmp, 'handoff', '2026-10-24.feedback.ndjson');
    const caseId = draft.cases.find(x => x.protocol === 'PETL146').caseId;
    fs.writeFileSync(feedbackFile, JSON.stringify({ protocol: 'PETL146', caseId, decision: 'CONFIRMADO' }) + '\n');
    const section = confirmedHandoffSection({ stateFile: config.arquivos.estado, trips, now });
    assert.equal(section.count, 1);
    assert(section.text.includes('PETL146'));
    assert(!section.text.includes('PETL161'), 'Caso sem revisão não vai para o grupo');
    const changedStatus = trips.map(x => x.travelId === 'PETL146' ? { ...x, statusViagem: 'No destino D2' } : x);
    assert.equal(confirmedHandoffSection({ stateFile: config.arquivos.estado, trips: changedStatus, now }).count, 0,
      'Mudança de status invalida confirmação antiga');
    fs.writeFileSync(feedbackFile, JSON.stringify({ protocol: 'PETL146', caseId: 'f'.repeat(64), decision: 'CONFIRMADO' }) + '\n');
    assert.equal(confirmedHandoffSection({ stateFile: config.arquivos.estado, trips, now }).count, 0,
      'Confirmação de versão anterior do rascunho não autoriza o texto atual');
    const state = { cycles: { '2026-10-24_1450': {
      brkDeliveries: { ZXF9D79: { status: 'confirmed' } }, reportsSent: {} } } };
    fs.writeFileSync(config.arquivos.estado, JSON.stringify(state));
    const refreshed = await generateHandoffDraft({ config, now: () => now,
      deps: { trips: async () => trips, observations: async () => ({ notas: {} }),
        summarize: async () => new Map() } });
    const pendingCase = refreshed.cases.find(x => x.protocol === 'PETL161');
    assert(pendingCase.sources.some(x => x.source === 'ciclo_final'));
    fs.writeFileSync(feedbackFile, JSON.stringify({ protocol: 'PETL161', caseId: pendingCase.caseId, decision: 'CONFIRMADO' }) + '\n');
    assert.equal(confirmedHandoffSection({ stateFile: config.arquivos.estado, trips, now }).count, 1);
    state.cycles['2026-10-24_1450'].reportsSent.PETL161 = { at: now.toISOString() };
    fs.writeFileSync(config.arquivos.estado, JSON.stringify(state));
    assert.equal(confirmedHandoffSection({ stateFile: config.arquivos.estado, trips, now }).count, 0,
      'Report enviado após a confirmação remove a pendência do checklist');
    console.log('Rascunho de turno: fontes, rejeições, prioridades e gravação local OK.');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch(e => { console.error(e); process.exitCode = 1; });
