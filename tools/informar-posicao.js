'use strict';
const config = require('../config');
const { gravarPosicaoManual } = require('../services/manualPositions');

const [placa, ...partes] = process.argv.slice(2);
const valor = partes.join(' ').trim();
if (!placa || !valor) {
  console.error('Uso: npm run posicao -- ABC1D23 "https://maps.app.goo.gl/EXEMPLO"');
  console.error('Ou:  npm run posicao -- ABC1D23 "-7.12345,-34.98765"');
  process.exitCode = 1;
} else {
  try {
    const item = gravarPosicaoManual(config, placa, valor);
    console.log(`✅ Posição MANUAL registrada para ${item.placa} às ${new Date(item.informadaEm).toLocaleString('pt-BR')}.`);
    console.log('O robô irá lê-la automaticamente caso o Tracking falhe e o ciclo esteja aguardando localização.');
    console.log('Não é necessário reiniciar o robô. Posições antigas não serão reutilizadas em novos ciclos.');
  } catch (e) {
    console.error(`❌ ${e.message || e}`);
    process.exitCode = 1;
  }
}
