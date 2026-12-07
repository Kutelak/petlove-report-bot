const { chromium } = require('playwright');
const { isContinuous } = require('./lib/operation');
const { runContinuousAgenda } = require('./services/continuousAgenda');
const config = require('./config');
const { criarLogger, esperar, parseHHMM, cicloId, diaPermitido } = require('./lib/utils');
const { StateStore } = require('./lib/state');
const { buscarViagens, selecionarViagensAtivas } = require('./services/petlove');
const { esperarWhatsApp, enviarMensagem, enviarMensagemComMencao, withWhatsappLock } = require('./services/whatsapp');
const { executarCiclo } = require('./services/cycle');
const { buscarEvidenciasParaViagem, limparArquivoEvidencia } = require('./services/evidence');
const { aguardarAcessoTracking, buscarPosicaoTracking } = require('./services/tracking');
const { executarColetaMeli, cfgMeli } = require('./services/meli');
const { executarChecklistFimTurno } = require('./services/checklist');
const { FiscalAlertMonitor } = require('./services/fiscalAlerts');
const { ManualReportMonitor } = require('./services/manualReportMonitor');
const { RobotPollCoordinator } = require('./services/robotPoll');
const { ShadowMonitor } = require('./services/shadowMonitor');
const { ShadowReviewServer } = require('./services/shadowReview');
const { generateHandoffDraft } = require('./services/handoffDraft');

const log = criarLogger(config.arquivos.logsDir);
const state = new StateStore(config.arquivos.estado, {
  reterCiclosDias: config.persistencia?.reterCiclosDias || 21
});

if (state.getLoadWarning && state.getLoadWarning()) {
  log(state.getLoadWarning());
}

const TESTE_WHATSAPP = process.argv.includes('--teste-whatsapp');
const TESTE_API = process.argv.includes('--teste-api');
const TESTE_MENCAO = process.argv.includes('--teste-mencao');
const TESTE_CICLO = process.argv.includes('--teste-ciclo');
const FORCAR_ATUALIZACAO = process.argv.includes('--att');
const FORCAR_CHECKLIST = process.argv.includes('--checklist');
const TESTE_TRACKING = process.argv.includes('--teste-tracking');
const TESTE_MELI = process.argv.includes('--teste-meli');
const SKIP_EVIDENCE = process.argv.includes('--skip-evidence');
// Modos temporários por linha de comando, sem alterar o config.js de produção.
if (process.argv.includes('--brk')) config.brk.modo = 'brk';
if (process.argv.includes('--manual')) config.brk.modo = 'manual';
if (process.argv.includes('--tracking-only')) config.brk.modo = 'tracking';

function proximoEvento(agora = new Date()) {
  const toleranciaMs = 5 * 60 * 1000;

  for (const label of config.horarios) {
    const d = parseHHMM(label, agora);
    const delta = d.getTime() - agora.getTime();
    if (delta >= -toleranciaMs) return { label, date: d };
  }

  // Recuperação do último ciclo: se o robô for reiniciado depois da tolerância
  // normal das 14:50, mas ainda dentro da janela técnica até 15:35, ele retoma
  // o ciclo final em vez de encerrar silenciosamente.
  if (config.fimTurno?.ciclo && config.fimTurno?.encerrarAte) {
    const inicio = parseHHMM(config.fimTurno.ciclo, agora);
    const fim = parseHHMM(config.fimTurno.encerrarAte, agora);
    if (agora >= inicio && agora < fim) {
      return { label: config.fimTurno.ciclo, date: inicio, recuperacaoFimTurno: true };
    }
  }

  return null;
}

function eventoSeguinte(label, baseDate) {
  const idx = config.horarios.indexOf(label);
  if (idx >= 0 && idx < config.horarios.length - 1) {
    return parseHHMM(config.horarios[idx + 1], baseDate);
  }
  return null;
}

