const { esperar, normalizarPlaca, normalizarChave } = require('../lib/utils');
const {
  buscarViagens,
  selecionarViagensAtivas,
  etapaAtual
} = require('./petlove');
const {
  enviarMensagem,
  enviarImagem,
  withWhatsappLock
} = require('./whatsapp');
const { calcularRotaOrigem } = require('./maps');
const { buscarPosicaoTracking } = require('./tracking');
const { modoLocalizacao, interpretarOrigem, monitorarFallback } = require('./brkFallback');
const { obterPosicaoManual } = require('./manualPositions');
const { montarReport, avisoGerando } = require('./reportBuilder');
const { buscarEvidenciasParaViagem, limparArquivoEvidencia } = require('./evidence');
const { normalizarCoords } = require('../lib/coordinates');

function registrarEtapasExplicitas(dados, state) {
  const update=()=>{for (const raw of Array.isArray(dados) ? dados : []) {
    const etapa = etapaAtual(raw.statusViagem, null);
    if (!etapa || !etapa.indiceDestino || etapa.usouFallback) continue;
    state.setRouteStage(raw.travelId, raw.cavalo, etapa.indiceDestino, {
      statusOrigem: String(raw.statusViagem || '').trim(),
      statusEventId: String(raw.statusEventId || '').trim()
    });
  }};
  if(state.batch)state.batch(update);else update();
}

function coordsMeta(meta) {
  return normalizarCoords(meta);
}

function origemConhecidaDaBase(viagem) {
  const coords = coordsMeta(viagem.atualMeta);
  if (coords) return { origem: coords, coords, source: 'BASE' };
  if (viagem.enderecoAtual) return { origem: viagem.enderecoAtual, coords: null, source: 'BASE' };
  return null;
}

function posicaoPersistidaParaOrigem(pos) {
  if (!pos) return null;
  const coords=normalizarCoords(pos.coords);
  if (coords) {
    return {
      origem: coords,
      coords,
      source: pos.source || 'CACHE',
      raw: pos.raw || null
    };
  }
  if (pos.address) return { origem: pos.address, coords: null, source: pos.source || 'CACHE', raw: pos.raw || null };
  return null;
}

function postoPodeReusarPosicao(viagem, state) {
  if (viagem.tipoEtapa !== 'POSTO_FISCAL') return false;
  const pos = state.getVehiclePosition(viagem.cavalo);
  if (!pos || !pos.coords) return false;

  if (viagem.statusEventId && pos.statusEventId) {
    return viagem.statusEventId === pos.statusEventId;
  }

  const anterior = state.getTripState(viagem.protocolo, viagem.cavalo);
  return !!(
    anterior &&
    anterior.tipoEtapa === 'POSTO_FISCAL' &&
    Number(anterior.etapaDestino) === Number(viagem.etapaDestino) &&
    normalizarChave(pos.statusOrigem).startsWith('POSTO FISCAL')
  );
}

function precisaTracking(viagem, state) {
  if (!viagem) return false;
  if (viagem.tipoEtapa === 'EM_ANDAMENTO') return true;
  if (viagem.tipoEtapa === 'POSTO_FISCAL') return !postoPodeReusarPosicao(viagem, state);
  return false;
}

// Mantido como alias para não quebrar testes/scripts antigos que eventualmente importem o nome anterior.
const precisaBrk = precisaTracking;

function prepararPosicaoTracking(resultado) {
  if (!resultado || !resultado.coords) return null;
  return {
    origem: resultado.coords,
    coords: resultado.coords,
    source: 'TRACKING',
    raw: resultado
  };
}

function persistirPosicaoConhecida(viagem, position, state) {
  if (!position) return;
  state.setVehiclePosition(viagem.cavalo, {
    coords: position.coords || null,
    address: viagem.enderecoAtual || '',
    base: viagem.baseAtual || '',
    source: position.source || viagem.fontePosicao,
    protocolo: viagem.protocolo,
    statusOrigem: viagem.statusOrigem,
    statusEventId: viagem.statusEventId || '',
    etapaDestino: viagem.etapaDestino || null,
    raw: position.raw || null
  });
}

