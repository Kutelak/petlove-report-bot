const { chromium } = require('playwright');
const config = require('../config');

const {
  buscarViagens,
  selecionarViagensAtivas
} = require('../services/petlove');

const {
  esperarWhatsApp,
  abrirGrupo,
  listarMensagensAtuais
} = require('../services/whatsapp');

const {
  BrkParser
} = require('../parsers/brkParser');

const {
  resolverCoordenadas,
  calcularRota
} = require('../services/maps');

const {
  montarReport
} = require('../services/reportBuilder');

const {
  normalizarPlaca
} = require('../lib/utils');


function esperar(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}


function log(texto = '') {
  const agora = new Date();

  const hh = String(
    agora.getHours()
  ).padStart(2, '0');

  const mm = String(
    agora.getMinutes()
  ).padStart(2, '0');

  const ss = String(
    agora.getSeconds()
  ).padStart(2, '0');

  console.log(
    `[${hh}:${mm}:${ss}] ${texto}`
  );
}


function agruparPorCavalo(viagens) {
  const mapa = new Map();

  for (const viagem of viagens) {
    const placa =
      normalizarPlaca(
        viagem.cavalo
      );

    if (!placa) {
      continue;
    }

    if (!mapa.has(placa)) {
      mapa.set(
        placa,
        []
      );
    }

    mapa.get(placa).push(
      viagem
    );
  }

  return mapa;
}


async function carregarHistoricoWhatsApp(
  whatsappPage
) {
  /*
   * Força a aba do WhatsApp para frente na leitura inicial.
   * Isso evita aquele comportamento em que aparecia somente
   * uma mensagem quando a aba ainda não tinha renderizado.
   */
  await whatsappPage.bringToFront();

  await esperar(1200);

  let melhor = [];
  let anterior = -1;
  let estavel = 0;

  const limite =
    Date.now() + 10000;

  while (
    Date.now() < limite
  ) {
    const atuais =
      await listarMensagensAtuais(
        whatsappPage
      );

    if (
      atuais.length >
      melhor.length
    ) {
      melhor = atuais;
    }

    if (
      atuais.length ===
      anterior
    ) {
      estavel++;
    } else {
      estavel = 0;
    }

    anterior =
      atuais.length;

    if (
      estavel >= 3 &&
      melhor.length > 1
    ) {
      break;
    }

    await esperar(500);
  }

  return melhor;
}


