const { esperar } = require('../lib/utils');
const { AsyncLocalStorage } = require('async_hooks');
const whatsappOperationContext = new AsyncLocalStorage();

function verificarPrazoWhatsapp() {
  const op = whatsappOperationContext.getStore();
  if (op && Date.now() >= op.deadlineMs) {
    const error = new Error('Prazo da operação WhatsApp encerrado.');
    error.code = op.sendStarted ? 'WHATSAPP_SEND_UNCERTAIN' : 'WHATSAPP_PRE_SEND';
    throw error;
  }
}

function timeoutWhatsapp(ms) {
  verificarPrazoWhatsapp();
  const op = whatsappOperationContext.getStore();
  return op ? Math.max(1, Math.min(ms, op.deadlineMs - Date.now())) : ms;
}

async function esperarOperacao(ms) {
  verificarPrazoWhatsapp();
  await esperar(timeoutWhatsapp(ms));
  verificarPrazoWhatsapp();
}

async function iniciarEnvioWhatsapp(acao, antesDoEnvio) {
  verificarPrazoWhatsapp();
  const op = whatsappOperationContext.getStore();
  const callback = antesDoEnvio || op?.options?.onBeforeSend;
  if (typeof callback === 'function' && !op?.notifiedCallbacks.has(callback)) {
    await callback();
    op?.notifiedCallbacks.add(callback);
  }
  verificarPrazoWhatsapp();
  // A partir da chamada de click/Enter, um erro já não comprova ausência de
  // envio. Nunca repetir o clique automaticamente nessa situação.
  if (op) op.sendStarted = true;
  return acao();
}

async function executarOperacaoWhatsapp(page, config, options, job) {
  const inherited = whatsappOperationContext.getStore();
  if (inherited?.page === page) return job();
  const opts = options || {};
  const escolhido = Number(opts.timeoutMs ?? config?.whatsapp?.timeoutOperacaoMs ?? config?.whatsapp?.operationTimeoutMs ?? 90000);
  const timeout = Number.isFinite(escolhido) && escolhido > 0 ? escolhido : 90000;
  const absoluto = opts.deadline instanceof Date ? opts.deadline.getTime() : Number(opts.deadline);
  const op = {
    page, options: opts, sendStarted: false, notifiedCallbacks: new Set(),
    deadlineMs: Math.min(Date.now() + timeout, Number.isFinite(absoluto) && absoluto > 0 ? absoluto : Infinity)
  };
  return whatsappOperationContext.run(op, () => withWhatsappLock(page, async () => {
    try {
      verificarPrazoWhatsapp();
      return await job();
    } catch (error) {
      const e = error instanceof Error ? error : new Error(String(error));
      if (e.code && !String(e.code).startsWith('WHATSAPP_')) e.originalCode = e.code;
      e.code = op.sendStarted ? 'WHATSAPP_SEND_UNCERTAIN' : 'WHATSAPP_PRE_SEND';
      throw e;
    }
  }));
}

async function esperarWhatsApp(page, config, log) {
  if (!page.url().includes('web.whatsapp.com')) {
    await page.goto(config.urls.whatsapp, { waitUntil: 'domcontentloaded', timeout: timeoutWhatsapp(60000) }).catch(() => null);
  }

  let avisou = false;
  while (true) {
    verificarPrazoWhatsapp();
    const side = page.locator('#side');
    if (await side.isVisible().catch(() => false)) {
      if (avisou) log('✅ WhatsApp Web disponível.');
      return;
    }
    if (!avisou) {
      log('⚠️ Aguardando WhatsApp Web. Se aparecer QR Code, vincule o aparelho; a sessão ficará salva no perfil deste robô.');
      avisou = true;
    }
    await esperarOperacao(2000);
  }
}

async function localizarPesquisaVisivel(page) {
  const side = page.locator('#side');
  if (!(await side.isVisible().catch(() => false))) return null;

  const candidatos = [
    'div[contenteditable="true"][aria-label*="Pesquisar"]',
    'div[contenteditable="true"][aria-label*="Search"]',
    'div[role="textbox"][aria-label*="Pesquisar"]',
    'div[role="textbox"][aria-label*="Search"]',
    'input[placeholder*="Pesquisar"]',
    'input[placeholder*="Search"]',
    'div[contenteditable="true"][role="textbox"]',
    'input[type="text"]'
  ];

  for (const sel of candidatos) {
    const all = side.locator(sel);
    for (let i = 0; i < await all.count().catch(() => 0); i++) {
      if (await all.nth(i).isVisible().catch(() => false)) return all.nth(i);
    }
  }

  return null;
}

async function tentarVoltarParaListaConversas(page) {
  const seletores = [
    '#side button[aria-label="Voltar"]',
    '#side button[aria-label="Back"]',
    '#side [role="button"][aria-label="Voltar"]',
    '#side [role="button"][aria-label="Back"]',
    '#side [data-icon="back"]',
    '#side [data-testid="search-input-container"] button'
  ];

  for (const sel of seletores) {
    const itens = page.locator(sel);
    for (let i = 0; i < await itens.count().catch(() => 0); i++) {
      const item = itens.nth(i);
      if (!(await item.isVisible().catch(() => false))) continue;
      await item.click({ force: true }).catch(() => null);
      await esperarOperacao(350);
      if (await localizarPesquisaVisivel(page)) return true;
    }
  }

  return false;
}

async function acharPesquisa(page, config = null, log = () => {}) {
  const side = page.locator('#side');
  await side.waitFor({ state: 'visible', timeout: 15000 });

  let pesquisa = await localizarPesquisaVisivel(page);
  if (pesquisa) return pesquisa;

  // A busca de evidências pode deixar o WhatsApp em um estado intermediário
  // (histórico rolado, citação aberta ou busca lateral fechada). Tentamos
  // primeiro recuperar a interface sem recarregar a sessão.
  await page.bringToFront().catch(() => null);
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Escape').catch(() => null);
    await esperarOperacao(250);
    pesquisa = await localizarPesquisaVisivel(page);
    if (pesquisa) return pesquisa;
  }

  await tentarVoltarParaListaConversas(page).catch(() => false);
  pesquisa = await localizarPesquisaVisivel(page);
  if (pesquisa) return pesquisa;

  // Última barreira de auto-recuperação: recarrega apenas o WhatsApp Web.
  // A sessão permanece no perfil persistente e nenhuma mensagem é enviada
  // durante esta recuperação.
  if (config && config.urls && config.urls.whatsapp) {
    log('♻️ Interface do WhatsApp ficou fora do estado esperado. Recarregando o WhatsApp antes de continuar.');

    await page.goto(config.urls.whatsapp, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutWhatsapp(60000)
    }).catch(() => null);

    await esperarWhatsApp(page, config, log);
    await esperarOperacao(1000);

    pesquisa = await localizarPesquisaVisivel(page);
    if (pesquisa) {
      log('✅ Interface do WhatsApp recuperada.');
      return pesquisa;
    }
  }

  throw new Error('Campo de pesquisa de conversas do WhatsApp não encontrado mesmo após tentativa de recuperação.');
}