function posicaoParaViagemSemTracking(viagem, state) {
  if (viagem.fontePosicao === 'BASE') {
    return origemConhecidaDaBase(viagem);
  }
  if (viagem.tipoEtapa === 'POSTO_FISCAL' && postoPodeReusarPosicao(viagem, state)) {
    return posicaoPersistidaParaOrigem(state.getVehiclePosition(viagem.cavalo));
  }
  if (viagem.fontePosicao === 'CACHE') {
    return posicaoPersistidaParaOrigem(state.getVehiclePosition(viagem.cavalo));
  }
  return null;
}

async function carregarMonitoraveis({ config, state, log, silent = false }) {
  const dados = await buscarViagens(null, config, log, { silent });
  registrarEtapasExplicitas(dados, state);
  const selecao = selecionarViagensAtivas(dados, {
    obterEtapaAnterior: raw => state.getRouteStage(raw.travelId, raw.cavalo)
  });
  return { dados, ...selecao };
}

async function enviarReportViagem({
  viagem,
  position,
  mapsPage,
  whatsappPage,
  config,
  state,
  cycleId,
  log,
  teste,
  limiteInicioEnvio = null
}) {
  if (state.reportWasSent(cycleId, viagem.protocolo)) return true;
  if(state.reportDeliveryUncertain?.(cycleId,viagem.protocolo)){
    log(`🛡️ ${viagem.protocolo}: envio anterior inconclusivo neste ciclo; confira o grupo antes de repetir.`);return false;
  }

  state.addReportAttempt(cycleId, viagem.protocolo, { placa: viagem.cavalo });
  let evidencias = [];

  try {
    let rotaInfo = null;
    if (viagem.baseDestino && viagem.enderecoDestino && position && position.origem) {
      try { rotaInfo = await calcularRotaOrigem(
        mapsPage,
        position.origem,
        viagem.enderecoDestino,
        config,
        log
      ); } catch(error) {
        if(config.reports?.permitirSemRota===false)throw error;
        const source=normalizarCoords(position.coords||position.origem);
        const query=source?`${source.lat},${source.lng}`:String(position.origem||viagem.enderecoAtual||'');
        rotaInfo={distanceReport:'',durationReport:'',routeUrl:query?`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`:'',indisponivel:true};
        log(`⚠️ Rota indisponível para ${viagem.protocolo}: ${error.message||error}. O report seguirá com posição e status.`);
      }
    } else if (viagem.destinoFinal && viagem.atualMeta?.link) {
      rotaInfo = {
        distanceReport: '',
        durationReport: '',
        routeUrl: String(viagem.atualMeta.link || '').trim()
      };
    }

    if (!teste) {
      try {
        evidencias = await buscarEvidenciasParaViagem({ viagem, config, state, log });
      } catch (e) {
        log(`ℹ️ Evidências não disponíveis para ${viagem.protocolo}: ${e.message || e}. O report seguirá sem foto.`);
      }
    }

    // Proteção adicional: mesmo que o serviço de evidências mude no futuro,
    // este ciclo jamais enviará mais de uma foto para a mesma viagem/report.
    // Os arquivos temporários não selecionados são removidos imediatamente.
    if (evidencias.length > 1) {
      const excedentes = evidencias.slice(1);
      evidencias = evidencias.slice(0, 1);
      for (const extra of excedentes) limparArquivoEvidencia(extra);
      log(`📷 ${viagem.protocolo}: limite de 1 evidência por report aplicado.`);
    }

    const report = montarReport(viagem, rotaInfo, {
      teste,
      posicaoConhecida: !!position,
      semLocalizacao: !position && viagem.fontePosicao === 'CACHE'
    });

    // Pedidos individuais feitos perto das 15h não iniciam envio após 15h05.
    // Os ciclos regulares não usam essa barreira.
    if (limiteInicioEnvio instanceof Date && Date.now() >= limiteInicioEnvio.getTime()) {
      log(`⏰ ${viagem.protocolo}: prazo do pedido manual encerrado antes do envio.`);
      for(const evidencia of evidencias)limparArquivoEvidencia(evidencia);
      return false;
    }
    const enviou=await withWhatsappLock(whatsappPage, async () => {
      if(limiteInicioEnvio instanceof Date && Date.now()>=limiteInicioEnvio.getTime())return false;
      await enviarMensagem(
      whatsappPage,
      config.whatsapp.grupoMeli,
      report,
      config,
      log,
      {deadline:limiteInicioEnvio,timeoutMs:config.whatsapp?.timeoutOperacaoMs||60000,
        onBeforeSend:()=>state.reserveReport?.(cycleId,viagem.protocolo,{placa:viagem.cavalo})}
    );return true;});
    if(!enviou){for(const evidencia of evidencias)limparArquivoEvidencia(evidencia);log(`⏰ ${viagem.protocolo}: prazo encerrado enquanto aguardava WhatsApp.`);return false;}

    state.markReportSent(cycleId, viagem.protocolo, {
      placa: viagem.cavalo,
      statusReport: viagem.statusReport,
      statusOrigem: viagem.statusOrigem,
      tipoEtapa: viagem.tipoEtapa,
      etapaDestino: viagem.etapaDestino,
      baseAtual: viagem.baseAtual,
      baseDestino: viagem.baseDestino,
      distance: rotaInfo?.distanceReport || '',
      duration: rotaInfo?.durationReport || '',
      routeUrl: rotaInfo?.routeUrl || '',
      positionSource: position?.source || null,
      evidenceFound: evidencias.length,
      evidenceEventIds: [...new Set(evidencias.map(e => e.eventId).filter(Boolean))]
    });

    state.setTripState(viagem.protocolo, viagem.cavalo, {
      statusReport: viagem.statusReport,
      statusOrigem: viagem.statusOrigem,
      tipoEtapa: viagem.tipoEtapa,
      etapaDestino: viagem.etapaDestino,
      baseAtual: viagem.baseAtual,
      baseDestino: viagem.baseDestino,
      statusEventId: viagem.statusEventId || '',
      reportedAt: new Date().toISOString()
    });

    log(`✅ Report ${viagem.protocolo} enviado (${viagem.cavalo}; ${viagem.statusReport}).`);

    for (const evidencia of evidencias) {
      if (limiteInicioEnvio instanceof Date && Date.now() >= limiteInicioEnvio.getTime()) {
        log(`⏰ ${viagem.protocolo}: primeira fotografia não será iniciada após 15h05.`);
        limparArquivoEvidencia(evidencia);
        continue;
      }
      const evidenceKey = evidencia.evidenceId || evidencia.eventId;

      // DEDUPLICAÇÃO FORTE:
      // Reserva a evidência ANTES de tocar no WhatsApp. Isso é deliberadamente
      // conservador: se o WhatsApp enviar a foto mas a automação não conseguir
      // confirmar visualmente a nova bolha (ou o processo for interrompido), o
      // mesmo ID não será tentado novamente no próximo ciclo/restart.
      const reservarEvidencia=()=>state.markEvidenceSent(evidenceKey, {
        eventId: evidencia.eventId || '',
        protocolo: viagem.protocolo,
        placa: viagem.cavalo,
        statusEventId: viagem.statusEventId || '',
        statusOrigem: viagem.statusOrigem,
        deliveryStatus: 'attempted',
        attemptedAt: new Date().toISOString()
      });

      try {
        const fotoEnviada=await withWhatsappLock(whatsappPage, async () => {
          if(limiteInicioEnvio instanceof Date && Date.now()>=limiteInicioEnvio.getTime())return false;
          await enviarImagem(
          whatsappPage,
          config.whatsapp.grupoMeli,
          evidencia.filePath,
          evidencia.legenda,
          config,
          log,
          {deadline:limiteInicioEnvio,timeoutMs:config.whatsapp?.timeoutOperacaoMs||60000,onBeforeSend:reservarEvidencia}
        );return true;});
        if(!fotoEnviada){log(`⏰ ${viagem.protocolo}: fotografia não iniciada após o prazo.`);continue;}
        state.markEvidenceSent(evidenceKey, {
          eventId: evidencia.eventId || '',
          protocolo: viagem.protocolo,
          placa: viagem.cavalo,
          statusEventId: viagem.statusEventId || '',
          statusOrigem: viagem.statusOrigem,
          deliveryStatus: 'confirmed',
          confirmedAt: new Date().toISOString()
        });
        state.setTripState(viagem.protocolo, viagem.cavalo, {
          lastEvidenceEventId: evidencia.eventId,
          lastEvidenceSentAt: new Date().toISOString()
        });
        log(`✅ Evidência ${evidenceKey} enviada e marcada como consumida no report ${viagem.protocolo}.`);
      } catch (e) {
        const msg = `${viagem.protocolo}: o envio/confirmacao da evidência ficou inconclusivo: ${e.message || e}`;
        state.addError(cycleId, msg);
        log(`⚠️ ${msg}`);
        log(`🛡️ Evidência ${evidenceKey} já foi reservada no estado persistente e NÃO será repetida automaticamente.`);
      } finally {
        limparArquivoEvidencia(evidencia);
      }
    }

    return true;
  } catch (e) {
    if(e.code==='WHATSAPP_SEND_UNCERTAIN')state.finishReportDelivery?.(cycleId,viagem.protocolo,'uncertain',String(e.message||e));
    else if(e.code==='WHATSAPP_PRE_SEND')state.finishReportDelivery?.(cycleId,viagem.protocolo,'pre_send_failed',String(e.message||e));
    for (const evidencia of evidencias) limparArquivoEvidencia(evidencia);
    const msg = `${viagem.protocolo}: ${e.message || e}`;
    state.addError(cycleId, msg);
    log(`❌ Falha no report ${viagem.protocolo}: ${e.message || e}`);
    return false;
  }
}

