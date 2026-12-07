const { chromium } = require('playwright');

const config = require('../config');

const {
  buscarViagens
} = require('../services/petlove');

const {
  esperarWhatsApp,
  abrirGrupo,
  listarMensagensAtuais,
  enviarMensagemComMencao,
  enviarMensagem
} = require('../services/whatsapp');

const {
  BrkParser
} = require('../parsers/brkParser');

const {
  resolverCoordenadas,
  calcularRota
} = require('../services/maps');

const {
  montarReport,
  partesSolicitacaoBrk
} = require('../services/reportBuilder');

const {
  normalizarPlaca
} = require('../lib/utils');


const PLACA_ALVO = 'ZXJ9B29';


function esperar(ms) {
  return new Promise(
    resolve => setTimeout(resolve, ms)
  );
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


function valorReal(valor) {
  const s = String(
    valor || ''
  ).trim();

  return (
    s !== '' &&
    s !== '-' &&
    s.toLowerCase() !== 'null' &&
    s.toLowerCase() !== 'undefined'
  );
}


function limparEndereco(valor) {
  return String(
    valor || ''
  )
    .replace(
      /^Endereço:\s*/i,
      ''
    )
    .trim();
}


/*
 * Este teste é PROPOSITALMENTE específico
 * para ZXJ9B29.
 *
 * A viagem estava no terceiro trecho da rota,
 * então usamos destino3 como próxima base.
 *
 * O status exibido será "Posto fiscal",
 * conforme solicitado para este teste.
 */
function montarViagemRGU(raw) {
  if (!raw) {
    throw new Error(
      'Registro da ZXJ9B29 não recebido.'
    );
  }

  const baseDestino =
    String(
      raw.destino3 || ''
    ).trim();

  const enderecoDestino =
    limparEndereco(
      raw.enderecoDestino3
    );

  if (
    !baseDestino ||
    !enderecoDestino
  ) {
    throw new Error(
      'A ZXJ9B29 foi encontrada, mas destino3/enderecoDestino3 estão vazios. ' +
      'O teste foi interrompido para não calcular rota para uma base errada.'
    );
  }

  const placasExibicao =
    [
      raw.cavalo,
      raw.carreta,
      raw.carreta2
    ]
      .map(
        x => String(x || '').trim()
      )
      .filter(valorReal);

  return {
    protocolo:
      String(
        raw.travelId || ''
      ).trim(),

    rota:
      String(
        raw.servico || ''
      ).trim(),

    statusOrigem:
      String(
        raw.statusViagem || ''
      ).trim(),

    /*
     * IMPORTANTE:
     * Neste teste específico, o status do
     * post-it será Posto fiscal.
     */
    statusReport:
      'Posto fiscal',

    etapaDestino:
      3,

    cavalo:
      String(
        raw.cavalo || ''
      )
        .trim()
        .toUpperCase(),

    placasExibicao,

    motorista:
      String(
        raw.motorista1 || ''
      ).trim(),

    baseDestino,

    enderecoDestino,

    raw
  };
}


async function carregarHistoricoWhatsApp(
  whatsappPage
) {
  /*
   * Precisamos trazer a aba para frente porque
   * já descobrimos que o WhatsApp pode renderizar
   * apenas parte das mensagens em segundo plano.
   */
  await whatsappPage
    .bringToFront();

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
      melhor =
        atuais;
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
    ' PETLOVE REPORT BOT - TESTE COMPLETO ZXJ9B29'
  );

  console.log(
    ' ESTE TESTE ENVIA MENSAGENS REAIS'
  );

  console.log(
    '============================================================'
  );

  console.log(
    ''
  );

  console.log(
    'Fluxo deste teste:'
  );

  console.log(
    '1. Consultar ZXJ9B29 no Losung'
  );

  console.log(
    '2. Solicitar posição à BRK'
  );

  console.log(
    '3. Aguardar resposta nova'
  );

  console.log(
    '4. Calcular rota no Google Maps'
  );

  console.log(
    '5. Enviar report real no grupo de monitoramento'
  );

  console.log(
    ''
  );


  const context =
    await chromium
      .launchPersistentContext(
        config.navegador.perfilDir,
        {
          headless:
            config.navegador.headless,

          viewport:
            null,

          args: [
            '--start-maximized'
          ]
        }
      );


  try {
    const pages =
      context.pages();


    /*
     * Primeira aba:
     * Losung
     *
     * Segunda:
     * WhatsApp
     *
     * Terceira:
     * Google Maps
     */
    const losungPage =
      pages[0] ||
      await context.newPage();


    const whatsappPage =
      await context.newPage();


    const mapsPage =
      await context.newPage();


    /*
     * =====================================================
     * 1. LOSUNG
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
      .catch(
        e => {
          log(
            `Losung abriu com ressalva: ${e.message}`
          );
        }
      );


    const dados =
      await buscarViagens(
        losungPage,
        config,
        log
      );


    const raw =
      dados.find(
        viagem =>
          normalizarPlaca(
            viagem.cavalo
          ) === PLACA_ALVO
      );


    if (!raw) {
      throw new Error(
        `A placa ${PLACA_ALVO} não foi encontrada na API PetLove atual.`
      );
    }


    log(
      `✅ ${PLACA_ALVO} encontrada no Losung.`
    );


    log(
      `Protocolo: ${raw.travelId || '-'}`
    );


    log(
      `Status viagem no registro: ${raw.statusViagem || '-'}`
    );


    log(
      `Status logístico: ${raw.statusLogistics || '-'}`
    );


    log(
      `Check: ${raw.check || '-'}`
    );


    log(
      `Observações: ${raw.observacoes || '-'}`
    );


    const textoStatusLosung =
      [
        raw.statusViagem,
        raw.statusLogistics,
        raw.check,
        raw.observacoes
      ]
        .filter(Boolean)
        .join(' | ');


    if (
      /posto\s*fiscal/i.test(
        textoStatusLosung
      )
    ) {
      log(
        '✅ Referência a posto fiscal encontrada nos dados do Losung.'
      );
    } else {
      log(
        '⚠️ A API não trouxe literalmente "posto fiscal" nos campos verificados.'
      );

      log(
        '⚠️ Neste teste específico o report continuará usando "Posto fiscal", conforme solicitado.'
      );
    }


    const viagem =
      montarViagemRGU(
        raw
      );


    console.log(
      '\nVIAGEM QUE SERÁ REPORTADA:\n'
    );


    console.log(
      `Protocolo: ${viagem.protocolo}`
    );


    console.log(
      `Placa: ${viagem.cavalo}`
    );


    console.log(
      `Motorista: ${viagem.motorista}`
    );


    console.log(
      `Rota: ${viagem.rota}`
    );


    console.log(
      `Status do report: ${viagem.statusReport}`
    );


    console.log(
      `Próxima base: ${viagem.baseDestino}`
    );


    console.log(
      `Endereço destino: ${viagem.enderecoDestino}`
    );


    /*
     * =====================================================
     * 2. WHATSAPP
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
      .catch(
        e => {
          log(
            `WhatsApp abriu com ressalva: ${e.message}`
          );
        }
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
     * Criamos a baseline ANTES de mandar
     * nossa solicitação.
     *
     * Assim nenhuma localização antiga deverá
     * ser interpretada como resposta deste teste.
     */
    const mensagensIniciais =
      await carregarHistoricoWhatsApp(
        whatsappPage
      );


    const vistos =
      new Set(
        mensagensIniciais
          .map(
            mensagem =>
              mensagem.dataId
          )
          .filter(Boolean)
      );


    log(
      `Baseline BRK criada com ${vistos.size} mensagem(ns).`
    );


    /*
     * =====================================================
     * 3. SOLICITAÇÃO REAL À BRK
     * =====================================================
     */

    console.log(
      '\n============================================================'
    );

    console.log(
      ` ENVIANDO SOLICITAÇÃO REAL DA ${PLACA_ALVO} À BRK`
    );

    console.log(
      '============================================================\n'
    );


    const partesBrk =
      partesSolicitacaoBrk(
        [
          PLACA_ALVO
        ],
        config.whatsapp
          .contatoBrkMencao,
        {
          retry:
            false,

          /*
           * É uma solicitação operacional real.
           * Portanto não colocaremos o aviso
           * "TESTE DE AUTOMAÇÃO".
           */
          teste:
            false
        }
      );


    await enviarMensagemComMencao(
      whatsappPage,
      config.whatsapp.grupoBrk,
      partesBrk,
      config,
      log
    );


    log(
      `✅ Solicitação da ${PLACA_ALVO} enviada à BRK.`
    );


    /*
     * =====================================================
     * 4. AGUARDAR RESPOSTA NOVA
     * =====================================================
     */

    const parser =
      new BrkParser(
        [
          PLACA_ALVO
        ]
      );


    console.log(
      '\nAguardando retorno da BRK...'
    );


    console.log(
      'Tempo máximo deste teste: 20 minutos.'
    );


    console.log(
      'Não haverá segunda solicitação automática neste teste.\n'
    );


    const inicioEspera =
      Date.now();


    const timeout =
      20 * 60 * 1000;


    let posicao =
      null;


    while (
      Date.now() -
      inicioEspera <
      timeout
    ) {
      /*
       * Quando o WhatsApp fica em segundo plano
       * ele pode deixar de renderizar mensagens.
       */
      await whatsappPage
        .bringToFront()
        .catch(
          () => {}
        );


      await esperar(500);


      const mensagens =
        await listarMensagensAtuais(
          whatsappPage
        );


      const novas =
        mensagens.filter(
          mensagem =>
            mensagem.dataId &&
            !vistos.has(
              mensagem.dataId
            )
        );


      for (
        const mensagem
        of novas
      ) {
        vistos.add(
          mensagem.dataId
        );


        /*
         * Ignora mensagens enviadas pelo próprio
         * WhatsApp do robô.
         */
        if (
          mensagem.direcao ===
          'out'
        ) {
          continue;
        }


        const textoLog =
          String(
            mensagem.texto || ''
          )
            .replace(
              /\n/g,
              ' | '
            );


        log(
          `📩 Nova mensagem no grupo BRK: ${textoLog}`
        );


        const achados =
          parser.consumir(
            mensagem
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
            placa !==
            PLACA_ALVO
          ) {
            continue;
          }


          posicao =
            achado;


          const origem =
            achado.url ||
            (
              achado.coords
                ? `${achado.coords.lat},${achado.coords.lng}`
                : ''
            );


          log(
            `✅ Posição nova associada à ${PLACA_ALVO}: ${origem}`
          );


          break;
        }


        if (posicao) {
          break;
        }
      }


      if (posicao) {
        break;
      }


      await esperar(
        1000
      );
    }


    if (!posicao) {
      throw new Error(
        `A BRK não forneceu uma posição utilizável da ${PLACA_ALVO} dentro de 20 minutos. Nenhum report foi enviado.`
      );
    }


    /*
     * =====================================================
     * 5. GOOGLE MAPS
     * =====================================================
     */

    console.log(
      '\n============================================================'
    );

    console.log(
      ' POSIÇÃO RECEBIDA - CALCULANDO ROTA'
    );

    console.log(
      '============================================================\n'
    );


    const coordenadas =
      await resolverCoordenadas(
        mapsPage,
        {
          ...posicao,
          placa:
            PLACA_ALVO
        },
        log
      );


    log(
      `✅ Coordenadas resolvidas: ${coordenadas.lat},${coordenadas.lng}`
    );


    const rotaInfo =
      await calcularRota(
        mapsPage,
        coordenadas,
        viagem.enderecoDestino,
        config,
        log
      );


    log(
      `✅ Distância: ${rotaInfo.distanceReport}`
    );


    log(
      `✅ Tempo: ${rotaInfo.durationReport}`
    );


    /*
     * =====================================================
     * 6. REPORT
     * =====================================================
     */

    const report =
      montarReport(
        viagem,
        rotaInfo,
        {
          /*
           * O report será enviado como report operacional,
           * não com prefixo de TESTE.
           */
          teste:
            false
        }
      );


    console.log(
      '\n\n############################################################'
    );

    console.log(
      ' REPORT QUE SERÁ ENVIADO'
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


    /*
     * =====================================================
     * 7. ENVIO REAL AO GRUPO DO MONITORAMENTO
     * =====================================================
     */

    log(
      `Enviando report para "${config.whatsapp.grupoMeli}"...`
    );


    await enviarMensagem(
  whatsappPage,
  config.whatsapp.grupoMeli,
  report,
  config,
  log
);

/*
 * Dá tempo para o WhatsApp concluir visualmente
 * o envio antes de o Playwright encerrar o navegador.
 */
await whatsappPage.bringToFront();

log(
  '⏳ Aguardando confirmação visual do WhatsApp antes de encerrar...'
);

await esperar(8000);

log(
  '✅ Período de segurança pós-envio concluído.'
);


    console.log(
      '\n============================================================'
    );

    console.log(
      ' ✅ TESTE CONCLUÍDO'
    );

    console.log(
      ` ✅ Solicitação da ${PLACA_ALVO} enviada à BRK`
    );

    console.log(
      ' ✅ Resposta nova da BRK processada'
    );

    console.log(
      ' ✅ Distância e tempo calculados'
    );

    console.log(
      ' ✅ Status enviado como: Posto fiscal'
    );

    console.log(
      ' ✅ Report enviado ao grupo de monitoramento'
    );

    console.log(
      '============================================================'
    );


  } finally {
  /*
   * Espera adicional antes de fechar o Chromium.
   * Isso é propositalmente maior neste teste real.
   */
  await esperar(3000).catch(() => {});

  await context.close();
}
}


main()
  .catch(
    erro => {
      console.error(
        '\n❌ ERRO FATAL NO TESTE ZXJ9B29:\n' +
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