async function testarApi() {
  const dados = await buscarViagens(null, config, log);
  const s = selecionarViagensAtivas(dados, {
    obterEtapaAnterior: raw => state.getRouteStage(raw.travelId, raw.cavalo)
  });

  console.log('\nVIAGENS ATIVAS QUE O ROBÔ REPORTARIA AGORA:\n');

  if (!s.viagens.length) console.log('(nenhuma)');

  for (const v of s.viagens) {
    console.log(
      `${v.protocolo} | ${v.statusOrigem} | ${v.cavalo} | ` +
      `status: ${v.statusReport} | próxima base: ${v.baseDestino || '(destino final)'} | ${v.enderecoDestino || ''}`
    );
  }

  if (s.ignoradas.length) {
    console.log('\nATIVAS OPERACIONAIS SEM REPORT DE POSIÇÃO NESTE MOMENTO:\n');
    for (const i of s.ignoradas) {
      console.log(`${i.protocolo} | ${i.status} | ${i.motivo}`);
    }
  }

  return s;
}

async function enviarChecklist({
  context,
  whatsappPage,
  manual = false
}) {
  if (!config.checklist || config.checklist.ativo === false) {
    log('Check list está desativado na configuração.');
    return false;
  }

  const agora = new Date();
  const hh = String(agora.getHours()).padStart(2, '0');
  const mm = String(agora.getMinutes()).padStart(2, '0');
  const ss = String(agora.getSeconds()).padStart(2, '0');

  const id = manual
    ? cicloId(agora, `CHECKLIST_FORCADO_${hh}:${mm}:${ss}`)
    : cicloId(agora, 'CHECKLIST_APOS_1450');

  if (!manual && state.cycleFinished(id)) {
    log(`Check list ${id} já foi enviado; não será repetido.`);
    return true;
  }

  try {
    await withWhatsappLock(whatsappPage, () => executarChecklistFimTurno({
      browserContext: context,
      whatsappPage,
      config,
      state,
      log
    }));

    state.finishCycle(id);

    if (manual) {
      log('✅ Check list forçado enviado com sucesso.');
    } else {
      log('✅ Check list de passagem de turno enviado após a conclusão do ciclo das 14:50.');
    }

    return true;
  } catch (e) {
    state.addError(id, `CHECK LIST: ${e.message || e}`);
    log(`❌ Falha ao enviar check list de passagem de turno: ${e.message || e}`);
    return false;
  }
}

function ultimoCicloDoDia(agora = new Date()) {
  const label = config.horarios[config.horarios.length - 1];
  const date = parseHHMM(label, agora);
  return {
    label,
    date,
    id: cicloId(date, label)
  };
}

function criarTimingFimTurno(baseDate, onChecklist) {
  if (!config.fimTurno) return null;

  return {
    actionAt: parseHHMM(config.fimTurno.checklist || '15:00', baseDate),
    graceUntil: parseHHMM(config.fimTurno.encerrarAte || '15:35', baseDate),
    actionLabel: `Checklist das ${config.fimTurno.checklist || '15:00'}`,
    onAction: onChecklist
  };
}


function meliCycleId(date = new Date()) {
  return cicloId(date, 'MELI_SNAPSHOT_1200');
}

async function executarMeliSeguro(meliPage, manual = false) {
  const id = meliCycleId(new Date());
  if (!manual && state.cycleFinished(id)) {
    log('MELI: snapshot de hoje já foi coletado; não será repetido.');
    return true;
  }
  try {
    log(manual ? '🧪 MELI: iniciando coleta manual de teste.' : '🕛 MELI: iniciando coleta diária das 12:00.');
    await executarColetaMeli({ page: meliPage, config, log });
    state.finishCycle(id);
    return true;
  } catch (e) {
    state.addError(id, `MELI: ${e.message || e}`);
    log(`❌ MELI: falha na coleta: ${e.message || e}`);
    return false;
  }
}

function agendarColetaMeli(meliPage) {
  const cfg = cfgMeli(config);
  if (!cfg.url || config?.meli?.ativo === false) {
    log('ℹ️ Coleta MELI automática não configurada/ativada.');
    return null;
  }
  const agora = new Date();
  const alvo = parseHHMM(cfg.horario || '12:00', agora);
  const id = meliCycleId(agora);
  if (state.cycleFinished(id)) {
    log('MELI: coleta de hoje já consta como concluída.');
    return null;
  }
  let delay = alvo.getTime() - agora.getTime();
  if (delay < 0) delay = 5000;
  log(delay <= 5000 ? 'MELI: coleta das 12:00 ainda não ocorreu; será recuperada em instantes.' : `MELI: coleta diária agendada para ${cfg.horario || '12:00'}.`);
  return setTimeout(() => {
    executarMeliSeguro(meliPage, false).catch(e => log(`❌ MELI: erro inesperado na coleta agendada: ${e.message || e}`));
  }, Math.max(1000, delay));
}