async function executarCiclo({
  trackingPage,
  whatsappPage,
  mapsPage,
  config,
  state,
  cycleId,
  log,
  deadline,
  teste = false,
  timing = null,
  protocolosAlvo = null,
  avisarInicio = true
}) {
  log(`======= INÍCIO DO CICLO ${cycleId} =======`);

  let { viagens, ignoradas } = await carregarMonitoraveis({ config, state, log });
  if (protocolosAlvo) {
    const permitidos = new Set(protocolosAlvo.map(p=>String(p).trim()));
    viagens=viagens.filter(v=>permitidos.has(v.protocolo));
    ignoradas=ignoradas.filter(v=>permitidos.has(v.protocolo));
  }
  const protocolosIniciais = new Set(viagens.map(v => v.protocolo));
  const viagemAtual = new Map(viagens.map(v => [v.protocolo, v]));
  const encerradosSemReport = new Set();
  const posicoesCiclo = new Map();
  const brkPendentes = new Set();
  const revisarAntesDaBrk = new Map();
  const trackingAusentes = new Set();
  const inicioCicloMs = Date.now();
  const modoPosicao = modoLocalizacao(config);
  let acaoIntermediariaFeita = false;

  const executarAcaoIntermediariaSeVencida = async () => {
    if (acaoIntermediariaFeita || !(timing?.actionAt instanceof Date) || typeof timing.onAction !== 'function') return;
    if (Date.now() < timing.actionAt.getTime()) return;
    acaoIntermediariaFeita = true;
    try { await timing.onAction(); }
    catch (e) {
      state.addError(cycleId, `AÇÃO INTERMEDIÁRIA: ${e.message || e}`);
      log(`⚠️ Falha na ação intermediária do ciclo: ${e.message || e}`);
    }
  };

  const salvarEtapas=()=>{for (const viagem of viagens) {
    if (viagem.etapaDestino) {
      state.setRouteStage(viagem.protocolo, viagem.cavalo, viagem.etapaDestino, {
        statusOrigem: viagem.statusOrigem,
        statusReport: viagem.statusReport,
        statusEventId: viagem.statusEventId || ''
      });
    }
  }};
  if(state.batch)state.batch(salvarEtapas);else salvarEtapas();

  log(`Rotas operacionais para report: ${viagens.length}. Ignoradas: ${ignoradas.length}.`);
  for (const i of ignoradas) log(`ℹ️ ${i.protocolo || '?'} (${i.status || '?'}): ${i.motivo}.`);

  const exigeTracking = viagens.some(v => precisaTracking(v, state));
  if (viagens.length && avisarInicio) {
    await withWhatsappLock(whatsappPage, () => enviarMensagem(
      whatsappPage,
      config.whatsapp.grupoMeli,
      avisoGerando({ teste, consultandoTracking: exigeTracking }),
      config,
      log
    ));
  }

  const maxTentativasReport = Math.max(1, Number(config.reports?.maxTentativasPorCiclo || 3));
  const intervaloRetryReportMs = Math.max(1000, Number(config.reports?.intervaloRetryMs || 3000));

  let ultimaValidacaoMs=Date.now();
  const intervaloValidacao=Math.max(0,Number(config.reports?.intervaloRevalidacaoStatusMs??5000));
  const atualizarStatus = async () => {
    if(Date.now()-ultimaValidacaoMs<intervaloValidacao)return;
    ultimaValidacaoMs=Date.now();
    try {
      const atual = await carregarMonitoraveis({ config, state, log, silent: true });
      const novo = new Map(atual.viagens.map(v => [v.protocolo, v]));

      const aplicar=()=>{for (const protocolo of protocolosIniciais) {
        if (state.reportWasSent(cycleId, protocolo) || encerradosSemReport.has(protocolo)) continue;
        const anterior = viagemAtual.get(protocolo);
        const v = novo.get(protocolo);
        if (!v) {
          encerradosSemReport.add(protocolo);
          log(`ℹ️ ${protocolo} deixou os status operacionais durante o ciclo; o report antigo foi cancelado.`);
          continue;
        }
        viagemAtual.set(protocolo, v);
        if (v.etapaDestino) {
          state.setRouteStage(v.protocolo, v.cavalo, v.etapaDestino, {
            statusOrigem: v.statusOrigem,
            statusReport: v.statusReport,
            statusEventId: v.statusEventId || ''
          });
        }
        const mudou = !anterior ||
          normalizarChave(anterior.statusOrigem) !== normalizarChave(v.statusOrigem) ||
          String(anterior.statusEventId || '') !== String(v.statusEventId || '');
        if (mudou) log(`🔄 Status atualizado durante o ciclo em ${protocolo}: ${anterior?.statusOrigem || '?'} → ${v.statusOrigem}.`);
      }};
      if(state.batch)state.batch(aplicar);else aplicar();
    } catch (e) {
      log(`⚠️ Não consegui revalidar os status: ${e.message || e}. Mantendo a última leitura válida.`);
    }
  };

  const obterPosicao = async viagem => {
    if (!precisaTracking(viagem, state)) {
      const pos = posicaoParaViagemSemTracking(viagem, state);
      if (viagem.fontePosicao === 'BASE' && pos) persistirPosicaoConhecida(viagem, pos, state);
      return pos;
    }

    const placa = normalizarPlaca(viagem.cavalo);
    if (posicoesCiclo.has(placa)) return posicoesCiclo.get(placa);

    const recuperarManual = async () => {
      const raw = obterPosicaoManual(config, placa, { minimoMs: inicioCicloMs - 5 * 60000, maxIdadeMin: 60 });
      if (!raw) return null;
      const posManual = await interpretarOrigem(mapsPage, raw, 'MANUAL', log);
      posicoesCiclo.set(placa, posManual);
      brkPendentes.delete(placa);
      revisarAntesDaBrk.delete(placa);
      log(`✍️ Posição manual aceita para ${placa}.`);
      return posManual;
    };

    if (modoPosicao === 'manual' || modoPosicao === 'brk' || brkPendentes.has(placa)) {
      const manual = await recuperarManual();
      if (manual) return manual;
      brkPendentes.add(placa);
      throw new Error(`Aguardando localização BRK/manual para ${placa}.`);
    }

    try {
      // No modo automático, se o Tracking estiver instável, a consulta não
      // deve consumir o horário de coleta inteiro antes do fallback à BRK.
      const configRapido = modoPosicao === 'auto' ? {
        ...config,
        tracking: {
          ...(config.tracking || {}),
          loginTimeoutMs: Math.min(15000, Number(config.tracking?.loginTimeoutMs || 90000)),
          navigationTimeoutMs: Math.min(12000, Number(config.tracking?.navigationTimeoutMs || 60000)),
          lookupTimeoutMs: Math.min(8000, Number(config.tracking?.lookupTimeoutMs || 18000)),
          maxTentativas: 1
        }
      } : config;
      const resultado = await buscarPosicaoTracking(trackingPage, placa, configRapido, log);
      const pos = prepararPosicaoTracking(resultado);
      if (!pos) throw new Error(`Tracking não retornou posição utilizável para ${placa}.`);
      posicoesCiclo.set(placa, pos);
      revisarAntesDaBrk.delete(placa);
      return pos;
    } catch (e) {
      if (modoPosicao === 'tracking') throw e;
      brkPendentes.add(placa);
      if (e.code === 'TRACKING_RATE_LIMIT') {
        revisarAntesDaBrk.set(placa, Date.now() + Math.max(0, Number(e.retryAfterMs) || 90000));
      } else {
        revisarAntesDaBrk.delete(placa);
      }
      if (e.code === 'TRACKING_NOT_FOUND') trackingAusentes.add(placa);
      log(`🔀 Tracking não forneceu posição para ${placa}; tentando localização manual e fallback BRK.`);
      const manual = await recuperarManual();
      if (manual) return manual;
      throw new Error(`Fallback BRK/manual aguardando ${placa} (Tracking: ${e.message || e}).`);
    }
  };

  const processarViagem = async protocolo => {
    if (state.reportWasSent(cycleId, protocolo) || encerradosSemReport.has(protocolo)) return true;
    if(state.reportDeliveryUncertain?.(cycleId,protocolo))return false;
    let viagem = viagemAtual.get(protocolo);
    if (!viagem) return false;

    let position;
    const placaSolicitada = normalizarPlaca(viagem.cavalo);
    try {
      position = await obterPosicao(viagem);
    } catch (e) {
      if (brkPendentes.has(placaSolicitada)) {
        log(`⏳ ${protocolo}: ${e.message || e}`);
      } else {
        log(`❌ ${protocolo}: falha ao obter posição: ${e.message || e}`);
        state.addError(cycleId, `${protocolo}: posição indisponível: ${e.message || e}`);
      }
      return false;
    }

    // A posição pode ter sido consultada enquanto o operador atualizava o status.
    // Revalida antes de gerar a rota e, se o veículo já estiver em uma base conhecida,
    // descarta a posição móvel e usa a base oficial.
    await atualizarStatus();
    viagem = viagemAtual.get(protocolo);
    if (!viagem || encerradosSemReport.has(protocolo)) return true;

    if (precisaTracking(viagem, state) && normalizarPlaca(viagem.cavalo) !== placaSolicitada) {
      log(`⚠️ ${protocolo}: cavalo mudou de ${placaSolicitada} para ${normalizarPlaca(viagem.cavalo)} durante a consulta. Posição anterior descartada.`);
      return false;
    }

    if (!precisaTracking(viagem, state)) {
      position = posicaoParaViagemSemTracking(viagem, state);
      if (viagem.fontePosicao === 'BASE' && position) persistirPosicaoConhecida(viagem, position, state);
    } else if (position) {
      persistirPosicaoConhecida(viagem, position, state);
    }

    return await enviarReportViagem({
      viagem,
      position,
      mapsPage,
      whatsappPage,
      config,
      state,
      cycleId,
      log,
      teste,
      limiteInicioEnvio: protocolosAlvo ? deadline : null
    });
  };

  // Primeiro envia as posições conhecidas (bases, cache, mesmo posto fiscal).
  const conhecidos = viagens.filter(v => !precisaTracking(v, state));
  const moveis = viagens.filter(v => precisaTracking(v, state));

  for (const v of conhecidos) {
    if (deadline && Date.now() >= deadline.getTime()) break;
    await processarViagem(v.protocolo);
  }

  // Depois consulta apenas os veículos que realmente precisam de localização externa.
  for (const v of moveis) {
    if (deadline && Date.now() >= deadline.getTime()) break;
    await processarViagem(v.protocolo);
  }

  // Quando o Tracking falha, somente as placas efetivamente pendentes entram
  // no pedido BRK; os reports com base/posição conhecida já foram enviados.
  if (brkPendentes.size && (modoPosicao === 'auto' || modoPosicao === 'brk' || modoPosicao === 'manual')) {
    log(`🔀 Fallback de localização ativado para: ${[...brkPendentes].join(', ')}.`);
    try {
      await monitorarFallback({
        whatsappPage, mapsPage, config, state, cycleId, log, deadline,
        pendentes: brkPendentes, inicioCicloMs, teste,
        ausenciaConfirmada:[...trackingAusentes],
        revisarAntesDaBrk: Object.fromEntries(revisarAntesDaBrk),
        // Falha técnica também exige a BRK: o Tracking pode continuar fora do
        // ar durante todo o ciclo, como ocorreu às 12h50.
        naoSolicitar:[],
        protocolosPorPlaca: Object.fromEntries([...brkPendentes].map(placa=>[
          placa,[...viagemAtual.values()].filter(v=>normalizarPlaca(v.cavalo)===placa).map(v=>v.protocolo)
        ])),
        onTick: executarAcaoIntermediariaSeVencida,
        // Quando o Tracking se recupera DURANTE a espera pela BRK, usa a
        // posição automaticamente (sem esperar outro ciclo de relatório).
        onTracking: modoPosicao === 'auto' ? async placa => {
          const cfg = {
            ...config,
            tracking: {
              ...(config.tracking || {}),
              loginTimeoutMs: Math.min(10000, Number(config.tracking?.loginTimeoutMs || 90000)),
              navigationTimeoutMs: Math.min(12000, Number(config.tracking?.navigationTimeoutMs || 60000)),
              lookupTimeoutMs: Math.min(6000, Number(config.tracking?.lookupTimeoutMs || 18000)),
              maxTentativas: 1
            }
          };
          const localizado = await buscarPosicaoTracking(trackingPage, placa, cfg, log);
          return prepararPosicaoTracking(localizado);
        } : null,
        onPosition: async (placa, pos) => {
          posicoesCiclo.set(placa, pos);
          brkPendentes.delete(placa);
          // A posição deve ser aproveitada por todas as viagens que compartilham
          // esse cavalo, sem solicitar a mesma placa mais de uma vez.
          for (const [protocolo, viagem] of viagemAtual) {
            if (normalizarPlaca(viagem.cavalo) !== placa) continue;
            if (encerradosSemReport.has(protocolo) || state.reportWasSent(cycleId, protocolo)) continue;
            await processarViagem(protocolo);
          }
        }
      });
    } catch (e) {
      log(`⚠️ Fallback BRK/manual encerrado com ressalva: ${e.message || e}.`);
      state.addError(cycleId, `BRK/manual: ${e.message || e}`);
    }
  }

  // Retry curto apenas quando a posição já foi obtida ou o Tracking é obrigatório.
  for (let tentativa = 2; tentativa <= maxTentativasReport; tentativa++) {
    const pendentes = [...protocolosIniciais].filter(p =>
      !state.reportWasSent(cycleId, p) &&
      !state.reportDeliveryUncertain?.(cycleId,p) &&
      !encerradosSemReport.has(p) &&
      state.getReportAttemptCount(cycleId, p) < maxTentativasReport
    );
    if (!pendentes.length) break;
    if (deadline && Date.now() >= deadline.getTime()) break;

    await esperar(intervaloRetryReportMs);
    await atualizarStatus();

    for (const protocolo of pendentes) {
      if (deadline && Date.now() >= deadline.getTime()) break;
      const v = viagemAtual.get(protocolo);
      if (!v) continue;
      if (brkPendentes.has(normalizarPlaca(v.cavalo)) && !posicoesCiclo.has(normalizarPlaca(v.cavalo))) continue;

      // Para veículo em andamento, se ainda não conseguimos nenhuma posição neste ciclo,
      // permite nova consulta. Se já temos, reaproveita a mesma posição no retry técnico.
      const placa = normalizarPlaca(v.cavalo);
      if (precisaTracking(v, state) && !posicoesCiclo.has(placa)) {
        log(`♻️ Nova tentativa de posição no Tracking para ${placa}.`);
      } else {
        log(`♻️ Retry do report ${protocolo} usando a posição já obtida neste ciclo.`);
      }
      await processarViagem(protocolo);
    }
  }

  // O checklist precisa acontecer às 15:00 inclusive DURANTE a espera da BRK.
  // Se não houve fila de localização, aguardamos a hora normalmente.
  if (!acaoIntermediariaFeita && timing?.actionAt instanceof Date && typeof timing.onAction === 'function') {
    const esperaMs = timing.actionAt.getTime() - Date.now();
    if (esperaMs > 0 && (!deadline || timing.actionAt.getTime() <= deadline.getTime())) {
      log(`⏳ Aguardando ${timing.actionLabel || 'ação programada'}.`);
      await esperar(esperaMs);
    }
    await executarAcaoIntermediariaSeVencida();
  }

  const faltantes = [...protocolosIniciais]
    .filter(p => !state.reportWasSent(cycleId, p) && !encerradosSemReport.has(p));

  if (faltantes.length) {
    const msg = `Report não confirmado no ciclo para: ${faltantes.join(', ')}`;
    state.addError(cycleId, msg);
    log(`⚠️ ${msg}`);
  }

  state.finishCycle(cycleId);
  const ciclo = state.ensureCycle(cycleId);
  const enviados = Object.keys(ciclo.reportsSent || {}).length;

  log(`======= FIM DO CICLO ${cycleId}: ${enviados}/${protocolosIniciais.size} report(s) =======`);
  return {
    total: protocolosIniciais.size,
    enviados,
    faltantes,
    reportsFalhos: faltantes
  };
}

module.exports = {
  executarCiclo,
  registrarEtapasExplicitas,
  postoPodeReusarPosicao,
  precisaTracking,
  precisaBrk,
  coordsMeta,
  origemConhecidaDaBase,
  posicaoParaViagemSemTracking
};