async function confirmarGrupo(page, grupo) {
  const main = page.locator('#main');
  if (!(await main.isVisible().catch(() => false))) return false;
  const header = main.locator('header');

  const texto = header.getByText(grupo, { exact: true });
  if (await texto.count() && await texto.first().isVisible().catch(() => false)) return true;

  const titles = header.locator('[title]');
  for (let i = 0; i < await titles.count(); i++) {
    const title = await titles.nth(i).getAttribute('title').catch(() => null);
    if (String(title || '').trim() === grupo) return true;
  }
  return false;
}

async function abrirGrupo(page, grupo, config, log) {
  await esperarWhatsApp(page, config, log);

  // O WhatsApp Web pode postergar a renderização quando fica em segundo plano.
  // Sempre trazemos a aba para frente antes de abrir/ler um grupo.
  await page.bringToFront().catch(() => null);
  await esperarOperacao(250);

  if (await confirmarGrupo(page, grupo)) return;

  await page.keyboard.press('Escape').catch(() => null);
  await esperarOperacao(250);

  const pesquisa = await acharPesquisa(page, config, log);
  await pesquisa.click();
  await pesquisa.fill('');
  await pesquisa.fill(grupo);

  const limite = Date.now() + 12000;
  while (Date.now() < limite) {
    const encontrados = page.getByText(grupo, { exact: true });
    for (let i = 0; i < await encontrados.count().catch(() => 0); i++) {
      const item = encontrados.nth(i);
      if (!(await item.isVisible().catch(() => false))) continue;

      const alvos = [
        item,
        item.locator('xpath=ancestor::*[@role="row"][1]'),
        item.locator('xpath=ancestor::*[@data-testid="cell-frame-container"][1]')
      ];

      for (const alvo of alvos) {
        if (!(await alvo.count().catch(() => 0))) continue;
        if (!(await alvo.first().isVisible().catch(() => false))) continue;
        await alvo.first().click().catch(() => null);
        await esperarOperacao(700);
        if (await confirmarGrupo(page, grupo)) return;
      }
    }
    await esperarOperacao(350);
  }

  throw new Error(`Não foi possível abrir o grupo "${grupo}" após aguardar a pesquisa carregar.`);
}

async function acharCampoMensagem(page) {
  const candidatos = [
    'footer [data-testid="conversation-compose-box-input"]',
    'footer div[contenteditable="true"][aria-label*="Digite"]',
    'footer div[contenteditable="true"][aria-label*="Type"]',
    'footer div[contenteditable="true"]'
  ];
  for (const sel of candidatos) {
    const loc = page.locator(sel).last();
    if (await loc.count() && await loc.isVisible().catch(() => false)) return loc;
  }
  throw new Error('Caixa de mensagem do WhatsApp não encontrada.');
}

async function encontrarBotaoEnviar(page) {
  const seletores = [
    'footer button[aria-label="Enviar"]',
    'footer button[aria-label="Send"]',
    'footer [role="button"][aria-label="Enviar"]',
    'footer [role="button"][aria-label="Send"]',
    'footer [data-testid="compose-btn-send"]',
    'footer button:has([data-icon*="send"])',
    'footer [role="button"]:has([data-icon*="send"])'
  ];

  const limite = Date.now() + 10000;
  while (Date.now() < limite) {
    for (const sel of seletores) {
      const all = page.locator(sel);
      for (let i = 0; i < await all.count(); i++) {
        if (await all.nth(i).isVisible().catch(() => false)) return all.nth(i);
      }
    }
    await esperarOperacao(250);
  }
  throw new Error('Botão Enviar do WhatsApp não encontrado.');
}

async function limparComposer(page, campo) {
  await campo.click({ force: true });
  await campo.focus();
  await campo.fill('');
  await page.keyboard.press('Control+A').catch(() => null);
  await page.keyboard.press('Backspace').catch(() => null);
}

