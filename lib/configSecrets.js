'use strict';
const fs=require('node:fs');
const path=require('node:path');
function carregarSegredos(){
  const file=path.join(__dirname,'..','config.local.json');
  let local={};
  if(fs.existsSync(file)){
    try{local=JSON.parse(fs.readFileSync(file,'utf8'));}
    catch(_){throw Error('config.local.json inválido. Restaure a configuração local antes de iniciar.');}
  }
  return {
    webApp:{apiToken:process.env.PETLOVE_API_TOKEN||local.webApp?.apiToken||''},
    tracking:{usuario:process.env.LOSUNG_TRACKING_USER||local.tracking?.usuario||'',senha:process.env.LOSUNG_TRACKING_PASSWORD||local.tracking?.senha||''},
    openAI:{apiKey:local.openAI?.apiKey||process.env.OPENAI_API_KEY||''}
  };
}
module.exports={carregarSegredos};
