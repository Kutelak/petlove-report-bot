const { chromium } = require('playwright');
const config = require('../config');
const { StateStore } = require('../lib/state');
const { normalizarPlaca } = require('../lib/utils');
const {
  buscarViagens,
  selecionarViagensAtivas
} = require('../services/petlove');
const {
  esperarWhatsApp,
  abrirGrupo,
  carregarMensagensEstaveis
} = require('../services/whatsapp');
const { BrkParser } = require('../parsers/brkParser');
const {
  resolverCoordenadas,
  calcularRota
} = require('../services/maps');
const { montarReport } = require('../services/reportBuilder');

const state = new StateStore(config.arquivos.estado);

function log(msg = '') {
  const d = new Date();
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  console.log(`[${h}:${m}:${s}] ${msg}`);
}

function agruparPorCavalo(viagens) {
  const mapa = new Map();

  for (const viagem of viagens) {
    const placa = normalizarPlaca(viagem.cavalo);
    if (!placa) continue;

    if (!mapa.has(placa)) {
      mapa.set(placa, []);
    }

    mapa.get(placa).push(viagem);
  }

  return mapa;
}

async function main() {
  console.log('============================================================');
  console.log(' PETLOVE REPORT BOT - RECUPERAR / IMPRIMIR POST-ITS');
  console.log(' ESTE SCRIPT NÃO ENVIA NENHUMA MENSAGEM');
  console.log('============================================================\n');

  const context = await chromium.launchPersistentContext(
    config.navegador.perfilDir,
    {
      headless: config.navegador.headless,
      viewport: null,
      args: ['--start-maximized']
    }
  );

  try {
    const pages = context.pages();
    const losungPage = pages[0] || await context.newPage();
    const whatsappPage = await context.newPage();
    const mapsPage = await context.newPage();

    await losungPage.goto(
      config.urls.losungMonitoramento,
      {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      }
    ).catch(e => log(`Losung abriu com ressalva: ${e.message}`));

    await whatsappPage.goto(
      config.urls.whatsapp,
      {
        waitUntil: 'domcontentloaded',
        timeout: 60000
      }
    ).catch(e => log(`WhatsApp abriu com ressalva: ${e.message}`));

    // 1) Busca o estado ATUAL das viagens no Losung.
    const dados = await buscarViagens(
      losungPage,
      config,
      log
    );

    // Usa o estágio persistido somente quando o registro atual não trouxer
    // informação suficiente (por exemplo, alguns casos de Posto fiscal).
    const { viagens, ignoradas } = selecionarViagensAtivas(
      dados,
      {
        obterEtapaAnterior: raw => state.getRouteStage(
          raw.travelId,
          raw.cavalo
        )
      }
    );

    log(`Rotas monitoráveis agora: ${viagens.length}. Ignoradas: ${ignoradas.length}.`);

    if (!viagens.length) {
      console.log('\nNenhuma rota ativa com próxima base para montar report agora.');
      return;
    }

    const porPlaca = agruparPorCavalo(viagens);
    const placas = [...porPlaca.keys()];

    console.log('\nPOST-ITS QUE SERÃO TENTADOS:');

    for (const viagem of viagens) {
      console.log(
        `- ${viagem.protocolo} | ${viagem.cavalo} | ` +
        `${viagem.statusReport} | próxima base: ${viagem.baseDestino}`
      );
    }

    console.log(
      `\nVou procurar no histórico JÁ EXISTENTE da BRK as posições de: ${placas.join(', ')}`
    );

    console.log('Nenhuma solicitação será enviada.\n');

    // 2) Abre BRK apenas para LER as respostas que já chegaram.
    await esperarWhatsApp(
      whatsappPage,
      config,
      log
    );

    await abrirGrupo(
      whatsappPage,
      config.whatsapp.grupoBrk,
      config,
      log
    );

    const mensagens = await carregarMensagensEstaveis(
      whatsappPage,
      {
        timeoutMs: 12000,
        intervaloMs: 500,
        leiturasEstaveis: 3
      }
    );

    log(`Mensagens visíveis carregadas na BRK: ${mensagens.length}.`);

    const parser = new BrkParser(placas);
    const posicoes = new Map();

    // A lista vem em ordem visual. Quando uma placa aparece novamente,
    // a posição mais recente substitui a anterior.
    for (const mensagem of mensagens) {
      if (mensagem.direcao === 'out') {
        continue;
      }

      const achados = parser.consumir(mensagem);

      for (const achado of achados) {
        const placa = normalizarPlaca(achado.placa);

        if (!porPlaca.has(placa)) {
          continue;
        }

        posicoes.set(
          placa,
          achado
        );
      }
    }

    console.log('\nPOSIÇÕES LOCALIZADAS:');

    for (const placa of placas) {
      const p = posicoes.get(placa);

      if (p) {
        console.log(
          `✅ ${placa}: ${p.url || `${p.coords?.lat},${p.coords?.lng}`}`
        );
      } else {
        console.log(
          `❌ ${placa}: não encontrei resposta utilizável no histórico visível da BRK.`
        );
      }
    }

    let gerados = 0;

    // 3) Para cada posição existente, calcula novamente a rota ATUAL
    // e apenas IMPRIME o post-it.
    for (const placa of placas) {
      const posicao = posicoes.get(placa);

      if (!posicao) {
        continue;
      }

      let coords;

      try {
        coords = await resolverCoordenadas(
          mapsPage,
          {
            ...posicao,
            placa
          },
          log
        );
      } catch (e) {
        log(
          `❌ ${placa}: não consegui resolver a posição: ${e.message || e}`
        );

        continue;
      }

      for (const viagem of porPlaca.get(placa) || []) {
        try {
          const rotaInfo = await calcularRota(
            mapsPage,
            coords,
            viagem.enderecoDestino,
            config,
            log
          );

          const report = montarReport(
            viagem,
            rotaInfo,
            {
              teste: false
            }
          );

          console.log('\n\n============================================================');
          console.log(` POST-IT ${viagem.protocolo} - COPIE ABAIXO`);
          console.log('============================================================\n');

          console.log(report);

          console.log('\n============================================================');
          console.log(` FIM DO POST-IT ${viagem.protocolo}`);
          console.log('============================================================\n');

          gerados += 1;

        } catch (e) {
          log(
            `❌ ${viagem.protocolo} (${placa} -> ${viagem.baseDestino}): ` +
            `${e.message || e}`
          );
        }
      }
    }

    const semPosicao = placas.filter(
      p => !posicoes.has(p)
    );

    console.log('\n============================================================');
    console.log(` FIM - ${gerados}/${viagens.length} POST-IT(S) GERADO(S)`);
    console.log(' NENHUMA MENSAGEM FOI ENVIADA PELO ROBÔ');

    if (semPosicao.length) {
      console.log(
        ` Sem posição BRK encontrada: ${semPosicao.join(', ')}`
      );
    }

    console.log('============================================================');

  } finally {
    await context.close();
  }
}

main().catch(err => {
  console.error(
    `\n❌ ERRO FATAL AO IMPRIMIR POST-ITS:\n${
      err && err.stack
        ? err.stack
        : err
    }`
  );

  process.exitCode = 1;
});