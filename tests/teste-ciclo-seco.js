const { chromium } = require('playwright');
const config = require('../config');
const { buscarViagens, selecionarViagensAtivas } = require('../services/petlove');
const { esperarWhatsApp, abrirGrupo, listarMensagensAtuais } = require('../services/whatsapp');
const { BrkParser } = require('../parsers/brkParser');
const { resolverCoordenadas, calcularRota } = require('../services/maps');
const { montarReport } = require('../services/reportBuilder');
const { normalizarPlaca } = require('../lib/utils');

function log(msg = '') {
  const agora = new Date();
  const hh = String(agora.getHours()).padStart(2, '0');
  const mm = String(agora.getMinutes()).padStart(2, '0');
  const ss = String(agora.getSeconds()).padStart(2, '0');

  console.log(`[${hh}:${mm}:${ss}] ${msg}`);
}

function agruparPorCavalo(viagens) {
  const map = new Map();

  for (const viagem of viagens) {
    const placa = normalizarPlaca(viagem.cavalo);

    if (!placa) continue;

    if (!map.has(placa)) {
      map.set(placa, []);
    }

    map.get(placa).push(viagem);
  }

  return map;
}

async function main() {
  console.log('============================================================');
  console.log(' PETLOVE REPORT BOT - TESTE SECO');
  console.log(' NENHUMA MENSAGEM SERÁ ENVIADA PELO WHATSAPP');
  console.log('============================================================');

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

    const losungPage =
      pages[0] || await context.newPage();

    const whatsappPage =
      await context.newPage();

    const mapsPage =
      await context.newPage();

    await losungPage
      .goto(
        config.urls.losungMonitoramento,
        {
          waitUntil: 'domcontentloaded',
          timeout: 60000
        }
      )
      .catch(e =>
        log(`Losung abriu com ressalva: ${e.message}`)
      );

    await whatsappPage
      .goto(
        config.urls.whatsapp,
        {
          waitUntil: 'domcontentloaded',
          timeout: 60000
        }
      )
      .catch(e =>
        log(`WhatsApp abriu com ressalva: ${e.message}`)
      );

    const dados =
      await buscarViagens(
        losungPage,
        config,
        log
      );

    const {
      viagens,
      ignoradas
    } =
      selecionarViagensAtivas(dados);

    log(
      `Rotas monitoráveis: ${viagens.length}. Ignoradas: ${ignoradas.length}.`
    );

    if (!viagens.length) {
      log(
        'Nenhuma rota ativa com próxima base para simular.'
      );

      return;
    }

    const porPlaca =
      agruparPorCavalo(viagens);

    const placas =
      [...porPlaca.keys()];

    console.log(
      '\nROTAS QUE SERÃO SIMULADAS:'
    );

    for (const viagem of viagens) {
      console.log(
        `- ${viagem.protocolo} | ${viagem.cavalo} | ${viagem.statusOrigem} | próxima base: ${viagem.baseDestino}`
      );
    }

    console.log(
      `\nPlacas procuradas no histórico recente da BRK: ${placas.join(', ')}`
    );

    console.log(
      'Nenhuma solicitação será enviada. O teste usará mensagens que já existem no grupo.\n'
    );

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

/*
 * O WhatsApp Web pode postergar a renderização das mensagens
 * quando sua aba está em segundo plano.
 *
 * Trazemos a aba para frente programaticamente para não
 * depender de o usuário clicar nela.
 */
await whatsappPage.bringToFront();

await whatsappPage.waitForTimeout(
  1500
);

/*
 * Espera o histórico visível estabilizar.
 *
 * Mantemos sempre a leitura que encontrou mais mensagens,
 * para evitar pegar somente 1 mensagem durante o carregamento.
 */
let mensagens = [];

let melhorLeitura = [];

let contagemAnterior = -1;

let estavel = 0;

const limiteCarregamento =
  Date.now() + 10000;

while (
  Date.now() <
  limiteCarregamento
) {
  const atuais =
    await listarMensagensAtuais(
      whatsappPage
    );

  if (
    atuais.length >
    melhorLeitura.length
  ) {
    melhorLeitura =
      atuais;
  }

  if (
    atuais.length ===
    contagemAnterior
  ) {
    estavel++;
  } else {
    estavel = 0;
  }

  contagemAnterior =
    atuais.length;

  /*
   * Três leituras consecutivas iguais e mais de
   * uma mensagem indicam que a interface terminou
   * de renderizar o histórico visível.
   */
  if (
    estavel >= 3 &&
    melhorLeitura.length > 1
  ) {
    break;
  }

  await whatsappPage.waitForTimeout(
    500
  );
}

mensagens =
  melhorLeitura;

log(
  `Mensagens atualmente carregadas no grupo BRK: ${mensagens.length}.`
);

    const parser =
      new BrkParser(placas);

    const resolvidas =
      new Map();

    /*
     * Lê as mensagens já carregadas.
     *
     * Caso uma placa apareça mais de uma vez,
     * a ocorrência mais recente substitui a antiga.
     */
    for (const msg of mensagens) {
      if (msg.direcao === 'out') {
        continue;
      }

      const achados =
        parser.consumir(msg);

      for (const achado of achados) {
        const placa =
          normalizarPlaca(
            achado.placa
          );

        if (!porPlaca.has(placa)) {
          continue;
        }

        resolvidas.set(
          placa,
          achado
        );
      }
    }

    if (!resolvidas.size) {
      console.log(
        '\n⚠️ Nenhuma das placas ativas foi localizada nas mensagens atualmente carregadas da BRK.'
      );

      console.log(
        'O robô NÃO enviou nada.'
      );

      console.log(
        'Se as posições estiverem mais antigas no grupo, role o WhatsApp até elas e rode o teste novamente.'
      );

      return;
    }

    console.log(
      '\nPOSIÇÕES ENCONTRADAS NO HISTÓRICO CARREGADO:'
    );

    for (const placa of placas) {
      const pos =
        resolvidas.get(placa);

      if (pos) {
        const origem =
          pos.url ||
          `${pos.coords?.lat},${pos.coords?.lng}`;

        console.log(
          `✅ ${placa} - ${origem}`
        );
      } else {
        console.log(
          `❌ ${placa} - sem posição encontrada`
        );
      }
    }

    console.log(
      '\n============================================================'
    );

    console.log(
      ' INICIANDO CÁLCULO DAS ROTAS - NADA SERÁ ENVIADO'
    );

    console.log(
      '============================================================\n'
    );

    let prontos = 0;

    for (const placa of placas) {
      const posicao =
        resolvidas.get(placa);

      if (!posicao) {
        continue;
      }

      let coords;

      try {
        coords =
          await resolverCoordenadas(
            mapsPage,
            {
              ...posicao,
              placa
            },
            log
          );
      } catch (e) {
        console.log(
          `\n❌ ${placa}: não consegui resolver a posição: ${e.message || e}`
        );

        continue;
      }

      for (
        const viagem
        of porPlaca.get(placa) || []
      ) {
        try {
          const rotaInfo =
            await calcularRota(
              mapsPage,
              coords,
              viagem.enderecoDestino,
              config,
              log
            );

          const report =
            montarReport(
              viagem,
              rotaInfo,
              {
                teste: false
              }
            );

          console.log(
            '\n\n############################################################'
          );

          console.log(
            ' SIMULAÇÃO - ESTE REPORT NÃO FOI ENVIADO'
          );

          console.log(
            '############################################################\n'
          );

          console.log(report);

          console.log(
            '\n############################################################\n'
          );

          prontos++;
        } catch (e) {
          console.log(
            `\n❌ ${viagem.protocolo} (${placa} -> ${viagem.baseDestino}): ${e.message || e}`
          );
        }
      }
    }

    const faltantes =
      placas.filter(
        p => !resolvidas.has(p)
      );

    console.log(
      '\n============================================================'
    );

    console.log(
      ` FIM DO TESTE SECO - ${prontos}/${viagens.length} report(s) montado(s)`
    );

    console.log(
      ' NENHUMA MENSAGEM FOI ENVIADA PELO SCRIPT'
    );

    if (faltantes.length) {
      console.log(
        ` Placas sem posição encontrada: ${faltantes.join(', ')}`
      );
    }

    console.log(
      '============================================================'
    );
  } finally {
    await context.close();
  }
}

main().catch(err => {
  console.error(
    `\n❌ ERRO FATAL NO TESTE SECO: ${
      err && err.stack
        ? err.stack
        : err
    }`
  );

  process.exitCode = 1;
});