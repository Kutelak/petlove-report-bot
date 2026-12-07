const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizarChave, isValorReal, esperar } = require('../lib/utils');
const {
  buscarViagens,
  inferirEtapaDoRegistro
} = require('./petlove');
const {
  esperarWhatsApp,
  enviarMensagem,
  enviarFotoChecklist,
  listarMensagensAtuais,
  executarOperacaoWhatsapp
} = require('./whatsapp');
const { confirmedHandoffSection } = require('./handoffDraft');

function campoDestino(numero) {
  if (numero <= 1) return 'destino';
  return `destino${numero}`;
}

function baseDestino(raw, numero) {
  return String(raw && raw[campoDestino(numero)] || '').trim();
}

function numero2(n) {
  return String(Number(n) || 0).padStart(2, '0');
}

function extrairNumeroDestino(status) {
  const s = normalizarChave(status);

  let m = s.match(/^EM ANDAMENTO\s+D\s*(\d+)/);
  if (m) return Number(m[1]);

  m = s.match(/^NO DESTINO\s*(\d+)/);
  if (m) return Number(m[1]);

  m = s.match(/^POSTO FISCAL(?:\s+D?\s*(\d+))?/);
  if (m && m[1]) return Number(m[1]);

  return null;
}

function linhaOperacionalChecklist(raw, state) {
  if (!raw) return null;

  const protocolo = String(raw.travelId || '').trim();
  const motorista = String(raw.motorista1 || '').trim();
  const placa = String(raw.cavalo || '').trim();
  const statusOriginal = String(raw.statusViagem || '').trim();
  const status = normalizarChave(statusOriginal);

  if (!protocolo || !isValorReal(motorista) || !isValorReal(placa)) {
    return null;
  }

  if (status.startsWith('EM ANDAMENTO')) {
    let indice = extrairNumeroDestino(statusOriginal);
    if (!indice) indice = 1;

    const destino = baseDestino(raw, indice);
    if (!destino) return null;

    return {
      protocolo,
      motorista,
      placa,
      status: statusOriginal,
      servico: String(raw.servico || '').trim(),
      texto: `SEGUINDO PARA O ${numero2(indice)}º DESTINO. ${destino}`
    };
  }

  if (status.startsWith('POSTO FISCAL')) {
    let indice = extrairNumeroDestino(statusOriginal);

    if (!indice) {
      indice = inferirEtapaDoRegistro(raw);
    }

    if (!indice && state && typeof state.getRouteStage === 'function') {
      indice = state.getRouteStage(raw.travelId, raw.cavalo);
    }

    const destino = indice ? baseDestino(raw, indice) : '';

    return {
      protocolo,
      motorista,
      placa,
      status: statusOriginal,
      servico: String(raw.servico || '').trim(),
      texto: destino
        ? `POSTO FISCAL - AGUARDANDO LIBERAÇÃO PARA O ${numero2(indice)}º DESTINO. ${destino}`
        : 'POSTO FISCAL - AGUARDANDO LIBERAÇÃO'
    };
  }

  if (status.startsWith('NO DESTINO')) {
    let indiceAtual = extrairNumeroDestino(statusOriginal);
    if (!indiceAtual) indiceAtual = 1;

    const destinoAtual = baseDestino(raw, indiceAtual);
    if (!destinoAtual) return null;

    const proximoDestino = baseDestino(raw, indiceAtual + 1);

    return {
      protocolo,
      motorista,
      placa,
      status: statusOriginal,
      servico: String(raw.servico || '').trim(),
      texto: proximoDestino
        ? `AG DESCARGA NO ${numero2(indiceAtual)}º DESTINO - ${destinoAtual}`
        : `AG DESCARGA NO ULTIMO DESTINO - ${destinoAtual}`
    };
  }

  // Estados operacionais oficiais que não geram report de posicionamento,
  // mas precisam aparecer na passagem de turno.
  const origem = String(raw.origem || '').trim();
  const textosAuxiliares = {
    'NA ORIGEM': origem ? `NA ORIGEM - ${origem}` : 'NA ORIGEM',
    'AG DESCARGA': 'AGUARDANDO DESCARGA',
    'PERNOITE': raw.reinicioPrevisto
      ? `PERNOITE - REINÍCIO PREVISTO: ${String(raw.reinicioPrevisto).trim()}`
      : 'PERNOITE - REINÍCIO PREVISTO NÃO INFORMADO; CONFIRMAR COM O MOTORISTA',
    'PERMITE': 'STATUS OPERACIONAL: PERMITE',
    'PARADO': 'VEÍCULO PARADO',
    'AG APRESENTACAO': 'AGUARDANDO APRESENTAÇÃO',
    'AG. APRESENTACAO': 'AGUARDANDO APRESENTAÇÃO'
  };

  if (textosAuxiliares[status]) {
    return {
      protocolo,
      motorista,
      placa,
      status: statusOriginal,
      servico: String(raw.servico || '').trim(),
      texto: textosAuxiliares[status]
    };
  }

  return null;
}