function nomeMencaoNormalizado(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^[@~\s]+/, '')
    .replace(/^Talvez\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

async function encontrarOpcaoMencao(page, nome) {
  const esperado = nomeMencaoNormalizado(nome);
  const limite = Date.now() + 8000;

  while (Date.now() < limite) {
    const botoes = page.locator('button:has([data-testid="contact-mention-list-item"])');

    for (let i = 0; i < await botoes.count().catch(() => 0); i++) {
      const botao = botoes.nth(i);
      if (!(await botao.isVisible().catch(() => false))) continue;

      const secundario = await botao.locator('[data-testid="mention-secondary"]').innerText().catch(() => '');
      const primario = await botao.locator('[data-testid="mention-primary"]').innerText().catch(() => '');
      const a = nomeMencaoNormalizado(secundario);
      const b = nomeMencaoNormalizado(primario);

      if (a === esperado || b === esperado || a.includes(esperado) || b.includes(esperado)) {
        return botao;
      }
    }

    await esperarOperacao(200);
  }

  return null;
}

async function confirmarMencaoReal(campo, nome) {
  const esperado = nomeMencaoNormalizado(nome);
  const entidades = campo.locator('[data-app-text-template]');

  for (let i = 0; i < await entidades.count().catch(() => 0); i++) {
    const el = entidades.nth(i);
    const texto = await el.innerText().catch(() => '');
    const template = await el.getAttribute('data-app-text-template').catch(() => null);
    const atual = nomeMencaoNormalizado(texto);

    if (template && (atual === esperado || atual.includes(esperado))) {
      return { ok: true, template, texto };
    }
  }

  return { ok: false, template: null, texto: '' };
}

async function limparGatilhoMencaoResidual(page, campo, termo) {
  const gatilho = `@${termo}`;

  await campo.focus();
  await page.keyboard.press('Control+End').catch(() => page.keyboard.press('End'));
  await esperarOperacao(100);

  let texto = await campo.innerText().catch(() => '');
  if (String(texto || '').toLowerCase().trimEnd().endsWith(gatilho.toLowerCase())) {
    for (let i = 0; i < gatilho.length; i++) {
      await page.keyboard.press('Backspace');
    }

    texto = await campo.innerText().catch(() => '');
    if (/\s$/.test(String(texto || ''))) {
      await page.keyboard.press('Backspace').catch(() => null);
    }
    await esperarOperacao(120);
  }

  texto = await campo.innerText().catch(() => '');
  if (String(texto || '').toLowerCase().includes(gatilho.toLowerCase())) {
    throw new Error(`O gatilho de menção "${gatilho}" permaneceu no composer. Mensagem cancelada.`);
  }
}

async function digitarDepoisDaMencao(page, texto) {
  const linhas = String(texto || '')
    .replace(/\r\n/g, '\n')
    .split('\n');

  for (let i = 0; i < linhas.length; i++) {
    if (linhas[i]) {
      await page.keyboard.insertText(linhas[i]);
    }

    if (i < linhas.length - 1) {
      // No WhatsApp, Enter envia.
      // Shift+Enter cria uma nova linha.
      await page.keyboard.press('Shift+Enter');
      await esperarOperacao(80);
    }
  }
}

async function preencherTextoComMencao(page, campo, { antes = '', nome, depois = '' }) {
  await limparComposer(page, campo);

  // Nesta versão não vamos inserir texto antes da menção.
  // A menção será sempre o primeiro elemento da mensagem.
  if (String(antes || '').trim()) {
    throw new Error(
      'Esta versão da automação espera a menção no início da mensagem.'
    );
  }

  const primeiraPalavra =
    String(nome || '').trim().split(/\s+/)[0] ||
    String(nome || '').trim();

  const termo = primeiraPalavra
    .slice(0, Math.min(3, primeiraPalavra.length))
    .toLowerCase();

  await campo.click({ force: true });
  await campo.focus();

  // Digita como usuário para abrir a lista real de menções.
  await campo.pressSequentially(`@${termo}`, {
    delay: 100
  });

  const opcao = await encontrarOpcaoMencao(page, nome);

  if (!opcao) {
    await limparComposer(page, campo);

    throw new Error(
      `Não encontrei "${nome}" na lista real de menções do WhatsApp. Mensagem cancelada.`
    );
  }

  // Clique real na sugestão.
  await opcao.click();

  await esperarOperacao(500);

  // Primeiro confirmamos que o WhatsApp realmente criou
  // a entidade especial da menção.
  let mencao = await confirmarMencaoReal(campo, nome);

  if (!mencao.ok) {
    await limparComposer(page, campo);

    throw new Error(
      `O WhatsApp não transformou "${nome}" em uma menção real.`
    );
  }

  /*
   * IMPORTANTE:
   *
   * Não usamos Control+End, Home, fill ou manipulação do DOM.
   * Depois que uma menção é selecionada, o WhatsApp posiciona
   * naturalmente o cursor logo após ela.
   *
   * A partir daqui digitamos como uma pessoa faria.
   */

  if (depois) {
    await digitarDepoisDaMencao(page, depois);
  }

  await esperarOperacao(500);

  // Confirma novamente que escrever o restante da mensagem
  // não destruiu a entidade da menção.
  mencao = await confirmarMencaoReal(campo, nome);

  if (!mencao.ok) {
    await limparComposer(page, campo);

    throw new Error(
      `A menção real de "${nome}" desapareceu depois de digitar o restante da mensagem.`
    );
  }

  // Validação simples do texto.
  const textoFinal = String(
    await campo.innerText().catch(() => '') || ''
  );

  const normalizadoFinal = textoFinal
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  const linhasDepois = String(depois || '')
    .split('\n')
    .map(x => x.trim())
    .filter(Boolean);

  // Pegamos uma linha significativa, em vez de comparar
  // literalmente as quebras de linha do editor do WhatsApp.
  const trechoEsperado = linhasDepois.length
    ? linhasDepois[linhasDepois.length - 1]
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
    : '';

  if (
    trechoEsperado &&
    !normalizadoFinal.includes(
      trechoEsperado.slice(
        0,
        Math.min(trechoEsperado.length, 45)
      )
    )
  ) {
    throw new Error(
      'O texto após a menção não apareceu corretamente no composer.'
    );
  }

  return mencao;
}

function normalizarTextoConfirmacao(v) {
  return String(v || '')
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function fragmentoConfirmacaoMencao(partes) {
  const depois = normalizarTextoConfirmacao(partes?.depois || '');
  if (depois.length >= 12) return depois.slice(0, Math.min(90, depois.length));

  const antes = normalizarTextoConfirmacao(partes?.antes || '');
  return antes.slice(0, Math.min(90, antes.length));
}

async function aguardarMensagemNova(page, idsAntes, fragmento, timeoutMs = 8000) {
  const limite = Date.now() + timeoutMs;
  const alvo = normalizarTextoConfirmacao(fragmento);

  while (Date.now() < limite) {
    const msgs = await listarMensagensAtuais(page).catch(() => []);
    for (const msg of msgs) {
      if (!msg?.dataId || idsAntes.has(msg.dataId)) continue;
      if (msg.direcao !== 'out') continue;

      const txt = normalizarTextoConfirmacao(msg.texto || '');
      if (!alvo || txt.includes(alvo)) {
        return msg;
      }
    }

    await esperarOperacao(300);
  }

  return null;
}

async function confirmarEnvio(page, campo) {
  const limite = Date.now() + 10000;
  while (Date.now() < limite) {
    verificarPrazoWhatsapp();
    try {
      const visivel = typeof campo.isVisible !== 'function' || await campo.isVisible();
      if (visivel) {
        const texto = await campo.innerText({ timeout: timeoutWhatsapp(1500) });
        if (!String(texto || '').trim()) return true;
      }
    } catch (_) {
      // DOM desconectado ou leitura falha não comprovam que o campo esvaziou.
    }
    await esperarOperacao(250);
  }
  return false;
}

async function enviarMensagem(page, grupo, texto, config, log, options = {}) {
  await abrirGrupo(page, grupo, config, log);
  if (!(await confirmarGrupo(page, grupo))) {
    throw new Error('Grupo não confirmado antes do envio.');
  }

  const idsAntes = new Set((await listarMensagensAtuais(page)).map(m => m.dataId));

  const campo = await acharCampoMensagem(page);
  await limparComposer(page, campo);
  await campo.fill(texto);
  await esperarOperacao(250);

  if (!(await confirmarGrupo(page, grupo))) {
    await campo.fill('');
    throw new Error('Grupo deixou de estar confirmado antes do envio.');
  }

  const botao = await encontrarBotaoEnviar(page);
  await iniciarEnvioWhatsapp(() => botao.click({ timeout: timeoutWhatsapp(5000) }), options.onBeforeSend);

  if (!(await confirmarEnvio(page, campo))) {
    const bolha = await aguardarMensagemNova(page, idsAntes, texto, timeoutWhatsapp(3000));
    if (!bolha) throw new Error('Envio da mensagem inconclusivo; não repetir automaticamente.');
  }

  // Pequena margem para o WhatsApp concluir o envio antes de trocarmos de aba/grupo.
  // Em produção o navegador permanece aberto, mas essa espera evita corridas de UI.
  await esperarOperacao(2000);

  log(`✅ Mensagem enviada para "${grupo}".`);
}

async function enviarMensagemComMencao(page, grupo, partes, config, log, options = {}) {
  await abrirGrupo(page, grupo, config, log);
  if (!(await confirmarGrupo(page, grupo))) throw new Error('Grupo não confirmado antes da mensagem com menção.');
  const idsAntes = new Set((await listarMensagensAtuais(page)).map(m => m.dataId));
  const fragmento = fragmentoConfirmacaoMencao(partes);
  const campo = await acharCampoMensagem(page);
  const mencao = await preencherTextoComMencao(page, campo, partes);
  log('✅ Menção real confirmada no composer (' + mencao.template + ').');
  await esperarOperacao(250);
  if (!(await confirmarMencaoReal(campo, partes.nome)).ok) {
    await limparComposer(page, campo);
    throw new Error('A menção deixou de ser uma entidade real antes do envio.');
  }
  if (!(await confirmarGrupo(page, grupo))) {
    await limparComposer(page, campo);
    throw new Error('Grupo deixou de estar confirmado antes do envio com menção.');
  }
  const botao = await encontrarBotaoEnviar(page);
  await iniciarEnvioWhatsapp(() => botao.click({ timeout: timeoutWhatsapp(5000) }), options.onBeforeSend);
  if (await confirmarEnvio(page, campo)) {
    log('✅ Mensagem com menção aceita pelo WhatsApp; campo de mensagem esvaziou.');
    return;
  }
  if (await aguardarMensagemNova(page, idsAntes, fragmento, timeoutWhatsapp(3000))) {
    log('✅ Mensagem com menção confirmada pela nova bolha de saída.');
    return;
  }
  // Mesmo que o campo ainda pareça preenchido, o primeiro clique pode ter
  // enviado. Não reconstruir a mensagem nem usar Enter numa entrega ambígua.
  throw new Error('Envio com menção inconclusivo; não haverá novo clique nem fallback Enter.');
}

async function listarMensagensAtuais(page) {
  return await page.evaluate(() => {
    const main = document.querySelector('#main');
    if (!main) return [];

    const roots = Array.from(
      main.querySelectorAll('[data-testid="msg-container"]')
    );

    const saida = [];
    const vistos = new Set();

    function removerCitacoes(clone) {
      clone.querySelectorAll([
        '[data-testid="quoted-message"]',
        '[data-testid*="quoted"]',
        '[aria-label*="Quoted"]',
        '[aria-label*="quoted"]',
        '[aria-label*="Respondendo"]',
        '[aria-label*="Replying"]',
        '[data-icon="quoted"]'
      ].join(',')).forEach(n => n.remove());
    }

    function extrairTexto(container) {
      const clone = container.cloneNode(true);

      removerCitacoes(clone);

      const spans = Array.from(
        clone.querySelectorAll(
          '[data-testid="selectable-text"], span.selectable-text'
        )
      );

      let texto = spans
        .map(s => s.innerText || s.textContent || '')
        .filter(Boolean)
        .join('\n')
        .trim();

      if (!texto) {
        texto = (clone.innerText || clone.textContent || '').trim();
      }

      return texto;
    }

    for (const container of roots) {
      const dataNode =
        container.closest('[data-testid^="conv-msg-"][data-id]') ||
        container.closest('[data-id]');

      const dataId = dataNode
        ? (dataNode.getAttribute('data-id') || '')
        : '';

      if (!dataId || vistos.has(dataId)) continue;

      vistos.add(dataId);

      let preNode = null;

      for (const m of Array.from(
        container.querySelectorAll('[data-pre-plain-text]')
      )) {
        if (!m.closest('[data-testid="quoted-message"]')) {
          preNode = m;
          break;
        }
      }

      const pre = preNode
        ? (preNode.getAttribute('data-pre-plain-text') || '')
        : '';

      const texto = extrairTexto(container);

      const imagens = Array.from(
        container.querySelectorAll('img')
      ).filter(img => {
        const src = img.currentSrc || img.src || '';
        if (!src) return false;

        const w = Math.max(
          Number(img.getAttribute('width')) || 0,
          Number(img.width) || 0,
          Number(img.naturalWidth) || 0
        );

        const h = Math.max(
          Number(img.getAttribute('height')) || 0,
          Number(img.height) || 0,
          Number(img.naturalHeight) || 0
        );
        // WhatsApp frequentemente usa miniatura lazy-load sem width/height
        // no HTML. As dimensões visíveis identificam a foto com mais segurança.
        const rect = img.getBoundingClientRect();
        const visibleW = Math.max(w, rect.width || 0);
        const visibleH = Math.max(h, rect.height || 0);

        // Fotos/evidências aparecem como miniaturas grandes.
        // Esse filtro evita contar ícones, emojis e avatares pequenos.
        return visibleW >= 80 && visibleH >= 60;
      });

      const temImagem = imagens.length > 0;
      const temAudio = !![...container.querySelectorAll('audio, [data-testid*="audio" i], [data-testid*="ptt" i], [data-testid*="voice" i], [aria-label*="mensagem de voz" i], [aria-label*="voice message" i]')]
        .find(node => !node.closest('[data-testid="quoted-message"]'));

      const ehSticker = !!container.querySelector(
        '[data-testid*="sticker" i], [data-icon*="sticker" i], ' +
        'img[alt*="sticker" i], img[alt*="figurinha" i]'
      );

      // Mensagens somente com foto também precisam entrar na leitura,
      // pois a etiqueta pode vir na mensagem imediatamente anterior/posterior.
      if (!texto && !temImagem && !temAudio) continue;

      let autor = '';

      const autorNode = container.querySelector('[data-testid="author"]');

      if (autorNode) {
        autor = (
          autorNode.innerText ||
          autorNode.textContent ||
          ''
        ).trim();
      }

      if (!autor && pre) {
        const m = pre.match(/^\[[^\]]+\]\s*(.*?):\s*$/);

        if (m) {
          autor = String(m[1] || '').trim();
        }
      }

      let direcao = 'unknown';

      if (
        container.querySelector(
          '[data-testid="tail-out"], [data-icon="tail-out"]'
        )
      ) {
        direcao = 'out';
      } else if (
        container.querySelector(
          '[data-testid="tail-in"], [data-icon="tail-in"]'
        )
      ) {
        direcao = 'in';
      } else if (container.closest('.message-out') || /^true_/i.test(dataId)) {
        direcao = 'out';
      } else if (container.closest('.message-in')) {
        direcao = 'in';
      } else if (
        container.querySelector(
          '[data-icon="msg-check"], ' +
          '[data-icon="msg-dblcheck"], ' +
          '[data-testid*="msg-check"], ' +
          '[data-testid*="msg-dblcheck"]'
        )
      ) {
        direcao = 'out';
      }

      const citacaoNode = container.querySelector('[data-testid="quoted-message"]');
      // A resposta mantém o texto próprio separado da citação. A citação só
      // ajuda a identificar placa/protocolo em pedidos sem esses dados no texto.
      const citacaoTexto = citacaoNode
        ? (citacaoNode.innerText || citacaoNode.textContent || '').trim().slice(0, 1200)
        : '';
      const citacaoTemImagem = !!(citacaoNode && Array.from(citacaoNode.querySelectorAll('img')).some(img => {
        const src = img.currentSrc || img.src || '';
        const w = Math.max(Number(img.width) || 0, Number(img.naturalWidth) || 0);
        const h = Math.max(Number(img.height) || 0, Number(img.naturalHeight) || 0);
        return !!src && w >= 60 && h >= 45;
      }));

      saida.push({
        dataId,
        pre,
        texto,
        autor,
        direcao,
        temCitacao: !!citacaoNode,
        citacaoTexto,
        citacaoTemImagem,
        temImagem,
        temAudio,
        ehSticker,
        quantidadeImagens: imagens.length,
        index: saida.length
      });
    }

    return saida;
  });
}

async function encontrarCampoLegendaMidia(page) {
  const seletores = [
    '[data-testid="media-caption-input-container"] div[contenteditable="true"]',
    'div[contenteditable="true"][aria-label*="legenda" i]',
    'div[contenteditable="true"][aria-label*="caption" i]'
  ];

  for (const sel of seletores) {
    const all = page.locator(sel);
    for (let i = 0; i < await all.count().catch(() => 0); i++) {
      const campo = all.nth(i);
      if (await campo.isVisible().catch(() => false)) return campo;
    }
  }

  return null;
}

async function encontrarBotaoEnviarMidia(page, timeoutMs = 15000) {
  const limite = Date.now() + timeoutMs;

  while (Date.now() < limite) {
    // Prioridade para o botão do editor de FOTO/VÍDEO. O WhatsApp muda
    // frequentemente os data-testid, por isso usamos também o ícone de envio
    // dentro de modal/editor, mas nunca o botão do composer normal no footer.
    const seletoresPrioritarios = [
      // WhatsApp Web (22/10/2026): o botão do editor agora é um DIV com
      // role="button" e aria-label="Enviar 1 item selecionado" (ou N itens).
      // O SVG tem <title>ic-send-filled</title>, sem atributo data-icon.
      '[role="button"][aria-label^="Enviar "][aria-label*=" selecionad"]',
      'button[aria-label^="Enviar "][aria-label*=" selecionad"]',
      '[role="button"][aria-label^="Send "][aria-label*=" selected"]',
      'button[aria-label^="Send "][aria-label*=" selected"]',
      '[role="button"]:has(svg title:text-is("ic-send-filled"))',
      'button:has(svg title:text-is("ic-send-filled"))',
      '[data-testid="media-editor-send"]',
      '[data-testid="media-editor"] [data-testid*="send" i]',
      '[data-testid="media-preview"] [data-testid*="send" i]',
      '[data-testid*="media" i] button:has([data-icon*="send" i])',
      '[data-testid*="media" i] [role="button"]:has([data-icon*="send" i])',
      '[data-testid*="media" i] button[aria-label="Enviar"]',
      '[data-testid*="media" i] button[aria-label="Send"]',
      '[data-testid*="media" i] [role="button"][aria-label="Enviar"]',
      '[data-testid*="media" i] [role="button"][aria-label="Send"]',
      '[role="dialog"] button[aria-label="Enviar"]',
      '[role="dialog"] button[aria-label="Send"]',
      '[role="dialog"] [role="button"][aria-label="Enviar"]',
      '[role="dialog"] [role="button"][aria-label="Send"]',
      '[aria-modal="true"] button[aria-label="Enviar"]',
      '[aria-modal="true"] button[aria-label="Send"]',
      '[aria-modal="true"] [role="button"][aria-label="Enviar"]',
      '[aria-modal="true"] [role="button"][aria-label="Send"]',
      '[role="dialog"] button:has([data-icon*="send" i])',
      '[role="dialog"] [role="button"]:has([data-icon*="send" i])',
      '[aria-modal="true"] button:has([data-icon*="send" i])',
      '[aria-modal="true"] [role="button"]:has([data-icon*="send" i])'
    ];

    for (const sel of seletoresPrioritarios) {
      const candidatos = page.locator(sel);
      const total = await candidatos.count().catch(() => 0);
      for (let i = total - 1; i >= 0; i--) {
        const b = candidatos.nth(i);
        if (!(await b.isVisible().catch(() => false))) continue;
        if (!(await b.isEnabled().catch(() => true))) continue;
        // Não clicar no Enviar de texto; o seletor do SVG só é aceito
        // enquanto a prévia de FOTO/VÍDEO realmente estiver aberta.
        const estaNoFooter = await b.evaluate(el => !!el.closest('footer')).catch(() => true);
        if (estaNoFooter) continue;
        if (sel.includes('svg title:')) {
          const previa = page.locator(
            '[data-testid="media-caption-input-container"], ' +
            '[data-testid="media-editor"], ' +
            '[data-testid="media-preview"], ' +
            '[aria-label="Remover anexo"]'
          );
          let previaAberta = false;
          for (let k = 0; k < await previa.count().catch(() => 0); k++) {
            if (await previa.nth(k).isVisible().catch(() => false)) {
              previaAberta = true;
              break;
            }
          }
          if (!previaAberta) continue;
        }
        return b;
      }
    }

    // Fallback moderno: alguns builds do WhatsApp colocam apenas o ícone
    // send-filled dentro de um div clicável no editor de mídia.
    const icones = page.locator(
      '[data-icon*="send" i], [data-testid*="send" i]'
    );
    const totalIcones = await icones.count().catch(() => 0);

    for (let i = totalIcones - 1; i >= 0; i--) {
      const icone = icones.nth(i);
      if (!(await icone.isVisible().catch(() => false))) continue;

      const alvo = icone.locator(
        'xpath=ancestor::*[self::button or @role="button"][1]'
      );

      if (!(await alvo.count().catch(() => 0))) continue;
      const b = alvo.first();
      if (!(await b.isVisible().catch(() => false))) continue;

      // Nunca usa o botão do composer de texto normal.
      const noFooter = await b.evaluate(el => !el.closest('footer')).catch(() => false);
      if (!noFooter) continue;

      if (!(await b.isEnabled().catch(() => true))) continue;
      return b;
    }

    // Último fallback: qualquer botão visível de envio fora do footer.
    const candidatos = page.locator(
      'button[aria-label="Enviar"], button[aria-label="Send"], ' +
      '[role="button"][aria-label="Enviar"], [role="button"][aria-label="Send"]'
    );

    const total = await candidatos.count().catch(() => 0);
    for (let i = total - 1; i >= 0; i--) {
      const b = candidatos.nth(i);
      if (!(await b.isVisible().catch(() => false))) continue;
      const noFooter = await b.evaluate(el => !el.closest('footer')).catch(() => false);
      if (!noFooter) continue;
      if (!(await b.isEnabled().catch(() => true))) continue;
      return b;
    }

    await esperarOperacao(250);
  }

  return null;
}

async function enviarImagem(page, grupo, caminhoArquivo, legenda, config, log, options = {}) {
  return await enviarFotoNormal(
    page,
    grupo,
    caminhoArquivo,
    { legenda: String(legenda || ''), permitirLegendaSeparada: true },
    config,
    log,
    options
  );
}

async function localizarBotaoAnexar(page) {
  const seletores = [
    'footer button[aria-label*="Anexar" i]',
    'footer [role="button"][aria-label*="Anexar" i]',
    'footer button[aria-label*="Attach" i]',
    'footer [role="button"][aria-label*="Attach" i]',
    'footer button[title*="Anexar" i]',
    'footer [data-testid="clip"]',
    'footer button:has([data-icon="plus-rounded"])',
    'footer [role="button"]:has([data-icon="plus-rounded"])',
    'footer [data-icon="plus-rounded"]'
  ];

  for (const sel of seletores) {
    const itens = page.locator(sel);
    const total = await itens.count().catch(() => 0);
    for (let i = 0; i < total; i++) {
      const item = itens.nth(i);
      if (await item.isVisible().catch(() => false)) return item;
    }
  }

  return null;
}

async function localizarOpcaoFotosVideos(page) {
  const textos = [
    /^Fotos e vídeos$/i,
    /^Fotos e videos$/i,
    /^Photos & videos$/i,
    /^Photos and videos$/i
  ];

  for (const rx of textos) {
    const itens = page.getByText(rx, { exact: true });
    const total = await itens.count().catch(() => 0);
    for (let i = 0; i < total; i++) {
      const item = itens.nth(i);
      if (await item.isVisible().catch(() => false)) return item;
    }
  }

  const seletores = [
    '[role="menuitem"]:has-text("Fotos e vídeos")',
    '[role="menuitem"]:has-text("Fotos e videos")',
    '[role="menuitem"]:has-text("Photos & videos")',
    '[role="menuitem"]:has-text("Photos and videos")'
  ];

  for (const sel of seletores) {
    const item = page.locator(sel).last();
    if (await item.isVisible().catch(() => false)) return item;
  }

  return null;
}

async function aguardarCampoLegendaMidia(page, timeoutMs = 15000) {
  const limite = Date.now() + timeoutMs;
  while (Date.now() < limite) {
    const campo = await encontrarCampoLegendaMidia(page);
    if (campo) return campo;
    await esperarOperacao(250);
  }
  return null;
}

async function cancelarPreviaMidia(page) {
  await page.keyboard.press('Escape').catch(() => null);
  await esperarOperacao(300);

  const botoesDescartar = [
    page.getByRole('button', { name: /Descartar|Discard/i }),
    page.getByText(/Descartar|Discard/i, { exact: true })
  ];

  for (const itens of botoesDescartar) {
    const total = await itens.count().catch(() => 0);
    for (let i = total - 1; i >= 0; i--) {
      const item = itens.nth(i);
      if (!(await item.isVisible().catch(() => false))) continue;
      await item.click({ force: true }).catch(() => null);
      await esperarOperacao(400);
      return;
    }
  }
}

async function selecionarFotoPeloMenu(page, caminhoArquivo) {
  const anexar = await localizarBotaoAnexar(page);
  if (!anexar) {
    throw new Error('Botão Anexar do WhatsApp não encontrado.');
  }

  await anexar.click({ force: true });
  await esperarOperacao(400);

  const fotosVideos = await localizarOpcaoFotosVideos(page);

  if (fotosVideos) {
    const chooserPromise = page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null);
    await fotosVideos.click({ force: true });
    const chooser = await chooserPromise;
    if (chooser) {
      await chooser.setFiles(caminhoArquivo);
      return 'menu-filechooser';
    }
  }

  // Algumas versões não disparam filechooser pelo item, mas criam o input
  // específico de Fotos e vídeos depois que o menu é aberto. Só aceitamos
  // inputs que suportem imagem E vídeo; o input de figurinha é descartado.
  const inputs = page.locator('input[type="file"]');
  const total = await inputs.count().catch(() => 0);

  for (let i = total - 1; i >= 0; i--) {
    const input = inputs.nth(i);
    const accept = String(await input.getAttribute('accept').catch(() => '') || '').toLowerCase();
    if (!accept.includes('image')) continue;
    if (!accept.includes('video')) continue;
    if (accept.includes('webp') && !accept.includes('mp4')) continue;

    await input.setInputFiles(caminhoArquivo);
    return 'menu-input-fotovideo';
  }

  throw new Error('Seletor "Fotos e vídeos" do WhatsApp não disponibilizou um input compatível.');
}

