 'use strict';
const {buscarPedidoManual, confirmarPedidoManual, registrarBatimentoManual}=require('./sheets');
const {clockParts}=require('./fiscalAlerts');
const {isContinuous}=require('../lib/operation');
const {diaPermitido}=require('../lib/utils');
const {executarCiclo}=require('./cycle');

function manualWindow(d, config) {
  if(isContinuous(config))return Number.isFinite(d.getTime());
  const c=clockParts(d);
  if (!c || c.hhmmss<'07:00:00' || c.hhmmss>='15:00:00') return false;
  const date=new Date(`${c.day}T12:00:00Z`);
  return date.getUTCDay()!==0;
}
function manualCutoffGrace(d) {
  const c=clockParts(d);
  if (!c || c.hhmmss<'15:00:00' || c.hhmmss>='15:05:00') return false;
  return new Date(`${c.day}T12:00:00Z`).getUTCDay()!==0;
}
function manualCutoff(d, config) {
  if(isContinuous(config))return Number.isFinite(d.getTime());
  const c=clockParts(d);
  return !!c && c.hhmmss<'15:05:00';
}
function cutoffDate(d, config) {
  if(isContinuous(config))return new Date(d.getTime()+13*60*1000);
  const c=clockParts(d);
  const deadline=new Date(`${c.day}T15:05:00-03:00`);
  return new Date(Math.min(d.getTime()+13*60*1000,deadline.getTime()));
}
class ManualReportMonitor {
  constructor({config,state,trackingPage,whatsappPage,mapsPage,log=()=>{},isBusy=()=>false,execute=null,now=()=>new Date(),deps={}}){
    Object.assign(this,{config,state,trackingPage,whatsappPage,mapsPage,log,isBusy,now});
    this.lastHeartbeat=0;this.ping=deps.ping||registrarBatimentoManual;
    this.claim=deps.claim||buscarPedidoManual;
    this.ack=deps.ack||confirmarPedidoManual;
    this.jobDone=deps.done||(()=>{});
    this.execute=execute||executarCiclo;
    this.timer=null;this.inflight=null;this.ticking=false;this.tickCompletion=Promise.resolve();this.stopped=false;this.lastBusyLog=0;this.lastIdleLog=0;
  }
  start(){
    if(this.timer || this.stopped)return;
    this.log(isContinuous(this.config)?'⚡ Pedidos individuais ativos 24/7, consulta da fila a cada 10s.':'⚡ Pedidos individuais ativos na janela configurada, consulta da fila a cada 10s.');
    this.timer=setInterval(()=>{void this.tick();},10000);
    void this.tick();
  }
  async tick(){
    if(this.stopped||this.inflight||this.ticking||!diaPermitido(this.config,this.now())||(!manualWindow(this.now(),this.config)&&!manualCutoffGrace(this.now())))return;
    this.ticking=true;
    let completeTick;this.tickCompletion=new Promise(resolve=>{completeTick=resolve;});
    try {
    if(Date.now()-this.lastHeartbeat>30000){
      this.lastHeartbeat=Date.now();
      try{await this.ping(this.config,{busy:this.isBusy()},this.log);}catch(e){this.log('⚠️ Fila individual sem conexão de heartbeat com Web App: '+(e.message||e));}
    }
    if(this.isBusy()){
      if(Date.now()-this.lastBusyLog>60000){this.lastBusyLog=Date.now();this.log('⏳ Atualizações individuais: ciclo principal em execução; pedidos serão consultados assim que terminar.');}
      return;
    }
    if(this.stopped)return;
    this.inflight=this._run().catch(e=>{this.log('⚠️ Falha no monitor de solicitações individuais: '+(e.message||e));}).finally(()=>{this.inflight=null;});
    return await this.inflight;
    }finally{this.ticking=false;completeTick();}
  }
  async _run(){
    let job;
    try { const res=await this.claim(this.config,this.log); job=res?.data; }
    catch(e) {this.log(`⚠️ Falha temporária ao consultar fila manual: ${e.message||e}`);return;}
    if(!job){if(Date.now()-this.lastIdleLog>300000){this.lastIdleLog=Date.now();this.log('⚡ Fila individual consultada: nenhuma solicitação liberada para processamento.');}return;}
    const {id,protocol,claimToken}=job;
    this.log(`⚡ Pedido manual recebido: ${protocol} (${id}).`);
    let status='FALHOU', detail='Não concluído.';
    try {
      if(this.stopped||!manualCutoff(this.now(),this.config)) {status='CANCELADO';detail=this.stopped?'Robô em encerramento; pedido não iniciado.':'Horário limite encerrado.';}
      else {
        const idCiclo=`MANUAL_${id}`;
        const result=await this.execute({
          trackingPage:this.trackingPage, whatsappPage:this.whatsappPage,mapsPage:this.mapsPage,
          config:this.config,state:this.state,cycleId:idCiclo,log:this.log,
          deadline:cutoffDate(this.now(),this.config),teste:false,protocolosAlvo:[protocol],avisarInicio:false
        });
        if(result?.enviados===1 && result.faltantes?.length===0) {
          status='ENVIADO';detail='Relatório confirmado no grupo de monitoramento.';
        } else if(this.state.reportDeliveryUncertain?.(idCiclo,protocol)) {
          status='INCERTO';detail='O envio pode ter ocorrido. Confira o grupo antes de solicitar novamente.';
        } else {
          status='FALHOU';detail='Relatório não confirmado; verifique o grupo antes de solicitar novamente.';
        }
      }
    } catch(e) {
      status='INCERTO';detail=`Falha durante o envio: ${String(e.message||e).slice(0,150)}. Verifique o grupo antes de repetir.`;
      this.log(`⚠️ Pedido manual ${protocol}: ${detail}`);
    }
    let confirmed=false;
    for(let attempt=1;attempt<=3&&!confirmed;attempt++){
      try{await this.ack(this.config,{id,claimToken,status,detail},this.log);confirmed=true;}
      catch(e){
        this.log(`⚠️ Pedido ${protocol}: tentativa ${attempt}/3 de confirmar ${status} no dashboard falhou: ${e.message||e}.`);
        if(attempt<3)await new Promise(resolve=>setTimeout(resolve,attempt*1200));
      }
    }
    if(!confirmed)this.log(`🛡️ Pedido ${protocol} concluiu localmente como ${status}, mas o dashboard não confirmou. Não repetir automaticamente.`);
    this.log(`⚡ Pedido manual ${protocol}: ${status}.`);
    await this.jobDone(job);
  }
  async stop(){
    this.stopped=true;
    if(this.timer)clearInterval(this.timer);
    this.timer=null;
    if(this.inflight)await this.inflight;
    await this.tickCompletion;
  }
}
module.exports={ManualReportMonitor,manualWindow,manualCutoff,cutoffDate};
