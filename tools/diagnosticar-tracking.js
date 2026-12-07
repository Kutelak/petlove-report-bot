'use strict';
const {chromium} = require('playwright');
const config = require('../config');

(async () => {
  const context = await chromium.launchPersistentContext(config.navegador.perfilDir, {
    headless:config.navegador.headless,viewport:null,args:['--start-maximized']
  });
  try {
    const page=await context.newPage();
    let status='sem resposta';
    try {
      const response=await page.goto(config.tracking.url,{waitUntil:'domcontentloaded',timeout:12000});
      status=response?.status() || status;
    } catch(error) { status=String(error.message||error).slice(0,160); }
    await page.waitForTimeout(3000);
    const summary={status,url:page.url(),title:await page.title().catch(()=>''),
      busca:await page.locator('#placaBusca').isVisible().catch(()=>false),
      senha:await page.locator('input[type="password"]').first().isVisible().catch(()=>false),
      body:(await page.locator('body').innerText({timeout:2000}).catch(()=>''))
        .replace(/\s+/g,' ').slice(0,350)};
    console.log(JSON.stringify(summary,null,2));
  } finally { await context.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