async function aguardarNovaFotoSaida(page, idsAntes, timeoutMs = 25000) {
  const limite = Date.now() + timeoutMs;

  while (Date.now() < limite) {
    const msgs = await listarMensagensAtuais(page).catch(() => []);
    for (const msg of msgs) {
      if (!msg?.dataId || idsAntes.has(msg.dataId)) continue;
      if (msg.direcao !== 'out') continue;
      if (!msg.temImagem) continue;
      if (msg.ehSticker) continue;
      return msg;
    }
    await esperarOperacao(350);
  }

  return null;
}

async function enviarFotoNormal(
  page,
  grupo,
  caminhoArquivo,
  { legenda = '', permitirLegendaSeparada = false, recuperarEditorUmaVez = false } = {},
  config,
  log,
  options = {}
) {
  await abrirGrupo(page, grupo, config, log);
  if (!(await confirmarGrupo(page, grupo))) {
    throw new Error('Grupo não confirmado antes do envio da foto.');
  }

  const idsAntes = new Set(
    (await listarMensagensAtuais(page).catch(() => []))
      .map(m => m.dataId)
      .filter(Boolean)
  );

  let legendaInserida = false;
  let botao = null;
  const totalTentativas = recuperarEditorUmaVez ? 2 : 1;
  for (let tentativa = 1; tentativa <= totalTentativas; tentativa++) {
    const metodo = await selecionarFotoPeloMenu(page, caminhoArquivo);
    log(`📎 Foto selecionada pelo fluxo de FOTO/VÍDEO do WhatsApp (${metodo}; tentativa ${tentativa}/${totalTentativas}).`);

    if (legenda) {
      const campoLegenda = await aguardarCampoLegendaMidia(page, 5000).catch(() => null);
      if (campoLegenda) {
        try {
          await campoLegenda.click({ force: true });
          await campoLegenda.fill(String(legenda));
          legendaInserida = true;
        } catch {
          try {
            await campoLegenda.focus();
            await page.keyboard.insertText(String(legenda));
            legendaInserida = true;
          } catch {}
        }
      }
    }

    // Em alguns builds o editor renderiza a imagem antes de criar o botão.
    // Não presumimos falha de upload antes desta espera adicional.
    botao = await encontrarBotaoEnviarMidia(page, recuperarEditorUmaVez ? 22000 : 15000);
    if (botao) break;

    // Nunca reanexar sem conferir se a imagem já apareceu no chat.
    const fotoInesperada = await aguardarNovaFotoSaida(page, idsAntes, 2000);
    if (fotoInesperada) {
      log(`✅ FOTO normal confirmada no chat de "${grupo}" sem novo clique de envio.`);
      return fotoInesperada;
    }

    if (tentativa < totalTentativas) {
      log('⚠️ Editor de mídia sem botão Enviar. Vou fechar somente a prévia e anexar a foto uma única vez, sem F5.');
      await cancelarPreviaMidia(page);
      await esperarOperacao(550);
      const fotoDepoisDoCancelamento = await aguardarNovaFotoSaida(page, idsAntes, 1500);
      if (fotoDepoisDoCancelamento) {
        log(`✅ FOTO normal confirmada no chat de "${grupo}" após fechar a prévia.`);
        return fotoDepoisDoCancelamento;
      }
      if (!(await confirmarGrupo(page, grupo))) {
        throw new Error('Prévia de mídia saiu do grupo esperado; não vou reanexar para evitar envio ao destinatário errado.');
      }
      continue;
    }
  }

  if (!botao) {
    await cancelarPreviaMidia(page);
    throw new Error('O editor de FOTO/VÍDEO não apresentou o botão Enviar após espera e uma reabertura segura da prévia.');
  }

  // Ajuda a diagnosticar futuros updates do WhatsApp sem registrar
  // nomes de contatos, mensagens ou conteúdo das imagens.
  const rotuloEnvioMidia = typeof botao.getAttribute === 'function'
    ? (await botao.getAttribute('aria-label').catch(() => '')) || 'ic-send-filled'
    : 'ic-send-filled';
  log(`📤 WhatsApp: botão Enviar da FOTO/VÍDEO encontrado (${rotuloEnvioMidia}).`);

  await iniciarEnvioWhatsapp(() => botao.click({ timeout: timeoutWhatsapp(5000) }), options.onBeforeSend);

  const novaFoto = await aguardarNovaFotoSaida(page, idsAntes, 60000);
  if (!novaFoto) {
    await cancelarPreviaMidia(page).catch(() => null);
    throw new Error(
      'O WhatsApp não confirmou uma nova FOTO normal no chat após 60s. ' +
      'O envio não será repetido automaticamente para evitar duplicidade.'
    );
  }

  log(`✅ FOTO normal confirmada no chat de "${grupo}" (não é sticker).`);

  // Se o build atual do WhatsApp não expôs o campo de legenda, preservamos a
  // informação enviando a legenda como texto logo depois da foto já confirmada.
  if (legenda && !legendaInserida && permitirLegendaSeparada) {
    await enviarMensagem(page, grupo, String(legenda), config, log);
    log('ℹ️ A legenda da foto foi enviada em mensagem separada porque o editor de mídia não expôs campo de legenda.');
  }

  return novaFoto;
}

