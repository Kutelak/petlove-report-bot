const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { chromium } = require('playwright');
const { ShadowReviewServer } = require('../services/shadowReview');
const { storeMedia } = require('../services/shadowMedia');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'petlove-review-test-'));
  const dir = path.join(root, 'shadow');
  const handoffDir = path.join(root, 'handoff');
  fs.mkdirSync(dir); fs.mkdirSync(handoffDir);
  const now = () => new Date('2026-10-24T07:15:00-03:00');
  const id = 'a'.repeat(64);
  const arrivalId = 'b'.repeat(64);
  const mediaId = 'c'.repeat(64);
  const readyId = 'e'.repeat(64);
  const departureId = 'f'.repeat(64);
  const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64');
  storeMedia(dir,'2026-10-24',mediaId,{kind:'image',mime:'image/png',bytes:imageBytes},
    {analysis:{descricao:'Baú vazio',placaVisivel:'placa incerta'}});
  fs.writeFileSync(path.join(dir, '2026-10-24.ndjson'), [
    { mensagemIdHash: id, protocolo: 'PETL139', evento: 'CHEGADA_DESTINO', grupo: 'grupo', horarioMensagem: '2026-10-24T10:15:00.000Z',
      media:[{kind:'image',id:mediaId}] },
    { mensagemIdHash: arrivalId, protocolo: 'PETL140', placa:'ABC1D23', evento: 'CHEGADA_DESTINO', estado:'REVISAR',
      statusAtual:'EM ANDAMENTO D1',etapaDestino:1,direcao:'in',grupo:'grupo',horarioMensagem:'2026-10-24T10:16:00.000Z' },
    { mensagemIdHash: readyId, protocolo: 'PETL140', placa:'ABC1D23', evento: 'CHEGADA_DESTINO', estado:'REVISAR',
      statusAtual:'EM ANDAMENTO D1',etapaDestino:1,direcao:'in',grupo:'grupo',horarioMensagem:'2026-10-24T10:17:00.000Z' },
    { mensagemIdHash: departureId, protocolo: 'PETL140', placa:'ABC1D23', evento: 'SAIDA_DESTINO', estado:'REVISAR',
      statusAtual:'NO DESTINO 1',etapaDestino:1,direcao:'in',grupo:'grupo',horarioMensagem:'2026-10-24T10:18:00.000Z' }
  ].map(JSON.stringify).join('\n')+'\n');
  fs.writeFileSync(path.join(dir, '2026-10-24.scans.json'), JSON.stringify({ updatedAt: now().toISOString(), groups: { grupo: { grupo: 'grupo', verificadoEm: now().toISOString(), mensagensVisiveis: 1, amostras: [{ temImagem: true, horarioMensagem: '2026-10-24T10:14:00.000Z', resultado: 'SEM_EVENTO_TEXTO', trecho: '[mídia]' }] } } }));
  fs.writeFileSync(path.join(handoffDir, '2026-10-24.json'), JSON.stringify({
    generatedAt: now().toISOString(), cases: [{ protocol: 'PETL139', caseId: 'c'.repeat(64), plate: 'ZXL0C88', priority: 'ALTA',
      nextStep: 'Confirmar com o motorista.', aiSummary: 'Aguardando resposta.', sources: [{ source: 'dashboard', certainty: 'STATUS_OFICIAL', text: 'No destino' }] }]
  }));
  const trip = {protocol:'PETL140',plate:'ABC1D23',driver:'TESTE',status:'EM ANDAMENTO D1',stage:1,base:'PetLog/PE',destinationCount:2,revision:'rev1'};
  const writes=[];
  const server = new ShadowReviewServer({ config: { shadow: { reviewPort: 0 } }, dir, now,
    consultApi:async()=>({ok:true,trip:{...trip}}),postApi:async(_cfg,mode,payload)=>{writes.push({mode,payload});return {ok:true,eventId:'EV'+writes.length,message:mode==='shadow-departure'?'Saída registrada.':'Chegada registrada.'}} });
  let browser;
  try {
    await server.start();
    const base = `http://127.0.0.1:${server.server.address().port}`;
    let response = await fetch(base + '/api/suggestions');
    let items = await response.json();
    assert.equal(items.length, 4);
    assert.equal(items.find(x=>x.mensagemIdHash===id).feedback, null);
    assert.equal(items.find(x=>x.mensagemIdHash===id).media[0].analysis.descricao,'Baú vazio');
    response=await fetch(base+'/api/media?id='+mediaId);
    assert.equal(response.status,200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),imageBytes);
    response=await fetch(base+'/api/media?id='+'d'.repeat(64));
    assert.equal(response.status,404,'Arquivo não referenciado por uma sugestão não deve ser servido');
    assert.equal(items.find(x=>x.mensagemIdHash===arrivalId).podeAprovarChegada,true);
    response=await fetch(base+'/api/arrival-preview?id='+arrivalId);
    assert.equal(response.status,200);
    const preview=await response.json();
    assert.equal(preview.trip.base,'PetLog/PE');
    trip.revision='rev2';
    response=await fetch(base+'/api/arrival-approve',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:arrivalId,nonce:preview.nonce,operator:'Operador Exemplo',eventAt:preview.eventAt,evidenceChecked:true,locationChecked:true})});
    assert.equal(response.status,409,'Mudança de revisão deve impedir a gravação');
    assert.equal(writes.length,0);
    trip.revision='rev1';
    response=await fetch(base+'/api/arrival-approve',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:arrivalId,nonce:preview.nonce,operator:'Operador Exemplo',eventAt:preview.eventAt,evidenceChecked:true,locationChecked:true})});
    assert.equal(response.status,200);
    assert.equal(writes.length,1);
    assert.equal(writes[0].mode,'shadow-arrival');
    response=await fetch(base+'/api/arrival-preview?id='+arrivalId);
    assert.equal(response.status,400,'A mesma chegada não deve ser preparada novamente');
    response=await fetch(base+'/api/suggestions');
    assert.equal((await response.json()).find(x=>x.mensagemIdHash===arrivalId).approval.eventId,'EV1');
    trip.status='NO DESTINO 1';trip.stage=1;trip.revision='rev3';
    response=await fetch(base+'/api/suggestions');
    items=await response.json();
    assert.equal(items.find(x=>x.mensagemIdHash===departureId).podeAprovarEvento,true);
    assert.equal(items.find(x=>x.mensagemIdHash===departureId).tipoAprovacao,'departure');
    response=await fetch(base+'/api/departure-preview?id='+departureId);
    assert.equal(response.status,200);
    const departurePreview=await response.json();
    response=await fetch(base+'/api/departure-approve',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:departureId,nonce:departurePreview.nonce,operator:'Operador Exemplo',eventAt:departurePreview.eventAt,evidenceChecked:true,locationChecked:true})});
    assert.equal(response.status,200);
    assert.equal(writes[1].mode,'shadow-departure');
    assert.equal(writes[1].payload.departure.stage,1);
    response = await fetch(base + '/api/status');
    assert.equal((await response.json()).groups.grupo.mensagensVisiveis, 1);
    response = await fetch(base + '/api/handoff');
    assert.equal((await response.json()).cases[0].protocol, 'PETL139');
    response = await fetch(base + '/');
    const html = await response.text();
    assert.ok(html.includes('Motivo ou observação (opcional)'));
    assert.ok(html.includes('Etapa atual: operação supervisionada.'));
    assert.ok(html.includes('Ações prontas para sua aprovação'));
    assert.ok(html.includes('Revisar e executar chegada'));
    assert.ok(html.includes('chegada ou saída elegível'));
    assert.ok(!html.includes("prompt('Motivo"), 'A rejeição não deve depender de caixa de diálogo do navegador');
    new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(base);
    await page.locator('#ready-items article').filter({hasText:'PETL140'}).getByRole('button', { name: 'Revisar e executar chegada', exact: true }).waitFor();
    assert.equal(await page.locator('#items article').getByRole('button', { name: 'Revisar e executar chegada', exact: true }).count(),0,'Ação executável deve ficar separada das sugestões comuns');
    await page.locator('#items article img').first().waitFor();
    await page.getByText('Há uma foto no grupo às', { exact: false }).first().waitFor();
    await page.locator('#items article').filter({hasText:'PETL139'}).getByRole('button', { name: 'Confere', exact: true }).click();
    await page.getByText('Sua avaliação: Confere').waitFor();
    response = await fetch(base + '/api/suggestions');
    items = await response.json();
    assert.equal(items.find(x=>x.mensagemIdHash===id).feedback.decision, 'CONFIRMADO');
    await page.locator('#items article').filter({hasText:'PETL139'}).getByRole('button', { name: 'Não confere', exact: true }).click();
    await page.getByText('Sua avaliação: Não confere').waitFor();
    response = await fetch(base + '/api/suggestions');
    items = await response.json();
    assert.equal(items.find(x=>x.mensagemIdHash===id).feedback.decision, 'REJEITADO');
    response = await fetch(base + '/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'd'.repeat(64), decision: 'CONFIRMADO' }) });
    assert.equal(response.status, 400);
    await page.locator('#handoff-items').getByRole('button', { name: 'Confere', exact: true }).click();
    response = await fetch(base + '/api/handoff');
    assert.equal((await response.json()).cases[0].feedback.decision, 'CONFIRMADO');
    response = await fetch(base + '/api/handoff-feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ protocol: 'PETL999', decision: 'CONFIRMADO' }) });
    assert.equal(response.status, 400);
    console.log('Revisão humana: feedback, aprovações de chegada/saída e conflito de revisão OK.');
  } finally {
    if (browser) await browser.close();
    await server.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
