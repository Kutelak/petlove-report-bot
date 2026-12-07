'use strict';
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {captureVisibleMedia}=require('../services/shadowMedia');

(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage();
    await page.setContent('<main id="main"><div data-id="photo-1"><div data-testid="msg-container"><img id="thumb" width="80" height="70"></div></div></main><div id="viewer" style="display:none"><img id="full" style="width:600px;height:500px"></div>');
    await page.evaluate(()=>{
      const make=(w,h)=>{const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
        canvas.getContext('2d').fillRect(0,0,w,h);return canvas.toDataURL('image/png')};
      document.getElementById('thumb').src=make(53,72);
      document.getElementById('thumb').addEventListener('click',()=>{
        document.getElementById('full').src=make(600,500);
        document.getElementById('viewer').style.display='block';
      });
      document.addEventListener('keydown',e=>{if(e.key==='Escape')document.getElementById('viewer').style.display='none'});
    });
    const result=await captureVisibleMedia(page,'photo-1','image');
    assert.equal(result.kind,'image');
    assert.equal(result.width,600);
    assert.equal(result.height,500);
    assert.ok(result.bytes.length>1000,'Captura deve usar a imagem ampliada, não a miniatura');
    assert.equal(await page.locator('#viewer').isVisible(),false,'Visualizador deve ser fechado após a captura');
    console.log('Modo sombra: foto ampliada capturada e visualizador fechado.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
