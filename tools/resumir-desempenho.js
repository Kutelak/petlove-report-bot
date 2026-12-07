'use strict';
const fs=require('node:fs'),path=require('node:path');
const file=process.argv[2];
if(!file){console.error('Uso: npm run perf -- logs/AAAA-MM-DD.log');process.exitCode=1;}
else{
  const groups=new Map();
  for(const line of fs.readFileSync(path.resolve(file),'utf8').split(/\r?\n/)){
    const match=line.match(/API ([A-Za-z_\-]+): (\d+)ms/);
    if(match){if(!groups.has(match[1]))groups.set(match[1],[]);groups.get(match[1]).push(Number(match[2]));}
  }
  const quantile=(values,p)=>values[Math.max(0,Math.ceil(values.length*p)-1)];
  const rows=[...groups].map(([api,values])=>{values.sort((a,b)=>a-b);return {api,amostras:values.length,medianaMs:quantile(values,.5),p95Ms:quantile(values,.95),maxMs:values[values.length-1]};});
  if(rows.length)console.table(rows);else console.log('Sem amostras de tempo desta versão no arquivo informado.');
}