async function marcarEvidenciasAtuaisComoConsumidas() {
  const idx = process.argv.indexOf('--skip-evidence');
  const protocolo = idx >= 0 ? String(process.argv[idx + 1] || '').trim().toUpperCase() : '';
  if (!protocolo || protocolo.startsWith('--')) {
    throw new Error('Informe o protocolo. Exemplo: npm run skip:evidence -- PETL121');
  }

  const dados = await buscarViagens(null, config, log, { silent: true });
  const selecao = selecionarViagensAtivas(dados, {
    obterEtapaAnterior: raw => state.getRouteStage(raw.travelId, raw.cavalo)
  });
  const viagem = selecao.viagens.find(v => String(v.protocolo || '').trim().toUpperCase() === protocolo);
  if (!viagem) {
    throw new Error(`${protocolo} não foi encontrada entre as viagens reportáveis atuais.`);
  }

  const evidencias = await buscarEvidenciasParaViagem({ viagem, config, state, log });
  if (!evidencias.length) {
    log(`ℹ️ ${protocolo}: nenhuma evidência pendente encontrada para marcar.`);
    return;
  }

  for (const evidencia of evidencias) {
    const evidenceKey = evidencia.evidenceId || evidencia.eventId;
    state.markEvidenceSent(evidenceKey, {
      eventId: evidencia.eventId || '',
      protocolo: viagem.protocolo,
      placa: viagem.cavalo,
      statusEventId: viagem.statusEventId || '',
      statusOrigem: viagem.statusOrigem,
      deliveryStatus: 'manual-skip',
      manualSkipAt: new Date().toISOString(),
      reason: 'dedupe-recovery'
    });
    limparArquivoEvidencia(evidencia);
    log(`🛡️ ${protocolo}: evidência ${evidenceKey} marcada como consumida SEM envio ao WhatsApp.`);
  }

  log(`✅ ${protocolo}: ${evidencias.length} evidência(s) atual(is) protegida(s) contra reenvio.`);
}