async function enviarFotoChecklist(page, grupo, caminhoArquivo, config, log, options = {}) {
  return await enviarFotoNormal(
    page,
    grupo,
    caminhoArquivo,
    { legenda: '', permitirLegendaSeparada: false, recuperarEditorUmaVez: true },
    config,
    log,
    options
  );
}

async function carregarMensagensEstaveis(page, {
  timeoutMs = 10000,
  intervaloMs = 500,
  leiturasEstaveis = 3
} = {}) {
  await page.bringToFront().catch(() => null);
  await esperarOperacao(1000);

  let melhor = [];
  let contagemAnterior = -1;
  let estavel = 0;
  const limite = Date.now() + timeoutMs;

  while (Date.now() < limite) {
    const atuais = await listarMensagensAtuais(page).catch(() => []);

    if (atuais.length > melhor.length) {
      melhor = atuais;
    }

    if (atuais.length === contagemAnterior) {
      estavel += 1;
    } else {
      estavel = 0;
    }

    contagemAnterior = atuais.length;

    if (estavel >= leiturasEstaveis && melhor.length > 0) {
      break;
    }

    await esperarOperacao(intervaloMs);
  }

  return melhor;
}

async function baselineGrupo(page, grupo, config, log) {
  await abrirGrupo(page, grupo, config, log);

  const msgs = await carregarMensagensEstaveis(page);

  log(`📚 Baseline do grupo BRK criada com ${msgs.length} mensagem(ns) visível(is).`);

  return new Set(
    msgs
      .map(m => m.dataId)
      .filter(Boolean)
  );
}

