'use strict';
const assert = require('assert');
const { monitorarFallback } = require('../services/brkFallback');

const config = {
  whatsapp: { grupoBrk: 'BRK TESTE', contatoBrkMencao: 'Base Losung Express' },
  brk: { modo: 'auto', intervaloLeituraMs: 1000, intervaloRevisaoTrackingMs: 1000 }
};

async function cenario(recupera) {
  let pedidos = 0;
  let consultas = 0;
  const recebidas = [];
  const inicio = Date.now();
  const resultado = await monitorarFallback({
    config, state: { addRequest() {} }, cycleId: 'TESTE_0750', log: () => {},
    pendentes: new Set(['ZXG9F70']), inicioCicloMs: inicio,
    deadline: new Date(inicio + 3300), revisarAntesDaBrk: { ZXG9F70: inicio + 1100 },
    onPosition: async (placa, pos) => recebidas.push([placa, pos.source]),
    onTracking: async () => {
      consultas++;
      if (recupera) return { coords: { lat: -21, lng: -45 }, source: 'TRACKING' };
      throw Object.assign(new Error('posição ainda indisponível'), { code: 'TRACKING_TECHNICAL' });
    },
    dependencias: {
      minIntervaloTrackingMs: 1000,
      baseline: async () => new Set(),
      solicitar: async () => { pedidos++; },
      abrir: async () => {}, ler: async () => [],
      pausa: ms => new Promise(resolve => setTimeout(resolve, ms))
    }
  });
  return { pedidos, consultas, recebidas, resultado };
}

(async () => {
  const recuperado = await cenario(true);
  assert.strictEqual(recuperado.consultas, 1);
  assert.strictEqual(recuperado.pedidos, 0, 'não pedir à BRK quando a reconsulta localizar a placa');
  assert.deepStrictEqual(recuperado.recebidas, [['ZXG9F70', 'TRACKING']]);

  const falhou = await cenario(false);
  assert(falhou.consultas >= 1);
  assert.strictEqual(falhou.pedidos, 1, 'pedir uma vez à BRK após a reconsulta falhar');
  console.log('✅ HTTP 429: reconsulta antes da BRK, com fallback se a posição continuar indisponível.');
})().catch(e => { console.error(e); process.exitCode = 1; });
