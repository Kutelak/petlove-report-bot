'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepararEntrada, gravarPosicaoManual, obterPosicaoManual } = require('../services/manualPositions');
const { modoLocalizacao, formatarPedido, horarioMensagemMs, monitorarFallback } = require('../services/brkFallback');

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'petlove-fallback-'));
  const config = {
    arquivos:{estado:path.join(dir,'reports.json')},
    whatsapp:{grupoBrk:'GRUPO BRK TESTE', contatoBrkMencao:'Base Losung Express'},
    brk:{maxTentativas:2, intervaloLeituraMs:1000, timeoutPrimeiraRespostaMs:1200000}
  };
  const good = prepararEntrada('zxj9b29','-8.12234,-34.99012');
  assert.deepStrictEqual(good.posicao.coords,{lat:-8.12234,lng:-34.99012});
  assert.throws(()=>prepararEntrada('INCORRETA','-8,-34'),/placa/i);
  assert.throws(()=>prepararEntrada('ZXJ9B29','https://example.com/location'),/Google Maps/);
  assert.throws(()=>prepararEntrada('ZXJ9B29','-100,-34'),/Google Maps/);
  const link = prepararEntrada('zxj9b29','https://maps.app.goo.gl/AABBcc-');
  assert.strictEqual(link.posicao.url,'https://maps.app.goo.gl/AABBcc');
  const gravada = gravarPosicaoManual(config,'ZXJ9B29','-8.12234,-34.99012');
  assert(fs.existsSync(gravada.arquivo));
  assert.strictEqual(obterPosicaoManual(config,'ZXJ9B29')?.placa,'ZXJ9B29');
  assert.strictEqual(obterPosicaoManual(config,'ZXJ9B29',{ minimoMs: Date.now()+1e6 }),null);
  assert.strictEqual(modoLocalizacao(config),'auto');
  assert.strictEqual(modoLocalizacao({...config,brk:{modo:'brk'}}),'brk');
  assert(formatarPedido(['ZXJ9B29']).includes('ZXJ9B29'));
  assert(Number.isFinite(horarioMensagemMs('[07:21, 14/10/2026] BRK:')));
  console.log('✅ Entrada manual: validação, persistência e barreira contra posição antiga');

  // A posição manual deve ser usada ANTES de chamar a BRK.
  let pedidos = 0;
  const manual = await monitorarFallback({
    config, state:{addRequest(){}},cycleId:'TESTE',log:()=>{},pendentes:new Set(['ZXJ9B29']),
    deadline:new Date(Date.now()+30000),inicioCicloMs:Date.now(),
    onPosition:async (p,pos)=>assert.strictEqual(pos.source,'MANUAL'),
    dependencias:{solicitar:async()=>{pedidos++}, resolver:async(_page,raw,source)=>({coords:raw.coords,origem:raw.coords,source,raw})}
  });
  assert.strictEqual(pedidos,0);
  assert.deepStrictEqual(manual.pendentes,[]);
  console.log('✅ Manual válida: nenhum pedido duplicado à BRK');

  const replyMsgs = [
    {dataId:'old',autor:'Base',direcao:'in',texto:'ZXJ9B29 https://maps.app.goo.gl/ANTIGO',pre:''},
    {dataId:'out',autor:'Eu',direcao:'out',texto:'ABC1D23 https://maps.app.goo.gl/MEU',pre:''},
    {dataId:'1',autor:'Base',direcao:'in',texto:'ABC1D23',pre:''},
    {dataId:'2',autor:'Base',direcao:'in',texto:'-7.2, -35.8',pre:''},
    {dataId:'3',autor:'Base',direcao:'in',texto:'XYZ9A87 -6.9, -36.2',pre:''}
  ];
  let solicitacoes = [];
  let processadas = [];
  const semManualConfig = {...config,arquivos:{estado:path.join(dir,'outro','reports.json')}};
  const brk = await monitorarFallback({
    config:semManualConfig, state:{addRequest(_c, placas){solicitacoes.push(placas)}},
    cycleId:'TESTE', log:()=>{}, pendentes:new Set(['ABC1D23','XYZ9A87']),
    deadline:new Date(Date.now()+30000),inicioCicloMs:Date.now(),
    onPosition:async(p,pos)=>processadas.push([p,pos.source]),
    dependencias:{
      baseline:async()=>new Set(['old']),
      solicitar:async(_page,_grupo,partes)=>{assert.strictEqual(partes.nome,'Base Losung Express');},
      abrir:async()=>{},ler:async()=>replyMsgs,
      resolver:async(_page,raw,source)=>({coords:raw.coords,origem:raw.coords,source,raw})
    }
  });
  assert.deepStrictEqual(brk.pendentes,[]);
  assert.strictEqual(solicitacoes.length,1);
  assert.deepStrictEqual(new Set(processadas.map(x=>x[0])),new Set(['ABC1D23','XYZ9A87']));
  assert(processadas.every(x=>x[1]==='BRK'));
  console.log('✅ BRK: placa + coordenada em mensagens separadas, baseline e menção real');

  // Mensagens estranhas/placas de outras viagens nunca são incorporadas.
  const parser = new (require('../parsers/brkParser').BrkParser)(['ABC1D23']);
  assert.strictEqual(parser.consumir({autor:'A',texto:'XYZ9A87\nhttps://maps.app.goo.gl/link'}).length,0);
  assert.strictEqual(parser.consumir({autor:'A',texto:'ABC1D23\n-7.2, -35.8'}).length,1);
  console.log('✅ Parser BRK não atribui posição a placa errada');
  console.log('\nTodos os testes de fallback passaram.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