// Serializa a navegação pelo MESMO WhatsApp Web. O ciclo, a BRK, o checklist
// e os avisos fiscais não podem mudar o chat enquanto outro envio está aberto.
const whatsappLockContext = new AsyncLocalStorage();
const whatsappLocks = new WeakMap();
async function withWhatsappLock(page, job) {
  if (whatsappLockContext.getStore() === page) return job();
  const previous = whatsappLocks.get(page) || Promise.resolve();
  let release;
  const done = new Promise(resolve => { release = resolve; });
  whatsappLocks.set(page, done);
  let iniciou = false;
  try {
    const op = whatsappOperationContext.getStore();
    if (op) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const e = new Error('Prazo encerrado aguardando a fila do WhatsApp.');
          e.code = 'WHATSAPP_PRE_SEND';
          reject(e);
        }, Math.max(1, op.deadlineMs - Date.now()));
        previous.catch(() => null).then(() => { clearTimeout(timer); resolve(); });
      });
      verificarPrazoWhatsapp();
    } else {
      await previous.catch(() => null);
    }
    iniciou = true;
    return await whatsappLockContext.run(page, job);
  }
  finally {
    const liberar = () => {
      release();
      if (whatsappLocks.get(page) === done) whatsappLocks.delete(page);
    };
    // Se o prazo venceu na fila, mantém a ordem sem iniciar uma operação
    // abandonada e sem liberar o próximo enquanto a anterior ainda usa a UI.
    if (iniciou) liberar();
    else void previous.catch(() => null).then(liberar);
  }
}

