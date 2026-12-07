'use strict';
// Diagnóstico somente de leitura. Use apenas com a instância normal parada,
// pois o perfil do Chrome não pode ser aberto duas vezes ao mesmo tempo.
const {chromium}=require('playwright');
const config=require('../config');
const {esperarWhatsApp,abrirGrupo,listarMensagensAtuais}=require('../services/whatsapp');
const {captureVisibleMedia}=require('../services/shadowMedia');

(async()=>{
  const [group,time]=process.argv.slice(2);
  if(!group||!time||!/^\d{1,2}:\d{2}$/.test(time))throw Error('Informe nome exato do grupo e horário HH:MM.');
  const context=await chromium.launchPersistentContext(config.navegador.perfilDir,
    {headless:false,viewport:null,args:['--start-maximized']});
  try{
    const page=context.pages()[0]||await context.newPage();
    await page.goto(config.urls.whatsapp,{waitUntil:'domcontentloaded',timeout:60000});
    await esperarWhatsApp(page,config,()=>{});
    await abrirGrupo(page,group,config,()=>{});
    let messages=[],target=null;
    for(let attempt=0;attempt<18&&!target;attempt++){
      messages=await listarMensagensAtuais(page);
      target=messages.find(m=>m.temImagem&&String(m.pre||'').includes(time));
      if(target)break;
      const first=page.locator('#main [data-testid="msg-container"]').first();
      if(!await first.count())break;
      const box=await first.boundingBox();
      if(!box)break;
      await page.mouse.move(box.x+Math.min(40,box.width/2),box.y+Math.min(20,box.height/2));
      await page.mouse.wheel(0,-650);
      await page.waitForTimeout(250);
    }
    if(!target)throw Error(`Foto ${time} não está visível; ${messages.length} mensagens examinadas.`);
    const media=await captureVisibleMedia(page,target.dataId,'image');
    console.log(JSON.stringify({ok:!!media.bytes,width:media.width||0,height:media.height||0,
      bytes:media.bytes?.length||0,error:media.error||''}));
    if(!media.bytes)process.exitCode=1;
  }finally{await context.close()}
})().catch(e=>{console.error(String(e.message||e));process.exitCode=1});
