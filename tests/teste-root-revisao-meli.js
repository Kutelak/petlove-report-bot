'use strict';
const assert=require('node:assert/strict');
const {enviarSnapshotDashboard}=require('../services/meli');
(async()=>{
  const original=global.fetch,bodies=[];
  try{
    global.fetch=async(_url,options)=>{assert(options.signal instanceof AbortSignal);bodies.push(JSON.parse(options.body));if(bodies.length===1)throw Error('socket reset');return {status:200,text:async()=>JSON.stringify({ok:true,total:1,canceled:1,newCanceled:1})};};
    const result=await enviarSnapshotDashboard([{route_id:'test-route',status:'canceled'}],{webApp:{url:'https://example.test/exec',apiToken:'fixture-token'},meli:{apiTimeoutMs:5000}},()=>{});
    assert(result.ok);assert.equal(bodies.length,2);assert.equal(bodies[0].collectionId,bodies[1].collectionId);assert.deepEqual(bodies[0].routes,bodies[1].routes);
    console.log('Coleta MELI usa timeout e repete o mesmo identificador após falha de transporte. Nenhuma rede.');
  }finally{global.fetch=original;}
})().catch(error=>{console.error(error);process.exitCode=1;});