function normalizarObservacoes(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    const id = String(key || '').trim().toUpperCase();
    const nota = String(value == null ? '' : value).trim();
    if (id && nota) out[id] = nota;
  }
  return out;
}

function diagnosticarObservacoes(dados, rawNotas) {
  const notas = normalizarObservacoes(rawNotas);
  const ids = new Set((Array.isArray(dados) ? dados : [])
    .map(d => String(d?.travelId || '').trim().toUpperCase()).filter(Boolean));
  const ativos = Object.keys(notas).filter(id => id !== 'GERAL' && ids.has(id));
  const naoAtivos = Object.keys(notas).filter(id => id !== 'GERAL' && !ids.has(id));
  return {
    notas,
    total: Object.keys(notas).length,
    geral: !!notas.GERAL,
    ativos,
    naoAtivos
  };
}

function montarChecklist(dados, state, observacoes = {}, handoffText = '') {
  const notas = normalizarObservacoes(observacoes);
  const itens = [];
  for (const raw of Array.isArray(dados) ? dados : []) {
    const item = linhaOperacionalChecklist(raw, state);
    if (item) itens.push(item);
  }

  const linhas = ['🔶 CHECK LIST 🔶', '🟣PETLOVE🟣', ''];
  if (!itens.length) {
    linhas.push('SEM VIAGENS ATIVAS PARA PASSAGEM DE TURNO.');
    if (notas.GERAL) linhas.push('', '📝 OBS GERAIS:', notas.GERAL);
    return linhas.join('\n');
  }

  for (let i = 0; i < itens.length; i++) {
    const item = itens[i];
    linhas.push(`${item.protocolo} - ${item.motorista}`, item.texto);
    const nota = notas[String(item.protocolo).trim().toUpperCase()] || '';
    if (nota) linhas.push(`📝 OBS ${item.protocolo}: ${nota}`);
    if (i < itens.length - 1) linhas.push('');
  }

  if (notas.GERAL) linhas.push('', '📝 OBS GERAIS:', notas.GERAL);
  if (handoffText) linhas.push('', handoffText);
  return linhas.join('\n');
}