async function main() {
  console.log(
    '============================================================'
  );

  console.log(
    ' PETLOVE REPORT BOT - TESTE LIVE SECO'
  );

  console.log(
    ' NENHUMA MENSAGEM SERÁ ENVIADA PELO ROBÔ'
  );

  console.log(
    '============================================================'
  );

  const context =
    await chromium.launchPersistentContext(
      config.navegador.perfilDir,
      {
        headless:
          config.navegador.headless,

        viewport: null,

        args: [
          '--start-maximized'
        ]
      }
    );

  try {
    const pages =
      context.pages();

    const losungPage =
      pages[0] ||
      await context.newPage();

    const whatsappPage =
      await context.newPage();

    const mapsPage =
      await context.newPage();


    /*
     * =====================================================
     * LOSUNG / API
     * =====================================================
     */

    await losungPage
      .goto(
        config.urls
          .losungMonitoramento,
        {
          waitUntil:
            'domcontentloaded',

          timeout:
            60000
        }
      )
      .catch(e => {
        log(
          `Losung abriu com ressalva: ${e.message}`
        );
      });


    const dados =
      await buscarViagens(
        losungPage,
        config,
        log
      );


    const selecao =
      selecionarViagensAtivas(
        dados
      );


    const viagens =
      selecao.viagens;


    log(
      `Rotas monitoráveis agora: ${viagens.length}.`
    );


    if (!viagens.length) {
      console.log(
        '\nNenhuma viagem ativa com próxima base neste momento.'
      );

      return;
    }


    const porPlaca =
      agruparPorCavalo(
        viagens
      );


    const placas =
      [
        ...porPlaca.keys()
      ];


    console.log(
      '\nROTAS MONITORADAS NESTE TESTE:\n'
    );


    for (
      const viagem
      of viagens
    ) {
      console.log(
        `${viagem.protocolo} | ` +
        `${viagem.cavalo} | ` +
        `${viagem.statusOrigem} | ` +
        `Destino: ${viagem.baseDestino}`
      );
    }


    console.log(
      '\nPlacas aguardadas: ' +
      placas.join(', ')
    );


    /*
     * =====================================================
     * WHATSAPP
     * =====================================================
     */

    await whatsappPage
      .goto(
        config.urls.whatsapp,
        {
          waitUntil:
            'domcontentloaded',

          timeout:
            60000
        }
      )
      .catch(e => {
        log(
          `WhatsApp abriu com ressalva: ${e.message}`
        );
      });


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
     * Lê tudo que já existe.
     *
     * Essas mensagens viram BASELINE e NÃO serão tratadas
     * como resposta deste teste.
     */
    const mensagensIniciais =
      await carregarHistoricoWhatsApp(
        whatsappPage
      );


    const vistos =
      new Set(
        mensagensIniciais.map(
          msg => msg.dataId
        )
      );


    log(
      `Baseline criada com ${vistos.size} mensagem(ns).`
    );


    console.log(
      '\n============================================================'
    );

    console.log(
      ' AGORA PODE PEDIR A LOCALIZAÇÃO MANUALMENTE NO GRUPO BRK'
    );

    console.log(
      ' O ROBÔ ESTÁ APENAS OBSERVANDO'
    );

    console.log(
      '============================================================\n'
    );


    console.log(
      'Aguardando respostas novas da BRK por até 20 minutos...\n'
    );


    /*
     * O parser permanece vivo durante todo o monitoramento,
     * para lembrar contexto como:
     *
     * ZXB3D17
     * [mensagem seguinte]
     * https://maps...
     */
    const parser =
      new BrkParser(
        placas
      );


    const resolvidas =
      new Map();


    const processadas =
      new Set();


    const inicio =
      Date.now();


    const timeout =
      20 * 60 * 1000;


    while (
      Date.now() - inicio <
      timeout
    ) {
      /*
       * Quando Maps tiver sido usado, trazemos o WhatsApp
       * novamente para frente antes de olhar novas respostas.
       */
      await whatsappPage
        .bringToFront()
        .catch(() => {});


      await esperar(400);


      const mensagens =
        await listarMensagensAtuais(
          whatsappPage
        );


      /*
       * Procura somente mensagens que NÃO existiam no baseline.
       */
      const novas =
        mensagens.filter(
          msg =>
            msg.dataId &&
            !vistos.has(
              msg.dataId
            )
        );


      for (
        const msg
        of novas
      ) {
        /*
         * Marca imediatamente como vista para nunca processar
         * duas vezes a mesma bolha.
         */
        vistos.add(
          msg.dataId
        );


        /*
         * Nossa própria solicitação manual será "out".
         * Não queremos tentar interpretar isso como resposta.
         */
        if (
          msg.direcao ===
          'out'
        ) {
          continue;
        }


        log(
          `📩 Nova mensagem recebida da BRK: ${String(msg.texto || '').replace(/\n/g, ' | ')}`
        );


        const achados =
          parser.consumir(
            msg
          );


        for (
          const achado
          of achados
        ) {
          const placa =
            normalizarPlaca(
              achado.placa
            );


          if (
            !porPlaca.has(
              placa
            )
          ) {
            continue;
          }


          /*
           * Se já montamos o report desta placa neste teste,
           * não vamos repeti-lo.
           */
          if (
            processadas.has(
              placa
            )
          ) {
            continue;
          }


          resolvidas.set(
            placa,
            achado
          );


          const origemDescricao =
            achado.url ||
            (
              achado.coords
                ? `${achado.coords.lat},${achado.coords.lng}`
                : 'posição desconhecida'
            );


          log(
            `✅ Posição associada à placa ${placa}: ${origemDescricao}`
          );


          /*
           * =================================================
           * MAPS
           * =================================================
           */

          let coordenadas;


          try {
            coordenadas =
              await resolverCoordenadas(
                mapsPage,
                {
                  ...achado,
                  placa
                },
                log
              );
          } catch (erro) {
            log(
              `❌ ${placa}: erro ao resolver posição: ${erro.message || erro}`
            );

            continue;
          }


          /*
           * Uma placa pode, teoricamente, estar associada
           * a mais de uma viagem.
           */
          const viagensDaPlaca =
            porPlaca.get(
              placa
            ) || [];


          let todosOk =
            true;


          for (
            const viagem
            of viagensDaPlaca
          ) {
            try {
              const rotaInfo =
                await calcularRota(
                  mapsPage,
                  coordenadas,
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
                ' REPORT GERADO EM TEMPO REAL - NÃO ENVIADO'
              );

              console.log(
                '############################################################\n'
              );

              console.log(
                report
              );

              console.log(
                '\n############################################################\n'
              );


            } catch (erro) {
              todosOk =
                false;

              log(
                `❌ ${viagem.protocolo}: erro ao calcular rota: ${erro.message || erro}`
              );
            }
          }


          if (todosOk) {
            processadas.add(
              placa
            );
          }


          /*
           * Após usar Maps, volta para o WhatsApp para aguardar
           * a próxima resposta.
           */
          await whatsappPage
            .bringToFront()
            .catch(() => {});


          await esperar(500);
        }
      }


      /*
       * Se todas as placas ativas já tiveram report pronto,
       * não precisamos ficar esperando 20 minutos.
       */
      const faltantes =
        placas.filter(
          placa =>
            !processadas.has(
              placa
            )
        );


      if (
        faltantes.length === 0
      ) {
        console.log(
          '\n============================================================'
        );

        console.log(
          ' TODAS AS PLACAS FORAM PROCESSADAS'
        );

        console.log(
          ' NENHUMA MENSAGEM FOI ENVIADA PELO ROBÔ'
        );

        console.log(
          '============================================================'
        );

        return;
      }


      await esperar(800);
    }


    /*
     * =====================================================
     * TIMEOUT
     * =====================================================
     */

    const faltantes =
      placas.filter(
        placa =>
          !processadas.has(
            placa
          )
      );


    console.log(
      '\n============================================================'
    );

    console.log(
      ' TESTE ENCERRADO APÓS 20 MINUTOS'
    );

    console.log(
      ' NENHUMA MENSAGEM FOI ENVIADA PELO ROBÔ'
    );


    if (
      faltantes.length
    ) {
      console.log(
        ` Sem resposta/processamento: ${faltantes.join(', ')}`
      );
    }


    console.log(
      '============================================================'
    );


  } finally {
    await context.close();
  }
}


main().catch(
  erro => {
    console.error(
      '\n❌ ERRO FATAL NO TESTE LIVE:\n' +
      (
        erro &&
        erro.stack
          ? erro.stack
          : erro
      )
    );

    process.exitCode = 1;
  }
);