async function lerMensagensGrupo(page, grupo, config, log) {
  return withWhatsappLock(page, async () => {
    await abrirGrupo(page, grupo, config, log);
    return listarMensagensAtuais(page);
  });
}

async function enviarAvisoFiscal(page, grupo, payload, config, log) {
  return withWhatsappLock(page, async () => {
    // Revalida o prazo DEPOIS de obter a exclusividade do chat.
    if (typeof payload.podeEnviar === 'function' && !payload.podeEnviar()) return false;
    // O texto tem confirmação independente da foto. Assim uma falha na
    // prévia/miniatura não deixa o grupo sem saber que a viagem finalizou.
    const sendOptions = {
      onBeforeSend: async () => {
        if (typeof payload.podeEnviar === 'function' && !payload.podeEnviar()) throw new Error('Prazo fiscal encerrado antes do texto.');
        if (typeof payload.antesDoEnvio === 'function') await payload.antesDoEnvio();
      }
    };
    if (payload.mencao) {
      await enviarMensagemComMencao(page,grupo,{
        antes:'',nome:String(payload.mencao),depois:`\n\n${String(payload.texto||'')}`
      },config,log,sendOptions);
    } else {
      await enviarMensagem(page,grupo,String(payload.texto||''),config,log,sendOptions);
    }
    if (typeof payload.aposTexto === 'function') payload.aposTexto();
    if (payload.caminhoArquivo) {
      if (typeof payload.podeEnviar === 'function' && !payload.podeEnviar()) {
        throw new Error('O texto fiscal foi enviado, mas a janela das 15:05 encerrou antes de iniciar a foto.');
      }
      await enviarFotoNormal(page, grupo, payload.caminhoArquivo,
        {legenda:'',permitirLegendaSeparada:false},config,log, {
          onBeforeSend: async () => {
            if (typeof payload.podeEnviar === 'function' && !payload.podeEnviar()) throw new Error('Prazo fiscal encerrado antes da foto.');
            if (typeof payload.antesDaFoto === 'function') await payload.antesDaFoto();
          }
        });
    }
    return true;
  });
}

