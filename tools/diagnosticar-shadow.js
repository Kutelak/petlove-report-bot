// Verificação conectada, somente leitura. Não entra em npm test.
const { chromium } = require('playwright');
const config = require('../config');
const { esperarWhatsApp, acharPesquisa } = require('../services/whatsapp');
const { ShadowMonitor } = require('../services/shadowMonitor');

(async () => {
  const context = await chromium.launchPersistentContext(config.navegador.perfilDir, {
    headless: config.navegador.headless, viewport: null, args: ['--start-maximized']
  });
  try {
    const page = context.pages()[0] || await context.newPage();
    await page.goto(config.urls.whatsapp, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await esperarWhatsApp(page, config, console.log);
    const shadow = new ShadowMonitor({ config, whatsappPage: page, log: console.log });
    const driver = await shadow._readDriver(process.argv[2] || 'ZXJ2E14');
    if (!driver) {
      const search = await acharPesquisa(page, config, console.log);
      await search.fill(process.argv[2] || 'ZXJ2E14');
      await page.waitForTimeout(800);
      const titles = await page.locator('#side [title]').evaluateAll(nodes =>
        [...new Set(nodes.map(n => n.getAttribute('title')).filter(Boolean))]);
      console.log('Títulos curtos da busca:', titles.filter(x => x.length < 120 && !/[\r\n]/.test(x) && /ZXJ2E14|PETLOVE/i.test(x)).slice(0, 12));
      const rows = await page.locator('#side [data-testid="cell-frame-container"]').evaluateAll(nodes => nodes.map(n => ({
        title: n.querySelector('span[title]')?.getAttribute('title') || '',
        firstLine: (n.innerText || '').split('\n')[0].slice(0, 100)
      })));
      console.log('Linhas:', rows.slice(0, 14));
    }
    const support = await shadow._readGroup('Problemas Fiscais - PETLOVE');
    for (const batch of [driver, support]) {
      console.log(batch ? `${batch.grupo}: ${batch.mensagens.length} mensagens visíveis; última com horário ${batch.mensagens.at(-1)?.pre || '(sem horário)'}` : 'Grupo do motorista não encontrado.');
    }
  } finally { await context.close(); }
})().catch(e => { console.error(`Diagnóstico sombra: ${e.message || e}`); process.exitCode = 1; });
