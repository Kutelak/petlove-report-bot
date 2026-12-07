// Testa o seletor REAL do services/whatsapp.js em Chromium/Playwright,
// sem WhatsApp, sem rede e SEM ENVIAR nenhuma mensagem.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PETLOVE_TEST_PLAYWRIGHT_MODULE || 'playwright');

const { encontrarBotaoEnviarMidia: funcao } = require('../services/whatsapp');
assert.equal(typeof funcao, 'function', 'Seletor de mídia não exportado pelo arquivo instalado.');

const botao = (rotulo, id = 'enviar-foto') => `
  <div role="button" id="${id}" tabindex="0" aria-disabled="false" aria-label="${rotulo}">
    <span aria-hidden="true"><svg width="30" height="30"><title>ic-send-filled</title></svg></span>
  </div>`;
const pagina = (mediaHtml = '', editor = true) => `<!doctype html><html><body>
  <footer><button id="enviar-texto" aria-label="Enviar">Enviar texto</button>
  <div id="compositor-icone" role="button" aria-label="Enviar"><svg><title>ic-send-filled</title></svg></div></footer>
  ${editor ? '<div data-testid="media-caption-input-container"><div contenteditable="true"></div></div>' : ''}
  ${mediaHtml}
  </body></html>`;

(async () => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.PETLOVE_TEST_CHROME ? { executablePath: process.env.PETLOVE_TEST_CHROME } : {}) });
  } catch (erro) {
    if (process.env.PETLOVE_TEST_CHROME) throw erro;
    // Em instalações Windows do robô, o Playwright pode usar o Chrome do sistema.
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  }
  try {
    const page = await browser.newPage();
    async function acertar(caso, html, idEsperado) {
      await page.setContent(html);
      const alvo = await funcao(page, 1500);
      assert(alvo, `${caso}: não localizou o botão correto`);
      assert.equal(await alvo.getAttribute('id'), idEsperado, `${caso}: localizou outro botão`);
      const noFooter = await alvo.evaluate(el => !!el.closest('footer'));
      assert.equal(noFooter, false, `${caso}: tentou o composer normal`);
      console.log('✅ ' + caso);
    }

    await acertar('HTML de 22/10: Enviar 1 item selecionado', pagina(botao('Enviar 1 item selecionado')), 'enviar-foto');
    await acertar('Múltiplas fotos: Enviar 3 itens selecionados', pagina(botao('Enviar 3 itens selecionados')), 'enviar-foto');
    await acertar('Sem aria-label: SVG ic-send-filled na prévia', pagina(`
      <div role="button" id="envio-so-icone"><span><svg><title>ic-send-filled</title></svg></span></div>`), 'envio-so-icone');

    await page.setContent(pagina());
    const nao = await funcao(page, 200);
    assert.equal(nao, null, 'Não pode reconhecer o botão do composer quando não há botão de mídia.');
    console.log('✅ Sem botão de mídia: não clica no enviar do composer.');
    await page.setContent(pagina(botao('Enviar 1 item selecionado')));
    await page.evaluate(() => {
      document.getElementById('enviar-foto').addEventListener('click', () => {
        document.body.setAttribute('data-clicou-midia', '1');
      });
    });
    const alvo = await funcao(page, 1000);
    await alvo.click();
    assert.equal(await page.locator('body').getAttribute('data-clicou-midia'), '1');
    console.log('✅ Playwright conseguiu clicar no botão real da prévia.');
  } finally {
    await browser.close();
  }
  console.log('✅ Todos os testes do botão de foto passaram. Nenhuma mensagem foi enviada.');
})().catch(err => { console.error('❌', err.stack || err); process.exitCode = 1; });
