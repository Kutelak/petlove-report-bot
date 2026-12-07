'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),tempRoot=path.join(root,'.test-tmp');
fs.mkdirSync(tempRoot,{recursive:true});
const allowed=new Set([
  'teste-operacao-continua.js',
  'teste-logica.js','teste-estabilidade.js','teste-status-fim-turno.js','teste-fallback.js',
  'teste-fiscal.js','teste-saida-report.js','teste-ajustes-197.js','teste-manual-report.js','teste-limite-evidencia.js',
  'teste-frotas-nova-placa.js','teste-transbordo-tipologia.js','teste-tracking-timeout.js',
  'teste-tracking-recovery.js','teste-tracking-429.js','teste-brk-apos-429.js','teste-checklist-obs.js',
  'teste-shadow.js','teste-shadow-media.js','teste-handoff.js','teste-shadow-review.js',
  'teste-programacao-lacunas.js'
]);
const files=fs.readdirSync(path.join(root,'tests')).filter(n=>allowed.has(n)||/^teste-(?:backend|frontend|robot|root)-revisao.*\.js$/.test(n)).sort();
let failed=0;
for(const file of files){
  const dir=fs.mkdtempSync(path.join(tempRoot,'unit-'));
  try{
    const bootstrap=`require('os').tmpdir=()=>${JSON.stringify(dir)};require(${JSON.stringify(path.join(root,'tests',file))});`;
    const result=spawnSync(process.execPath,['-e',bootstrap],{cwd:root,env:{...process.env,TEMP:dir,TMP:dir},encoding:'utf8',timeout:120000});
    const success=result.status===0&&!result.error;
    console.log(`${success?'PASS':'FAIL'} ${file}`);
    if(!success){failed++;process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||String(result.error||''));}
  }finally{
    const resolved=path.resolve(dir);
    if(!resolved.startsWith(tempRoot+path.sep))throw Error('Diretório de teste fora da pasta reservada.');
    fs.rmSync(resolved,{recursive:true,force:true});
  }
}
console.log(`\n${files.length-failed}/${files.length} arquivos de teste passaram. Testes conectados não foram executados.`);
process.exitCode=failed?1:0;
