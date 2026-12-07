const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  ShadowMonitor, horarioBrasil, redigir, classificarRegra, associarViagem, statusCompativel, posicaoIndependente
} = require('../services/shadowMonitor');
const { reviewableSuggestion } = require('../services/shadowReview');

async function main() {
  assert.equal(horarioBrasil('[07:43, 20/10/2026] Condutor:').toISOString(), '2026-10-20T10:43:00.000Z');
  assert.equal(classificarRegra('Cheguei na base PetLog10/PB').evento, 'CHEGADA_DESTINO');
  assert.equal(classificarRegra('Já na doca de natal petlov').evento, 'CHEGADA_DESTINO');
  assert.equal(classificarRegra('Em iniciando descarga').evento, 'CHEGADA_DESTINO');
  assert.equal(classificarRegra('Descarreguei agora em Fortaleza. Descarga finalizada.').evento, 'DESCARGA_CONCLUIDA');
  assert.equal(classificarRegra('Chegou na base?'), null);
  assert.equal(classificarRegra('Não chegou na base ainda'), null);
  assert.equal(classificarRegra('Não gerou imposto'), null);
  assert.equal(classificarRegra('Seguindo para Fortaleza').evento, 'SAIDA_DESTINO');
  assert.equal(classificarRegra('Saída da base').evento, 'SAIDA_DESTINO');
  assert.equal(classificarRegra('Relatou se estava descansado? @Igor(Comercial)', { direcao: 'in' }).evento, 'MENCAO_OPERADOR');
  assert.equal(classificarRegra('Chegada ao posto fiscal — PETLOVE. Operador: Operador Exemplo', { direcao: 'in' }).evento, 'POSTO_FISCAL',
    'Nome no campo Operador não é uma menção ao usuário');
  assert.equal(classificarRegra('Boa tarde pessoal, tudo bem? Poderiam atualizar esse veículo por gentileza? @Operador Exemplo', { direcao: 'in' }).evento, 'PEDIDO_ATUALIZACAO');
  assert.equal(classificarRegra('Poderiam atualizar esse veículo por gentileza?', { direcao: 'out' }), null);
  assert.equal(reviewableSuggestion({ evento: 'PEDIDO_ATUALIZACAO', metodo: 'OpenAI',
    trecho: 'Favor enviar todas as evidências solicitadas pela equipe', direcao: 'in' }), false);
  assert.equal(classificarRegra('Eu respondi @Igor(Comercial)', { direcao: 'out' }), null);
  assert.equal(classificarRegra('Manutenção de rotina né, não quebrou nada que impossibilite a viagem'), null);
  assert.equal(classificarRegra('Localização e verificação: https://exemplo.com/foto', { temImagem: true }), null);
  assert.equal(reviewableSuggestion({ evento: 'OUTRO', metodo: 'regras', trecho: 'Localização e verificação: [LINK]', temImagem: true }), false);
  assert.equal(reviewableSuggestion({ evento: 'QUEBRA', metodo: 'regras', trecho: 'Manutenção de rotina né, não quebrou nada' }), false);
  assert.equal(reviewableSuggestion({ evento: 'QUEBRA', metodo: 'regras', trecho: 'O caminhão quebrou', estado: 'REVISAR' }), true);
  assert.equal(reviewableSuggestion({ evento: 'MIDIA_PARA_CONFERIR', metodo: 'mídia', trecho: 'Localização e verificação: [LINK]', estado: 'REVISAR' }), true);
  assert.equal(reviewableSuggestion({ evento: 'POSTO_FISCAL', metodo: 'regras', trecho: 'Chegada ao posto fiscal — PETLOVE', estado: 'DERIVADO' }), false);
  assert.equal(classificarRegra('Já fui liberado do posto fiscal').evento, 'LIBERADO_POSTO_FISCAL');
  assert.equal(classificarRegra('Gerou imposto').evento, 'PENDENCIA_FISCAL');
  assert.ok(!redigir('CPF: 123.456.789-00 senha: abc123').includes('abc123'));
  const viagem = { protocolo: 'PETL139', cavalo: 'ZXL0C88', statusOrigem: 'EM ANDAMENTO D1', tipoEtapa: 'EM_ANDAMENTO', etapaDestino: 1 };
  assert.equal(associarViagem({ texto: 'Cheguei na base' }, 'ZXL0C88 / PETLOVE', [viagem]).viagem.protocolo, 'PETL139');
  assert.equal(associarViagem({ texto: 'PETL130 ZXL0C88 chegou' }, 'ZXL0C88 / PETLOVE', [viagem]).viagem, null,
    'Protocolo antigo explícito não pode herdar a viagem ativa da mesma placa');
  assert.equal(statusCompativel('SAIDA_DESTINO', viagem), false);
  assert.equal(statusCompativel('DESCARGA_CONCLUIDA', viagem), false);
  assert.equal(statusCompativel('DESCARGA_CONCLUIDA', {...viagem,tipoEtapa:'NO_DESTINO'}), true);
  const liveAt = new Date('2026-10-24T07:15:00-03:00');
  const withBase = { ...viagem, destinoMeta: { lat: -7.167, lon: -34.822 } };
  const recentFetch = { source: 'TRACKING', coords: { lat: -7.17, lng: -34.82 }, updatedAt: liveAt.toISOString() };
  const trackingPosition = minutes => ({ getVehiclePosition: () => ({
    ...recentFetch,
    raw: { positionAt: new Date(liveAt.getTime() - minutes * 60000).toISOString() }
  }) });
  const fresh = trackingPosition(5);
  assert.equal(posicaoIndependente(withBase, fresh, liveAt).dentroRaioTriagem, true);
  assert.equal(posicaoIndependente(withBase, fresh, liveAt).idadeMin, 5);
  assert.equal(posicaoIndependente(withBase, trackingPosition(40), liveAt), null);
  assert.equal(posicaoIndependente(withBase, { getVehiclePosition: () => ({ ...fresh.getVehiclePosition(), source: 'BASE' }) }, liveAt), null);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'petlove-shadow-test-'));
  try {
    const config = {
      horarios: [], diasSemanaAtivos: [1, 2, 3, 4, 5, 6],
      shadow: { ativo: true, inicio: '07:00', fim: '15:00', grupos: [], alertasContatoAtivos: true },
      arquivos: { estado: path.join(tmp, 'reports.json') }
    };
    let reads = 0;
    const notices = [];
    const args = {
      config, whatsappPage: {}, log: () => {}, notify: async text => notices.push(text),
      now: () => new Date('2026-10-24T07:15:00-03:00'),
      deps: {
        fetchTrips: async () => [viagem],
        readDriver: async () => {
          reads++;
          return { grupo: 'ZXL0C88 / PETLOVE - Danilo', mensagens: [{
            dataId: 'msg-1', pre: '[07:12, 24/10/2026] Motorista:',
            texto: 'Cheguei na base PetLog10/PB', temImagem: true
          }] };
        }
      }
    };
    const monitor = new ShadowMonitor(args);
    await monitor.tick();
    await monitor.tick();
    assert.equal(reads, 2);
    assert.equal(notices.length, 1, 'Uma sugestão com foto deve gerar um único aviso ao contato');
    monitor.now = () => new Date('2026-10-24T07:26:00-03:00');
    await monitor._remindUnreviewed();
    await monitor._remindUnreviewed();
    assert.equal(notices.length, 2, 'Sem avaliação no painel deve haver somente um lembrete');
    const items = fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.ndjson'), 'utf8').trim().split('\n');
    assert.equal(items.length, 1, 'Não deve repetir a mesma mensagem na rodada seguinte');
    const suggestion = JSON.parse(items[0]);
    assert.equal(suggestion.estado, 'REVISAR');
    assert.equal(suggestion.evento, 'CHEGADA_DESTINO');
    assert.equal(suggestion.protocolo, 'PETL139');
    assert.equal(suggestion.etapaDestino, 1);
    const scans = JSON.parse(fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.scans.json'), 'utf8'));
    assert.equal(scans.groups['ZXL0C88 / PETLOVE - Danilo'].amostras[0].resultado, 'CHEGADA_DESTINO');
    const media = new ShadowMonitor({ config: { ...config, shadow: { ...config.shadow, alertasContatoAtivos: false } }, whatsappPage: {}, log: () => {},
      now: () => new Date('2026-10-24T07:50:00-03:00'), notify: async text => notices.push(text),
      deps: { fetchTrips: async () => [{ ...viagem, protocolo: 'PETL164', cavalo: 'ZXN8I25' }],
        readDriver: async () => ({ grupo: 'ZXN8I25 / PETLOVE - GENIVAL POSSIDONIO DE FRANCA', mensagens: [{
          dataId: 'genival-photo', pre: '[07:40, 24/10/2026] Genival:', direcao: 'in', temImagem: true,
          texto: 'Localização e verificação: https://exemplo.com/foto'
        }] }) }
    });
    await media.tick();
    const mediaItem = fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.ndjson'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
    assert.equal(mediaItem.evento, 'MIDIA_PARA_CONFERIR');
    assert.equal(mediaItem.placa, 'ZXN8I25');
    assert.equal(mediaItem.estado, 'REVISAR');
    assert.equal(notices.length, 2, 'Foto sem texto claro não deve disparar aviso como saída confirmada');
    const exitKey = crypto.createHash('sha256').update('ZXL0C88 / PETLOVE - Danilo\nmsg-2').digest('hex');
    fs.writeFileSync(path.join(tmp, 'shadow', '2026-10-24.seen.json'), JSON.stringify({
      day: '2026-10-24', keys: [suggestion.mensagemIdHash, exitKey]
    }));
    const replay = new ShadowMonitor({ ...args, deps: {
      fetchTrips: async () => [{ ...viagem, tipoEtapa: 'NO_DESTINO', statusOrigem: 'NO DESTINO 1' }],
      readDriver: async () => ({ grupo: 'ZXL0C88 / PETLOVE - Danilo', mensagens: [
        { dataId: 'msg-1', pre: '[07:12, 24/10/2026] Motorista:', texto: 'Cheguei na base PetLog10/PB', temImagem: true },
        { dataId: 'msg-2', pre: '[07:13, 24/10/2026] Motorista:', texto: 'Seguindo para Fortaleza', temImagem: true }
      ] })
    } });
    await replay.tick();
    const updated = fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(updated.length, 3, 'A mudança de regra deve reavaliar uma mensagem antes ignorada sem duplicar sugestões');
    assert.equal(updated[2].evento, 'SAIDA_DESTINO');
    config.shadow.grupos = ['Operacional - Petlove'];
    const support = new ShadowMonitor({ config, whatsappPage: {}, log: () => {},
      now: () => new Date('2026-10-24T08:15:00-03:00'), notify: async text => notices.push(text),
      deps: { fetchTrips: async () => [], readGroup: async () => ({
        grupo: 'Operacional - Petlove', mensagens: [{ dataId: 'msg-mention',
          pre: '[07:45, 24/10/2026] Colega:', direcao: 'in',
          texto: 'Relatou se estava descansado? @Igor(Comercial)' }]
      }) }
    });
    await support.tick();
    const afterMention = fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.ndjson'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(afterMention.at(-1).evento, 'MENCAO_OPERADOR');
    assert.equal(afterMention.at(-1).estado, 'REVISAR');
    assert.equal(notices.length, 3, 'Menção antiga deve aparecer no painel sem notificação atrasada');
    config.shadow.grupos = ['Monitoramento Line Haul Losung X Petlove'];
    const customer = new ShadowMonitor({ config, whatsappPage: {}, log: () => {},
      now: () => new Date('2026-10-24T13:46:00-03:00'), notify: async text => notices.push(text),
      deps: { fetchTrips: async () => [{ ...viagem, protocolo: 'PETL146', cavalo: 'ZXJ2E14' }],
        readGroup: async () => ({ grupo: 'Monitoramento Line Haul Losung X Petlove', mensagens: [{
          dataId: 'client-request', pre: '[13:45, 24/10/2026] Lucas Matheus:',
          autor: 'Lucas Matheus', direcao: 'in', temCitacao: true,
          citacaoTexto: 'MULTICOM LOSÜNG PETLOVE Protocolo: PETL146 Placa: ZXJ2E14',
          texto: 'Poderiam atualizar esse veículo por gentileza? @Operador Exemplo'
        }] }) }
    });
    await customer.tick();
    const customerItem = fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.ndjson'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
    assert.equal(customerItem.evento, 'PEDIDO_ATUALIZACAO');
    assert.equal(customerItem.protocolo, 'PETL146');
    assert.equal(customerItem.placa, 'ZXJ2E14');
    assert.equal(notices.length, 4, 'Pedido do cliente deve alertar o contato mesmo quando a placa aparece só na citação');
    const loading = new ShadowMonitor({ config: { ...config, shadow: { ...config.shadow, grupos: [], alertaCarregamentoMinutos: 90 } },
      whatsappPage: {}, log: () => {}, now: () => new Date('2026-10-24T14:08:00-03:00'),
      notify: async text => notices.push(text), deps: { fetchTrips: async () => [] } });
    loading._loadDay('2026-10-24');
    loading.trips = [{ ...viagem, protocolo: 'PETL161', cavalo: 'ZXF9D79' }];
    const loadingBatch = { grupo: 'ZXF9D79 / PETLOVE - JOAO LUIZ', mensagens: [
      { dataId: 'waiting', pre: '[12:08, 24/10/2026] Motorista Exemplo B:', autor: 'Motorista Exemplo B', direcao: 'in', texto: 'Aguardando carregamento Doca 31/32' },
      { dataId: 'operator-question', pre: '[13:59, 24/10/2026] Igor:', autor: 'Igor', direcao: 'out', texto: 'Ja terminaram de carregar?' }
    ] };
    await loading._checkLoadingFollowUp(loadingBatch, 'ZXF9D79');
    await loading._checkLoadingFollowUp(loadingBatch, 'ZXF9D79');
    assert.equal(notices.length, 5, 'Espera prolongada sem resposta do motorista deve alertar uma vez');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.loading.json'), 'utf8')).PETL161.notified, true);
    await loading._checkLoadingFollowUp({ ...loadingBatch, mensagens: [...loadingBatch.mensagens,
      { dataId: 'driver-reply', pre: '[14:09, 24/10/2026] Motorista Exemplo B:', autor: 'Motorista Exemplo B', direcao: 'in', texto: 'Carregaram, saindo agora' }] }, 'ZXF9D79');
    assert.equal(loading.pendingLoading.PETL161, undefined, 'Resposta posterior do motorista encerra a pendência');
    const originalFetch = global.fetch;
    try {
      global.fetch = async () => ({ ok: true, json: async () => ({ output: [{ content: [{
        type: 'output_text', text: JSON.stringify({ evento: 'OUTRO', resumo: 'Texto ambíguo',
          evidencias_faltantes: 'Conferir foto e posição', certeza: 'BAIXA' })
      }] }] }) });
      config.shadow.apiKey = 'fake-test-key';
      const disagreement = new ShadowMonitor({ config, whatsappPage: {}, log: () => {},
        now: () => new Date('2026-10-24T08:30:00-03:00'),
        deps: { fetchTrips: async () => [{ ...viagem, tipoEtapa: 'NO_DESTINO', statusOrigem: 'NO DESTINO 1' }],
          readDriver: async () => ({ grupo: 'ZXL0C88 / PETLOVE - Danilo', mensagens: [{
            dataId: 'msg-disagreement', pre: '[08:28, 24/10/2026] Motorista:', texto: 'Seguindo para Fortaleza'
          }] }) }
      });
      await disagreement.tick();
      const afterDisagreement = fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.ndjson'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
      assert.equal(afterDisagreement.evento, 'SAIDA_DESTINO', 'IA não pode ocultar alerta da regra durante avaliação');
      assert.equal(afterDisagreement.eventoIA, 'OUTRO', 'Divergência da IA deve ficar visível para revisão');
      global.fetch = async () => ({ ok: true, json: async () => ({ output: [{ content: [{
        type: 'output_text', text: JSON.stringify({ evento: 'POSTO_FISCAL', resumo: 'Relato de parada em posto',
          evidencias_faltantes: 'Confirmar qual posto e a posição', certeza: 'MEDIA' })
      }] }] }) });
      config.shadow.grupos = [];
      const discovery = new ShadowMonitor({ config, whatsappPage: {}, log: () => {},
        now: () => new Date('2026-10-24T08:35:00-03:00'),
        deps: { fetchTrips: async () => [viagem], readDriver: async () => ({
          grupo: 'ZXL0C88 / PETLOVE - Danilo', mensagens: [{ dataId: 'msg-ai-only',
            pre: '[08:33, 24/10/2026] Motorista:', texto: 'Estou parado há duas horas no posto de Recife' }]
        }) }
      });
      await discovery.tick();
      const aiOnly = fs.readFileSync(path.join(tmp, 'shadow', '2026-10-24.ndjson'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
      assert.equal(aiOnly.evento, 'POSTO_FISCAL', 'IA deve encontrar um sinal sem expressão das regras');
      assert.equal(aiOnly.metodo, 'OpenAI');
      assert.equal(reviewableSuggestion(aiOnly), true);
    } finally { global.fetch = originalFetch; }
    const mediaConfig={...config,shadow:{...config.shadow,grupos:[],mediaEnabled:true,apiKey:'fake-test-key',
      maxMidiasRodada:2,maxImagensDia:12,maxAudiosDia:12,alertasContatoAtivos:false}};
    const captured=[];
    const mediaMonitor=new ShadowMonitor({config:mediaConfig,whatsappPage:{},log:()=>{},
      now:()=>new Date('2026-10-24T09:00:00-03:00'),deps:{fetchTrips:async()=>[],
        captureMedia:async(_page,id,kind)=>{captured.push(`${id}:${kind}`);return {kind,mime:kind==='image'?'image/png':'audio/webm',bytes:Buffer.from('fixture')}} ,
        analyzeImage:async()=>({descricao:'Baú aparentemente vazio',placaVisivel:'leitura incerta'}),
        transcribeAudio:async()=> 'Descarreguei agora em Fortaleza. Descarga finalizada.'}});
    mediaMonitor._loadDay('2026-10-24');
    mediaMonitor.trips=[{...viagem,protocolo:'PETL200',cavalo:'ZXI8J81',tipoEtapa:'NO_DESTINO',statusOrigem:'NO DESTINO 3'}];
    mediaMonitor._evaluateMessage=async()=>null;
    const mediaBatch=await mediaMonitor._captureBatchMedia({grupo:'ZXI8J81 / PETLOVE - José',mensagens:[
      {dataId:'unload-photo',pre:'[08:50, 24/10/2026] José:',direcao:'in',texto:'',temImagem:true},
      {dataId:'unload-audio',pre:'[08:51, 24/10/2026] José:',direcao:'in',texto:'',temAudio:true},
      {dataId:'later-photo',pre:'[08:52, 24/10/2026] José:',direcao:'in',texto:'',temImagem:true}]});
    assert.deepEqual(captured,['unload-photo:image','unload-audio:audio']);
    assert.equal(mediaBatch.mensagens[2].mediaDeferred,true,'Mídia acima do limite da rodada deve aguardar');
    await mediaMonitor._processBatch(mediaBatch);
    assert.equal(mediaMonitor.seen.has(crypto.createHash('sha256').update('ZXI8J81 / PETLOVE - José\nlater-photo').digest('hex')),false);
    const mediaSuggestions=fs.readFileSync(path.join(tmp,'shadow','2026-10-24.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
    const mediaOnly=mediaSuggestions.find(x=>x.placa==='ZXI8J81'&&x.evento==='MIDIA_PARA_CONFERIR');
    const unloading=mediaSuggestions.find(x=>x.placa==='ZXI8J81'&&x.evento==='DESCARGA_CONCLUIDA');
    assert.ok(mediaOnly,'Foto isolada deve pedir conferência, não finalizar a viagem');
    assert.ok(unloading,'Transcrição do áudio deve sugerir descarga concluída');
    assert.equal(unloading.estado,'REVISAR');
    assert.ok(!JSON.stringify(mediaSuggestions).includes('Descarreguei agora'),
      'Transcrição completa fica na mídia com retenção curta, não no histórico permanente');
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp,'shadow','2026-10-24.ai-usage.json'),'utf8')).audios,1);
    console.log('Modo sombra: regras, vínculo, horário e deduplicação OK.');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
