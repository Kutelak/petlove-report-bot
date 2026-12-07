'use strict';
const { parseHHMM, cicloId, diaPermitido } = require('../lib/utils');

function dailyEvents(config, date) {
  const result = [];
  const add = (kind, label, suffix, recover = false) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(label))) throw Error(`Horário inválido: ${label}`);
    const at = parseHHMM(label, date);
    result.push({kind, label, date:at, id:cicloId(at, suffix || label), recover});
  };
  for (const label of new Set(config.horarios || [])) add('report', label);
  if (config.meli?.ativo !== false && config.meli?.url) add('meli', config.meli.horario || '12:00', 'MELI_SNAPSHOT_1200', true);
  if (config.checklist?.ativo !== false) add('checklist', config.checklist?.horario || '15:00', 'CHECKLIST_APOS_1450', true);
  for (const label of ['14:35','14:55']) add('handoff',label,`HANDOFF_${label}`);
  return result.sort((a,b)=>a.date-b.date || a.kind.localeCompare(b.kind));
}

function nextEvent(config, state, now = new Date(), retryAfter = new Map()) {
  // Procurar também o dia seguinte impede a saída após o último ciclo.
  for (let offset=0;offset<=7;offset++) {
    const date=new Date(now.getFullYear(),now.getMonth(),now.getDate()+offset);
    if (!diaPermitido(config,date)) continue;
    const candidates=dailyEvents(config,date).filter(event=>
      !state.cycleFinished(event.id) &&
      (event.date.getTime()>=now.getTime()-5*60000 || (offset===0 && event.recover)))
      .map(event=>({...event,readyAt:new Date(Math.max(event.date.getTime(),retryAfter.get(event.id)||0))}))
      .sort((a,b)=>a.readyAt-b.readyAt || a.date-b.date);
    if(candidates.length)return candidates[0];
  }
  throw Error('Nenhum evento configurado para os próximos dias.');
}

function pause(ms, signal) {
  if(signal?.aborted)return Promise.resolve();
  return new Promise(resolve=>{
    const done=()=>{clearTimeout(timer);signal?.removeEventListener('abort',done);resolve();};
    const timer=setTimeout(done,ms);
    signal?.addEventListener('abort',done,{once:true});
  });
}

async function runContinuousAgenda({config,state,actions,log=()=>{},now=()=>new Date(),wait=pause,signal,isAvailable=()=>true}) {
  let announced='';
  const retryAfter=new Map();
  while(!signal?.aborted) {
    if(!isAvailable())throw Error('Navegador encerrado; reinicie o serviço para recuperar a sessão.');
    const event=nextEvent(config,state,now(),retryAfter);
    const delay=event.readyAt.getTime()-now().getTime();
    if(delay>0){
      if(announced!==event.id){log(`Operação 24/7: próximo evento ${event.kind} em ${event.date.toLocaleString('pt-BR')}.`);announced=event.id;}
      await wait(Math.min(delay,30000),signal);continue;
    }
    try {
      if(event.kind==='report') {
        // O prazo considera o ciclo seguinte, inclusive depois da meia-noite.
        const reports=[];
        for(let offset=0;offset<=7;offset++){
          const day=new Date(event.date.getFullYear(),event.date.getMonth(),event.date.getDate()+offset);
          if(diaPermitido(config,day))reports.push(...dailyEvents(config,day).filter(x=>x.kind==='report'&&x.date>event.date));
          if(reports.length)break;
        }
        const next=reports.sort((a,b)=>a.date-b.date)[0];
        const deadline=new Date(Math.min(event.date.getTime()+45*60000,next?next.date.getTime()-5000:Infinity));
        await actions.report({...event,deadline});
      } else await actions[event.kind](event);
      state.finishCycle(event.id);
      retryAfter.delete(event.id);
      announced='';
    } catch(error) {
      log(`Falha no evento ${event.id}: ${error.message||error}. Nova tentativa em pelo menos 60s; os demais eventos seguem ativos.`);
      retryAfter.set(event.id,now().getTime()+60000);
    }
  }
}
module.exports={dailyEvents,nextEvent,runContinuousAgenda};
