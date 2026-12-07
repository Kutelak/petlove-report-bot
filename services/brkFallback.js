'use strict';
const { esperar, normalizarPlaca } = require('../lib/utils');
const { BrkParser } = require('../parsers/brkParser');
const { resolverCoordenadas } = require('./maps');
const { baselineGrupo, abrirGrupo, listarMensagensAtuais, lerMensagensGrupo, enviarMensagemComMencao, withWhatsappLock } = require('./whatsapp');
const { obterPosicaoManual, limparLinkMaps } = require('./manualPositions');
const { normalizarCoords, parseHorarioBrasil } = require('../lib/coordinates');

function modoLocalizacao(config) {
  const modo = String(config.brk?.modo || 'auto').trim().toLowerCase();
  return ['auto','brk','manual','tracking'].includes(modo) ? modo : 'auto';
}

function formatarPedido(placas, { repeticao = false, teste = false } = {}) {
  const p = [...new Set(placas.map(normalizarPlaca))].sort();
  const texto = repeticao ? 'Reforçando o pedido: ainda precisamos da posição atualizada das placas abaixo:'
    : 'Olá! Por favor, poderiam informar a localização atualizada das placas abaixo?';
  return `\n\n${teste ? '⚠️ TESTE DE AUTOMAÇÃO - FAVOR DESCONSIDERAR\n' : ''}${texto}\n${p.map(x=>`• ${x}`).join('\n')}\n\nPodem responder com a placa e o link do Google Maps (ou as coordenadas). Obrigado!`;
}

async function interpretarOrigem(mapsPage, raw, source, log) {
  // Links trazidos pelo grupo também passam pela mesma lista de hosts seguros.
  const entrada = raw.url ? {...raw, url:limparLinkMaps(raw.url)} : raw;
  const coords = normalizarCoords(entrada.coords) || normalizarCoords(await resolverCoordenadas(mapsPage, entrada, log));
  if (!coords) {
    throw new Error(`Não consegui validar as coordenadas de ${raw.placa}.`);
  }
  return {origem:coords,coords,source,raw:entrada};
}

// Não aceita mensagem com horário visivelmente anterior ao pedido, ainda que
// o WhatsApp carregue mensagens antigas depois de criar a baseline.
function horarioMensagemMs(pre) {
  const s = String(pre || '');
  const match = s.match(/\[\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*,\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*\]/);
  if (!match) return null;
  const ano = match[5].length === 2 ? `20${match[5]}` : match[5];
  return parseHorarioBrasil(`${match[3]}/${match[4]}/${ano} ${match[1]}:${match[2]}:00`);
}