function esc(v) {
  return String(v || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function capturarResumoAtivo(browserContext, dados, state, log) {
  const itens = (Array.isArray(dados) ? dados : [])
    .map(raw => linhaOperacionalChecklist(raw, state))
    .filter(Boolean);

  if (!itens.length) return null;

  const filePath = path.join(
    os.tmpdir(),
    `petlove-checklist-${Date.now()}.jpg`
  );

  let page = null;

  try {
    page = await browserContext.newPage();

    const rows = itens.map(item => `
      <tr>
        <td>${esc(item.protocolo)}</td>
        <td>${esc(String(item.status).toUpperCase() === 'PERNOITE' ? item.texto : item.status)}</td>
        <td>${esc(item.motorista)}</td>
        <td>${esc(item.placa)}</td>
        <td>${esc(item.servico)}</td>
      </tr>
    `).join('');

    await page.setContent(`
      <!doctype html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: Arial, sans-serif; margin: 0; background: #ffffff; }
          .card { padding: 18px; width: 1450px; box-sizing: border-box; }
          .title { font-size: 22px; font-weight: 700; margin-bottom: 14px; }
          table { border-collapse: collapse; width: 100%; font-size: 16px; }
          th, td { border: 1px solid #d0d7de; padding: 10px 12px; text-align: left; vertical-align: top; }
          th { background: #f3f4f6; font-weight: 700; }
          td:nth-child(1), th:nth-child(1) { width: 110px; }
          td:nth-child(2), th:nth-child(2) { width: 180px; }
          td:nth-child(4), th:nth-child(4) { width: 120px; }
        </style>
      </head>
      <body>
        <div id="card" class="card">
          <div class="title">PETLOVE - VIAGENS ATIVAS</div>
          <table>
            <thead>
              <tr>
                <th>PROTOCOLO</th>
                <th>STATUS</th>
                <th>MOTORISTA</th>
                <th>PLACA</th>
                <th>SERVIÇO</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </body>
      </html>
    `, { waitUntil: 'domcontentloaded' });

    await page.locator('#card').screenshot({
      path: filePath,
      type: 'jpeg',
      quality: 90
    });
    return filePath;
  } catch (e) {
    log(`ℹ️ Não consegui gerar o quadro das viagens ativas para o checklist: ${e.message || e}`);
    try { fs.unlinkSync(filePath); } catch {}
    return null;
  } finally {
    if (page) await page.close().catch(() => null);
  }
}

function limparArquivo(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
}

async function aguardarTextoChecklistConfirmado(page, idsAntes, timeoutMs = 18000) {
  const limite = Date.now() + timeoutMs;

  while (Date.now() < limite) {
    const msgs = await listarMensagensAtuais(page).catch(() => []);

    for (const msg of msgs) {
      if (!msg?.dataId || idsAntes.has(msg.dataId)) continue;
      if (msg.direcao !== 'out') continue;

      const txt = String(msg.texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();

      if (txt.includes('CHECK LIST') && txt.includes('PETLOVE')) {
        return msg;
      }
    }

    await esperar(350);
  }

  return null;
}

async function executarChecklistFimTurno({
  browserContext,
  whatsappPage,
  config,
  state,
  log
}) {
  log('======= INÍCIO DO CHECK LIST PETLOVE =======');

  const dados = await buscarViagens(
    null,
    config,
    log
  );

  // Consulta as OBS no mesmo turno do envio, sem as gravar/alterar.
  // Caso não haja notas, informa explicitamente no log: não omitir silenciosamente.
  const { buscarObsChecklist } = require('./sheets');
  let respostaObs;
  try {
    respostaObs = await buscarObsChecklist(config, log);
  } catch (err) {
    log(`⚠️ Checklist: não foi possível consultar as observações: ${err.message || err}. ` +
      'O resumo das viagens prosseguirá sem notas; confira a passagem de turno manualmente.');
    respostaObs = { notas: {} };
  }
  const auditObs = diagnosticarObservacoes(dados, respostaObs?.notas);
  const nomes = auditObs.ativos.length ? auditObs.ativos.join(', ') : 'nenhum';
  log(`📝 Checklist OBS: dia da API=${String(respostaObs?.day || 'não informado')}; ` +
    `${auditObs.total} nota(s) não vazia(s); gerais=${auditObs.geral ? 'sim' : 'não'}; ` +
    `protocolos ativos com nota=${nomes}.`);
  if (auditObs.naoAtivos.length) {
    log(`⚠️ Checklist: há OBS de protocolos fora das viagens ativas (${auditObs.naoAtivos.join(', ')}). ` +
      'Essas notas não foram incluídas automaticamente; confira a programação.');
  }
  if (!auditObs.total) {
    log('⚠️ Checklist: a API não retornou nenhuma observação para hoje. ' +
      'Se foram salvas notas no dashboard, confira a aba CHECKLIST_OBSERVACOES e o dia da API.');
  }
  const handoff = confirmedHandoffSection({ stateFile: config.arquivos.estado, trips: dados });
  log(`📋 Passagem de turno: ${handoff.count} ponto(s) de atenção revisado(s) incluído(s) no checklist.`);
  const texto = montarChecklist(dados, state, auditObs.notas, handoff.text);
  const grupo = config.checklist.grupo;

  let screenshot = await capturarResumoAtivo(
    browserContext,
    dados,
    state,
    log
  );

  await executarOperacaoWhatsapp(whatsappPage,config,{timeoutMs:config.whatsapp?.timeoutOperacaoMs||60000},()=>esperarWhatsApp(
    whatsappPage,
    config,
    log
  ));

  let comImagem = false;

  if (screenshot) {
    try {
      // O checklist não usa mais legenda de mídia. O WhatsApp mudou a prévia
      // e, em algumas versões, a legenda não é localizada ou a imagem cai em
      // um fluxo semelhante ao de figurinha. Enviamos a captura como JPEG
      // normal e o texto como uma mensagem independente logo em seguida.
      await enviarFotoChecklist(
        whatsappPage,
        grupo,
        screenshot,
        config,
        log
      );

      comImagem = true;
      limparArquivo(screenshot);
      screenshot = null;
    } catch (e) {
      log(
        `⚠️ Não consegui confirmar a foto do checklist (${e.message || e}). ` +
        'A prévia já teve uma tentativa local de recuperação; o texto será enviado sem recarregar o WhatsApp.'
      );
      limparArquivo(screenshot);
      screenshot = null;
      // NÃO dar F5 aqui. A rotina de foto já fecha a prévia nos casos em que
      // nenhum botão apareceu. Se houve clique sem confirmação, o envio é
      // INCERTO: jamais reanexar automaticamente (risco de foto duplicada).
      // enviarMensagem abrirá/verificará o grupo antes de enviar o texto.
    }
  }

  // O texto é sempre enviado em uma bolha própria. Antes do envio guardamos
  // os IDs atuais e só concluímos o checklist quando a nova bolha de texto
  // realmente aparecer no chat. Isso impede o modo --checklist de fechar o
  // navegador enquanto o WhatsApp ainda está processando o envio.
  const idsAntesTexto = new Set(
    (await listarMensagensAtuais(whatsappPage).catch(() => []))
      .map(m => m.dataId)
      .filter(Boolean)
  );

  await enviarMensagem(
    whatsappPage,
    grupo,
    texto,
    config,
    log
  );

  const textoConfirmado = await aguardarTextoChecklistConfirmado(
    whatsappPage,
    idsAntesTexto,
    18000
  );

  if (!textoConfirmado) {
    // enviarMensagem já confirmou o envio pelo esvaziamento do composer.
    // O leitor DOM de bolhas pode falhar quando o WhatsApp virtualiza mensagens,
    // quando a direção do balão não é identificada ou o data-id muda.
    // Não tratar esse segundo sinal inconclusivo como motivo de reenvio.
    log('⚠️ Checklist: o WhatsApp confirmou o envio pelo composer, mas o leitor ' +
      'de bolhas não identificou a mensagem. NÃO reenviar automaticamente; ' +
      'confira visualmente o grupo.');
  } else {
    log('✅ Texto do checklist também confirmado no histórico do chat.');
  }

  // Margem final para o WhatsApp concluir upload/sincronização antes que o
  // processo manual possa encerrar e fechar o Chromium.
  await esperar(6000);

  log(
    comImagem
      ? `✅ Check list enviado para "${grupo}" com FOTO normal + texto.`
      : `✅ Check list enviado para "${grupo}" em texto.`
  );

  return { ok: true, comImagem, texto, confirmacaoVisual: !!textoConfirmado,
    observacoes: { total: auditObs.total, geral: auditObs.geral,
      ativos: auditObs.ativos, naoAtivos: auditObs.naoAtivos } };
}

module.exports = {
  extrairNumeroDestino,
  linhaOperacionalChecklist,
  montarChecklist,
  normalizarObservacoes,
  diagnosticarObservacoes,
  capturarResumoAtivo,
  executarChecklistFimTurno
};