module.exports = {
  enviarAvisoFiscal: (page, grupo, payload, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => enviarAvisoFiscal(page, grupo, payload, config, log)),
  withWhatsappLock,
  lerMensagensGrupo: (page, grupo, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => lerMensagensGrupo(page, grupo, config, log)),
  esperarWhatsApp,
  abrirGrupo: (page, grupo, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => abrirGrupo(page, grupo, config, log)),
  confirmarGrupo,
  acharPesquisa,
  listarMensagensAtuais,
  acharCampoMensagem,
  encontrarBotaoEnviar,
  encontrarBotaoEnviarMidia, // exposto para teste do seletor; não dispara envios
  enviarMensagem: (page, grupo, texto, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => enviarMensagem(page, grupo, texto, config, log, options)),
  enviarMensagemComMencao: (page, grupo, partes, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => enviarMensagemComMencao(page, grupo, partes, config, log, options)),
  enviarImagem: (page, grupo, arquivo, legenda, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => enviarImagem(page, grupo, arquivo, legenda, config, log, options)),
  enviarFotoNormal: (page, grupo, arquivo, fotoOptions, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => enviarFotoNormal(page, grupo, arquivo, fotoOptions, config, log, options)),
  enviarFotoChecklist: (page, grupo, arquivo, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => enviarFotoChecklist(page, grupo, arquivo, config, log, options)),
  // Helpers sem efeitos externos, usados pela suíte de regressão com mocks.
  executarOperacaoWhatsapp,
  confirmarEnvio,
  iniciarEnvioWhatsapp,
  confirmarMencaoReal,
  listarMensagensAtuais: (page, ...args) => withWhatsappLock(page, () => listarMensagensAtuais(page, ...args)),
  carregarMensagensEstaveis: (page, ...args) => withWhatsappLock(page, () => carregarMensagensEstaveis(page, ...args)),
  baselineGrupo: (page, grupo, config, log, options) => executarOperacaoWhatsapp(page, config, options, () => baselineGrupo(page, grupo, config, log))
};
