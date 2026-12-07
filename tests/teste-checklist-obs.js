'use strict';
const assert = require('assert');
const {
  montarChecklist, diagnosticarObservacoes, normalizarObservacoes
} = require('../services/checklist');
const viagens = [
  { travelId:'PETL136', motorista1:'Motorista Exemplo', cavalo:'ZXM2I82', statusViagem:'Em andamento D3', destino:'PetLog12/AL', destino2:'PetLog17/SE', destino3:'PetLog07/BA' },
  { travelId:'PETL138', motorista1:'Motorista 2', cavalo:'ZXC4F21', statusViagem:'No destino D1', destino:'PetLog12/AL' }
];
const raw = { ' petl136 ':'Observação de teste', GERAL:'Alerta geral', PETL999:'Viagem fora das ativas' };
const notas = normalizarObservacoes(raw);
assert.equal(notas.PETL136,'Observação de teste');
assert.equal(notas.GERAL,'Alerta geral');
const resumo=diagnosticarObservacoes(viagens, raw);
assert.equal(resumo.total,3);
assert.deepEqual(resumo.ativos,['PETL136']);
assert.deepEqual(resumo.naoAtivos,['PETL999']);
const texto=montarChecklist(viagens, null, raw);
assert(texto.includes('📝 OBS PETL136: Observação de teste'));
assert(texto.includes('📝 OBS GERAIS:\nAlerta geral'));
assert(!texto.includes('Viagem fora das ativas'));
const revisado = montarChecklist(viagens, null, raw, '⚠️ PONTOS DE ATENÇÃO CONFIRMADOS\n• PETL136: acompanhar liberação');
assert(revisado.includes('PONTOS DE ATENÇÃO CONFIRMADOS'));
console.log('✅ Checklist: observações gerais e por viagem preservadas; normalização e aviso de notas fora das ativas.');