async function monitorarFallback({
  whatsappPage, mapsPage, config, state, cycleId, log, deadline,
  pendentes, onPosition, onTick = async () => {}, onTracking = null,
  inicioCicloMs = Date.now(), teste = false,
  dependencias = {}, naoSolicitar = [], ausenciaConfirmada = [], protocolosPorPlaca = {},
  revisarAntesDaBrk = {}
}) {
  const modo = modoLocalizacao(config);
  const restantes = new Set([...pendentes].map(normalizarPlaca).filter(p=>/^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(p)));
  if (!restantes.size) return { recebidas: [], pendentes: [] };
  const recebidas = [];
  // Janela de dez minutos desde o início do fallback, limitada ao fim do ciclo.
  const esperaMs = Math.min(600000, Math.max(1000, Number(config.brk?.esperaMaximaMs || 600000)));
  const fimMs = Math.min(deadline instanceof Date ? deadline.getTime() : Infinity, Date.now() + esperaMs);
  const proibidas = new Set((naoSolicitar||[]).map(normalizarPlaca));
  const ausencia = new Set((ausenciaConfirmada||[]).map(normalizarPlaca));
  const margemBrkMs = Math.min(60000, Math.max(1000, (fimMs - Date.now()) / 3));
  const revisaoPendente = new Map(Object.entries(revisarAntesDaBrk || {})
    .map(([placa, ate]) => [normalizarPlaca(placa), Number(ate)])
    .filter(([placa, ate]) => restantes.has(placa) && Number.isFinite(ate) && ate < fimMs - margemBrkMs));
  if (revisaoPendente.size) {
    log(`⏳ Tracking HTTP 429: aguardando uma reconsulta antes de pedir à BRK por ${[...revisaoPendente.keys()].join(', ')}.`);
  }
  const dia = String(cycleId||'').slice(0,10);
  const intervalo = Math.max(1000, Number(config.brk?.intervaloLeituraMs || 5000));
  const solicitar = dependencias.solicitar || enviarMensagemComMencao;
  const abrir = dependencias.abrir || abrirGrupo;
  const ler = dependencias.ler || listarMensagensAtuais;
  const baselineFn = dependencias.baseline || baselineGrupo;
  const resolver = dependencias.resolver || interpretarOrigem;
  const lerManual = dependencias.lerManual || obterPosicaoManual;
  const pausa = dependencias.pausa || esperar;
  let vistos = new Set();
  let retomandoPedido = false;
  const parser = new BrkParser([...restantes]);
  let ultimoEnvioMs = null;
  let envios = 0;
  const pedidosTentados = new Set();
  let grupoDisponivel = modo !== 'manual' && modo !== 'tracking' &&
    [...restantes].some(placa=>!proibidas.has(placa));
  // Reconsulta a fonte principal periodicamente enquanto aguardamos a BRK.
  // Não dispara pedidos extras, nem cancela os pedidos já encaminhados.
  const intervaloTrackingMs = Math.max(Number(dependencias.minIntervaloTrackingMs || 60000), Number(config.brk?.intervaloRevisaoTrackingMs || 120000));
  let proximaRevisaoTrackingMs = Math.min(Date.now() + intervaloTrackingMs, ...revisaoPendente.values());

  async function receberPosicao(placa, pos, origem) {
    if (!restantes.has(placa)) return;
    await onPosition(placa, pos);
    // Não recoloca a placa na fila se o report falhar: o retry técnico
    // reutiliza a posição já obtida sem disparar uma nova consulta.
    restantes.delete(placa);
    recebidas.push({placa, source:origem});
    log(`📍 ${placa}: localização recebida por ${origem}.`);
  }

  async function receber(placa, raw, origem) {
    if (!restantes.has(placa)) return;
    try {
      const pos = await resolver(mapsPage, raw, origem, log);
      await receberPosicao(placa, pos, origem);
    } catch(e) {
      log(`⚠️ ${placa}: localização recebida, mas não pôde ser utilizada: ${e.message || e}`);
    }
  }

  async function verificarTrackingRestabelecido() {
    if (modo !== 'auto' || typeof onTracking !== 'function' || !restantes.size) return;
    if (Date.now() < proximaRevisaoTrackingMs) return;
    // Agenda antes das consultas para evitar rajadas quando o site está lento.
    proximaRevisaoTrackingMs = Date.now() + intervaloTrackingMs;
    log(`🔄 Revalidando o Losung Tracking para ${restantes.size} placa(s) pendente(s).`);
    for (const placa of [...restantes]) {
      if (Date.now() >= fimMs) break;
      if (revisaoPendente.has(placa) && Date.now() < revisaoPendente.get(placa)) continue;
      await onTick();
      try {
        const pos = await onTracking(placa);
        if (pos?.coords) await receberPosicao(placa, pos, 'TRACKING');
      } catch (e) {
        log(`ℹ️ Tracking segue indisponível para ${placa}: ${e.message || e}`);
      } finally {
        // Após uma tentativa real de recuperação, a BRK pode ser acionada.
        revisaoPendente.delete(placa);
      }
    }
    if (revisaoPendente.size) {
      proximaRevisaoTrackingMs = Math.min(proximaRevisaoTrackingMs, ...revisaoPendente.values());
    }
  }

  async function verificarManuais() {
    for (const placa of [...restantes]) {
      try {
        const raw = lerManual(config, placa, { minimoMs: inicioCicloMs - 5*60000, maxIdadeMin: 60 });
        if (raw) await receber(placa, raw, 'MANUAL');
      } catch(e) { log(`⚠️ Leitura manual ${placa}: ${e.message || e}`); }
    }
  }

  async function pedirReforco(repeticao = false) {
    if (!restantes.size || !grupoDisponivel) return;
    // Um pedido por placa/viagem/dia quando a placa não aparece na frota.
    // Falhas técnicas também entram no pedido inicial, sem duplicá-lo.
    const placas = [...restantes].filter(placa => {
      if (proibidas.has(placa)) return false;
      if (revisaoPendente.has(placa) || pedidosTentados.has(placa)) return false;
      if (state.wasBrkRequestReserved?.(cycleId, placa)) return false;
      if (!ausencia.has(placa)) return true;
      const protocolos = protocolosPorPlaca[placa] || [placa];
      return protocolos.some(p => !state.wasBrkAbsenceRequested(dia, p, placa));
    });
    if (!placas.length) return;
    placas.forEach(placa => pedidosTentados.add(placa));
    let reservado = false;
    const reservar = () => {
      if (reservado) return;
      if (typeof state.reserveBrkRequest === 'function') {
        state.reserveBrkRequest(cycleId, placas, { protocolosPorPlaca, ausenciaConfirmada: [...ausencia], dia });
      } else {
        // Compatibilidade dos testes antigos. A produção usa a reserva durável.
        for (const placa of placas) {
          if (ausencia.has(placa)) {
            for (const p of protocolosPorPlaca[placa] || [placa]) state.markBrkAbsenceRequested(dia, p, placa);
          }
        }
        state.addRequest(cycleId, placas);
      }
      reservado = true;
      envios++;
      ultimoEnvioMs = Date.now();
    };
    try {
      await withWhatsappLock(whatsappPage, () => solicitar(whatsappPage, config.whatsapp.grupoBrk, {
        antes: '', nome: config.whatsapp.contatoBrkMencao,
        depois: formatarPedido(placas,{repeticao,teste})
      }, config, log, { deadline: new Date(fimMs), onBeforeSend: reservar }));
      // Adaptadores simulados antigos não têm callback, mas um retorno normal
      // deles equivale a envio confirmado. O adaptador real reserva antes do clique.
      if (!reservado) reservar();
      state.finishBrkRequest?.(cycleId, placas, { status: 'confirmed' });
      log(`📨 BRK: ${repeticao?'reforço':'pedido'} de ${placas.length} placa(s) encaminhado.`);
    } catch(e) {
      const incerto = e.code === 'WHATSAPP_SEND_UNCERTAIN' || (reservado && e.code !== 'WHATSAPP_PRE_SEND');
      if (incerto) {
        if (!reservado) reservar();
        state.finishBrkRequest?.(cycleId, placas, { status: 'uncertain', detail: String(e.message || e) });
        log(`⚠️ Pedido BRK inconclusivo: ${e.message || e}. Reserva preservada; sem reenvio automático.`);
      } else {
        state.finishBrkRequest?.(cycleId, placas, { status: 'pre_send_failed', detail: String(e.message || e) });
        log(`⚠️ Pedido BRK não chegou à etapa de envio: ${e.message || e}. Próximo ciclo poderá tentar novamente.`);
      }
    }
  }

  await verificarManuais();
  if (!restantes.size) return {recebidas,pendentes:[]};
  if (Date.now() >= fimMs) {
    log('⚠️ A janela deste ciclo terminou antes de solicitar à BRK.');
    await onTick();
    return {recebidas,pendentes:[...restantes]};
  }

  if (grupoDisponivel) {
    try {
      const reservas = [...restantes].map(placa => state.getBrkRequest?.(cycleId, placa))
        .filter(item => item && ['attempted','confirmed','uncertain'].includes(item.status));
      retomandoPedido = reservas.length > 0;
      if (retomandoPedido) {
        const horarios = reservas.map(item => Date.parse(item.attemptedAt || item.at)).filter(Number.isFinite);
        ultimoEnvioMs = horarios.length ? Math.min(...horarios) : inicioCicloMs;
        // As respostas podem ter chegado entre a reserva e o reinício. Elas
        // serão filtradas pelo horário do pedido, em vez de virarem baseline.
        vistos = new Set();
        log('♻️ BRK: retomando solicitação reservada; conferindo respostas posteriores ao pedido.');
      } else {
        vistos = await withWhatsappLock(whatsappPage, () => baselineFn(whatsappPage, config.whatsapp.grupoBrk, config, log, { deadline: new Date(fimMs) }));
      }
      await pedirReforco(false);
      if (!envios) log('ℹ️ BRK: nenhuma nova solicitação necessária (já solicitada neste expediente ou Tracking em recuperação).');
    } catch(e) {
      grupoDisponivel = false;
      log(`⚠️ Grupo BRK indisponível: ${e.message || e}. O robô continuará aceitando posições manuais.`);
    }
  } else if (modo === 'manual') {
    log('✍️ Modo de localização manual: aguardando as posições informadas pelo operador.');
  }

  while (restantes.size && Date.now() < fimMs) {
    await onTick();
    await verificarManuais();
    if (!restantes.size) break;
    await verificarTrackingRestabelecido();
    if (!restantes.size) break;
    if (grupoDisponivel) await pedirReforco(false);
    if (grupoDisponivel && (envios > 0 || retomandoPedido)) {
      try {
        // A abertura do chat e a leitura devem ser ATÔMICAS: o monitor Fiscal
        // pode enviar avisos no mesmo WhatsApp enquanto aguardamos a BRK.
        const atuais = (dependencias.abrir || dependencias.ler)
          ? await (async () => {
              await abrir(whatsappPage, config.whatsapp.grupoBrk, config, log);
              return ler(whatsappPage);
            })()
          : await lerMensagensGrupo(whatsappPage, config.whatsapp.grupoBrk, config, log, { deadline: new Date(fimMs) });
        for (const msg of atuais) {
          if (!msg.dataId || vistos.has(msg.dataId)) continue;
          vistos.add(msg.dataId);
          if (msg.direcao === 'out' || !String(msg.texto || '').trim()) continue;
          const msgMs = horarioMensagemMs(msg.pre);
          if (retomandoPedido && msgMs == null) continue;
          if (ultimoEnvioMs && msgMs != null && msgMs < ultimoEnvioMs - 2*60000) continue;
          const achadas = parser.consumir(msg);
          for (const raw of achadas) {
            if (restantes.has(raw.placa)) await receber(raw.placa, raw, 'BRK');
          }
        }
      } catch(e) {
        log(`⚠️ BRK: falha temporária na leitura: ${e.message || e}.`);
      }
    }
    // Não reenvia pedidos durante a espera. O Tracking e a entrada manual
    // continuam sendo consultados; posições da BRK podem chegar a qualquer momento.
    if (!restantes.size) break;
    const proximaAcaoMs = fimMs;
    const espera = Math.max(0, Math.min(intervalo, proximaAcaoMs - Date.now()));
    if (espera > 0) await pausa(espera);
    else await pausa(Math.min(1000, intervalo));
  }
  await onTick();
  if (restantes.size) log(`⚠️ Sem posição atualizada até o fim do ciclo: ${[...restantes].join(', ')}.`);
  return {recebidas, pendentes:[...restantes]};
}

module.exports = { modoLocalizacao, formatarPedido, interpretarOrigem, horarioMensagemMs, monitorarFallback };