async function main() {
  log('==============================================');
  log(' PETLOVE REPORT BOT - PRODUÇÃO v2.1.0');
  log('==============================================');

  if (TESTE_API) {
    await testarApi();
    return;
  }

  if (SKIP_EVIDENCE) {
    await marcarEvidenciasAtuaisComoConsumidas();
    return;
  }

  // Nos modos de produção/ciclo, valida a API antes de abrir o navegador.
  if (!TESTE_WHATSAPP && !TESTE_MENCAO && !TESTE_TRACKING && !TESTE_MELI) {
    await buscarViagens(null, config, log);
    log('✅ Fonte de dados Web App validada. Nenhum login Google é necessário no robô.');
  }

  const context = await chromium.launchPersistentContext(
    config.navegador.perfilDir,
    {
      headless: config.navegador.headless,
      viewport: null,
      args: ['--start-maximized']
    }
  );

  let fiscalMonitor = null;
  let manualReportMonitor = null;
  let shadowMonitor = null;
  let shadowReview = null;
  let meliTimer = null;
  const handoffTimers = [];
  let cycleBusy = false;
  const executarCicloExclusivo = async (params) => {
    while(cycleBusy) await esperar(500);
    cycleBusy=true;
    try {return await executarCiclo(params);}
    finally {cycleBusy=false;}
  };
  try {
    const pages = context.pages();
    const whatsappPage = pages[0] || await context.newPage();
    const mapsPage = await context.newPage();
    const trackingPage = await context.newPage();
    const meliPage = await context.newPage();

    if (TESTE_TRACKING) {
      await aguardarAcessoTracking(trackingPage, config, log);
      const idx = process.argv.indexOf('--teste-tracking');
      const placa = idx >= 0 ? String(process.argv[idx + 1] || '').trim() : '';
      if (!placa || placa.startsWith('--')) {
        throw new Error('Informe a placa no teste. Exemplo: npm run test:tracking -- ABC1D23');
      }
      const pos = await buscarPosicaoTracking(trackingPage, placa, config, log);
      console.log('\nPOSIÇÃO ENCONTRADA NO LOSUNG TRACKING:\n');
      console.log(`${pos.placa} | ${pos.coords.lat},${pos.coords.lng} | ${pos.horarioPosicao || 'horário não informado'} | ${pos.posicao || ''}`);
      return;
    }

    if (TESTE_MELI) {
      const ok = await executarMeliSeguro(meliPage, true);
      if (!ok) throw new Error('Teste MELI não concluiu a coleta. Veja o log acima.');
      log('✅ Teste MELI concluído sem envio de mensagens ao WhatsApp.');
      return;
    }

    await whatsappPage.goto(
      config.urls.whatsapp,
      { waitUntil: 'domcontentloaded', timeout: 60000 }
    ).catch(e => log(`WhatsApp abriu com ressalva: ${e.message}`));

    await mapsPage.goto(
      config.urls.googleMaps,
      { waitUntil: 'domcontentloaded', timeout: 60000 }
    ).catch(e => log(`Google Maps abriu com ressalva: ${e.message}`));

    // Não bloqueie a inicialização quando o Tracking estiver fora do ar:
    // no modo auto, a tentativa rápida será feita por veículo durante o ciclo.
    // No modo BRK/manual não é necessário abrir a página de Tracking.
    log(`🔀 Modo de localização: ${config.brk?.modo || 'auto'} (auto=Tracking→BRK/manual, brk=BRK/manual, manual=manual).`);
    await esperarWhatsApp(whatsappPage, config, log);

    if(!isContinuous(config)&&!TESTE_WHATSAPP&&!TESTE_MENCAO&&!TESTE_CICLO)meliTimer = agendarColetaMeli(meliPage);

    if (TESTE_WHATSAPP) {
      await enviarMensagem(
        whatsappPage,
        config.whatsapp.grupoMeli,
        '⚠️ TESTE DE AUTOMAÇÃO - FAVOR DESCONSIDERAR\n\nTeste do PetLove Report Bot: grupo localizado, caixa de mensagem preenchida e botão Enviar acionado com confirmação da interface.',
        config,
        log
      );
      log('✅ Teste de envio do WhatsApp concluído.');
      return;
    }

    if (TESTE_MENCAO) {
      await enviarMensagemComMencao(
        whatsappPage,
        config.whatsapp.grupoBrk,
        {
          antes: '',
          nome: config.whatsapp.contatoBrkMencao,
          depois: '\n\n⚠️ TESTE DE AUTOMAÇÃO - FAVOR DESCONSIDERAR\nTeste de menção real do PetLove Report Bot. Favor desconsiderar.'
        },
        config,
        log
      );
      log('✅ Teste de menção do WhatsApp concluído.');
      return;
    }

    if (TESTE_CICLO) {
      const agora = new Date();
      const id = cicloId(
        agora,
        `TESTE_${String(agora.getHours()).padStart(2, '0')}:${String(agora.getMinutes()).padStart(2, '0')}`
      );
      const deadline = new Date(Date.now() + 45 * 60 * 1000);

      await executarCicloExclusivo({
        trackingPage,
        whatsappPage,
        mapsPage,
        config,
        state,
        cycleId: id,
        log,
        deadline,
        teste: true
      });
      return;
    }

    // Observação dos eventos fiscais é INDEPENDENTE dos ciclos de localização.
    // Não é iniciada nos modos de teste, somente na produção habitual.
    const poll = new RobotPollCoordinator({config,state,log,isBusy:()=>cycleBusy});
    fiscalMonitor = new FiscalAlertMonitor({config,state,whatsappPage,trackingPage,isBusy:()=>cycleBusy,log,
      deps:{list:(cfg,args,logger)=>poll.fiscal(cfg,args,logger)}});
    fiscalMonitor.start();
    manualReportMonitor = new ManualReportMonitor({
      config,state,trackingPage,whatsappPage,mapsPage,log,
      isBusy:()=>cycleBusy,execute:executarCicloExclusivo,
      deps:{ping:(cfg,args,logger)=>poll.heartbeat(cfg,args,logger),
        claim:(cfg,logger)=>poll.claim(cfg,logger),done:job=>poll.jobDone(job)}
    });
    manualReportMonitor.start();
    shadowMonitor = new ShadowMonitor({ config, whatsappPage, state, log, isBusy: () => cycleBusy,
      notify: texto => enviarMensagem(whatsappPage, config.shadow.contatoAvisos, texto, config, log) });
    shadowMonitor.start();
    shadowReview = new ShadowReviewServer({ config, dir: shadowMonitor.dir, log });
    await shadowReview.start();

    // Rascunho local antes do fim do turno. Não usa o navegador nem altera
    // o checklist que será enviado às 15h; a revisão fica no painel.
    if (!isContinuous(config) && !TESTE_CICLO && !FORCAR_CHECKLIST) {
      const agoraRascunho = new Date();
      if (diaPermitido(config, agoraRascunho)) {
        for (const [label, limit] of [['14:35', '14:45'], ['14:55', '14:59']]) {
          const alvo = parseHHMM(label, agoraRascunho);
          const limite = parseHHMM(limit, agoraRascunho);
          if (agoraRascunho >= limite) continue;
          handoffTimers.push(setTimeout(() => {
            void generateHandoffDraft({ config, log }).catch(e =>
              log(`📋 Rascunho de passagem de turno não gerado: ${e.message || e}`));
          }, Math.max(0, alvo.getTime() - agoraRascunho.getTime())));
        }
      }
    }

    if (config.checklist && config.checklist.ativo !== false) {
      log(
        `Checklist diário (o modo 24/7 continua depois): o ciclo ${config.fimTurno?.ciclo || '14:50'} mantém fallback BRK/manual quando o Tracking falhar; ` +
        `o checklist será enviado às ${config.fimTurno?.checklist || '15:00'}, inclusive durante a espera pela BRK.`
      );
    }

    // Atualização forçada solicitada manualmente no momento da inicialização.
    // Não consome nem marca nenhum dos ciclos regulares (07:00, 07:50, etc.).
    // Ao terminar, o robô continua normalmente aguardando os horários programados.
    if (FORCAR_ATUALIZACAO) {
      const agoraForcado = new Date();
      const hh = String(agoraForcado.getHours()).padStart(2, '0');
      const mm = String(agoraForcado.getMinutes()).padStart(2, '0');
      const ss = String(agoraForcado.getSeconds()).padStart(2, '0');
      const idForcado = cicloId(agoraForcado, `FORCADO_${hh}:${mm}:${ss}`);
      const deadlineForcado = new Date(Date.now() + 45 * 60 * 1000);

      log('⚡ Atualização forçada solicitada (--att). Executando um ciclo completo agora.');

      await executarCicloExclusivo({
        trackingPage,
        whatsappPage,
        mapsPage,
        config,
        state,
        cycleId: idForcado,
        log,
        deadline: deadlineForcado,
        teste: false
      });

      log('✅ Atualização forçada concluída. O robô seguirá a programação normal.');
      await esperar(1500);
    }

    // Uso manual:
    //   npm start -- --checklist
    // Envia o check list imediatamente e depois mantém a programação normal.
    // Se usado depois do último ciclo do dia, o robô envia o check list e encerra.
    if (FORCAR_CHECKLIST) {
      log('📋 Check list forçado solicitado (--checklist). Enviando agora.');

      await enviarChecklist({
        context,
        whatsappPage,
        manual: true
      });

      log('⏳ Checklist confirmado. Mantendo o WhatsApp aberto por mais 10s antes de seguir/encerrar.');
      await esperar(10000);
    }

    if (isContinuous(config)) {
      log('Operação contínua 24/7: sem encerramento às 15h ou aos domingos.');
      const controller = new AbortController();
      const shutdown = () => controller.abort();
      let browserOpen = true;
      context.on('close', () => { browserOpen = false; });
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
      try {
        await runContinuousAgenda({config,state,log,signal:controller.signal,isAvailable:()=>browserOpen,
          actions:{
            report:async event=>{
              const timing = event.label === (config.fimTurno?.ciclo || '14:50')
                ? {actionAt:parseHHMM(config.checklist?.horario || '15:00',event.date),
                   onAction:()=>enviarChecklist({context,whatsappPage,manual:false})}
                : null;
              await executarCicloExclusivo({trackingPage,whatsappPage,mapsPage,config,state,
                cycleId:event.id,log,deadline:event.deadline,teste:false,timing});
            },
            meli:async()=>{if(!await executarMeliSeguro(meliPage,false))throw Error('Coleta MELI não concluída.');},
            checklist:async()=>{if(!await enviarChecklist({context,whatsappPage,manual:false}))throw Error('Checklist não concluído.');},
            handoff:async()=>generateHandoffDraft({config,log})
          }});
      } finally {
        process.removeListener('SIGINT',shutdown);
        process.removeListener('SIGTERM',shutdown);
      }
      return;
    }

    while (true) {
      const agora = new Date();

      if (!diaPermitido(config, agora)) {
        log('Hoje não está configurado como dia ativo. Encerrando.');
        return;
      }

      const evt = proximoEvento(agora);

      if (!evt) {
        if (FORCAR_CHECKLIST) {
          log('Todos os ciclos de report de hoje já passaram. O check list forçado já foi tratado. Encerrando.');
          return;
        }

        const ultimo = ultimoCicloDoDia(agora);

        if (state.cycleFinished(ultimo.id)) {
          log(
            `Todos os ciclos de report de hoje já passaram e o ciclo ${ultimo.label} ` +
            'consta como concluído. Verificando o check list pendente.'
          );

          await enviarChecklist({
            context,
            whatsappPage,
            manual: false
          });
        } else {
          log(
            `Todos os horários de hoje já passaram, mas o ciclo ${ultimo.label} ` +
            'não consta como concluído. O check list não será disparado automaticamente.'
          );
        }

        return;
      }

      const esperaMs = evt.date.getTime() - Date.now();
      if (esperaMs > 0) {
        log(`Próximo ciclo às ${evt.label}. Aguardando.`);
        await esperar(esperaMs);
      }

      const id = cicloId(evt.date, evt.label);

      if (state.cycleFinished(id)) {
        if (evt.label === config.horarios[config.horarios.length - 1]) {
          log(
            `Último ciclo (${evt.label}) já estava concluído. ` +
            'Enviando o check list pendente, se necessário.'
          );

          await enviarChecklist({
            context,
            whatsappPage,
            manual: false
          });

          return;
        }

        // proximoEvento() aceita o horário atual por até 5 minutos para permitir
        // recuperação após um pequeno atraso. Se o ciclo já terminou, isso fazia o
        // loop selecionar o mesmo horário a cada 1,5 s e poluir o console.
        // Aqui pulamos diretamente para o próximo horário regular.
        const proximo = eventoSeguinte(evt.label, evt.date);
        if (proximo) {
          const esperaAteProximo = Math.max(1500, proximo.getTime() - Date.now());
          log(`Ciclo ${id} já estava concluído. Próximo ciclo às ${config.horarios[config.horarios.indexOf(evt.label) + 1]}. Aguardando.`);
          await esperar(esperaAteProximo);
          continue;
        }

        await esperar(1500);
        continue;
      }

      const ultimoLabel = config.horarios[config.horarios.length - 1];
      const ehUltimoCiclo = evt.label === ultimoLabel;
      const next = eventoSeguinte(evt.label, evt.date);

      let timing = null;
      let deadline = next
        ? new Date(next.getTime() - 5000)
        : new Date(evt.date.getTime() + 40 * 60 * 1000);

      if (ehUltimoCiclo) {
        timing = criarTimingFimTurno(evt.date, async () => {
          await enviarChecklist({
            context,
            whatsappPage,
            manual: false
          });
        });

        if (timing?.graceUntil) {
          deadline = timing.graceUntil;
        }

        if (evt.recuperacaoFimTurno) {
          log(
            `♻️ Retomando o ciclo final ${evt.label} dentro da janela de recuperação para completar reports/checklist.`
          );
        }
      }

      await executarCicloExclusivo({
        trackingPage,
        whatsappPage,
        mapsPage,
        config,
        state,
        cycleId: id,
        log,
        deadline,
        teste: false,
        timing
      });

      if (ehUltimoCiclo) {
        log(
          `Rotina de fim de turno concluída. Reports consultados pelas fontes disponíveis e checklist tratado.`
        );
        return;
      }

      await esperar(1500);
    }
  } finally {
    if(meliTimer)clearTimeout(meliTimer);
    for (const timer of handoffTimers) clearTimeout(timer);
    if (shadowMonitor) await shadowMonitor.stop();
    if (shadowReview) await shadowReview.stop();
    if (manualReportMonitor) await manualReportMonitor.stop();
    if (fiscalMonitor) await fiscalMonitor.stop({awaitGrace:!isContinuous(config)});
    await context.close();
  }
}

main().catch(err => {
  log(`❌ ERRO FATAL: ${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
