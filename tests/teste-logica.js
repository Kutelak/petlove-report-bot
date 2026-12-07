const assert = require('assert');
const { parseCoords } = require('../services/tracking');
const { etapaAtual } = require('../services/petlove');

let e = etapaAtual('Em andamento D2');
assert.strictEqual(e.tipo, 'EM_ANDAMENTO');
assert.strictEqual(e.indiceDestino, 2);
assert.strictEqual(e.etapaAtual, 1);

 e = etapaAtual('No destino 2');
assert.strictEqual(e.tipo, 'NO_DESTINO');
assert.strictEqual(e.indiceDestino, 3);
assert.strictEqual(e.etapaAtual, 2);

 e = etapaAtual('Na origem');
assert.strictEqual(e.tipo, 'NA_ORIGEM');
assert.strictEqual(e.indiceDestino, 1);

assert.deepStrictEqual(parseCoords('-7.12, -34.88'), {lat:-7.12,lng:-34.88});

console.log('✅ Lógica básica de etapa e Tracking validada');
