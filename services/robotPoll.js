'use strict';
const {isContinuous}=require('../lib/operation');
const {randomUUID}=require('node:crypto');
const {consultarApi,consultarAvisosFiscais,buscarPedidoManual,registrarBatimentoManual}=require('./sheets');
const {clockParts,withinCapture}=require('./fiscalAlerts');

// Os dois monitores compartilham uma única consulta; reservas de pedidos
// continuam duráveis no servidor, inclusive em retries de transporte.
class RobotPollCoordinator {
  constructor({config,state,isBusy=()=>false,now=()=>new Date(),log=()=>{},deps={}}){
    Object.assign(this,{config,state,isBusy,now,log});
    this.request=deps.request||consultarApi;
    this.legacyFiscal=deps.fiscal||consultarAvisosFiscais;
    this.legacyClaim=deps.claim||buscarPedidoManual;
    this.legacyPing=deps.ping||registrarBatimentoManual;
    this.intervalMs=Math.max(5000,Number(config.polling?.intervaloMs||15000));
    this.enabled=config.polling?.combinado!==false;
    this.snapshot=null;this.lastAt=0;this.inflight=null;this.pendingRequest=null;
    this.pendingJob=null;this.activeJob=null;
  }
  async poll({force=false,fiscalArgs=null}={}){
    if(!this.enabled)return null;
    if(this.inflight)return this.inflight;
    if(!force&&this.snapshot&&Date.now()-this.lastAt<this.intervalMs)return this.snapshot;
    const now=this.now(),clock=clockParts(now),fiscal=this.state.getFiscalState();
    const baseline=(!isContinuous(this.config)&&fiscal.day!==clock.day)||!fiscal.cursor;
    const previousRequest=this.pendingRequest;
    const nextRequest={
      afterRow:baseline?1:fiscal.cursor,baseline:baseline?'1':'',
      replayFrom:!isContinuous(this.config)&&baseline&&clock.hhmmss<'07:03:00'?`${clock.day}T07:00:00-03:00`:'',limit:200,
      ...(fiscalArgs||{}),busy:this.isBusy()?'1':'0',
      claim:!this.isBusy()&&!this.pendingJob&&!this.activeJob&&(isContinuous(this.config)||clock.hhmmss<'15:05:00')?'1':'0',
      fiscal:withinCapture(now,this.config)&&this.config.fiscal?.ativo!==false?'1':'0',requestId:previousRequest?.requestId||randomUUID()
    };
    // O identificador do claim não muda em retry, mas o cursor fiscal deve
    // acompanhar os eventos já consumidos mesmo se a fila manual estiver fora.
    this.pendingRequest=nextRequest;
    const params=nextRequest;
    this.inflight=(async()=>{
      try{
        const result=await this.request(this.config,'robot_poll',this.log,params);
        if(!result||!result.manual||!result.fiscal)throw Error('Resposta robot_poll incompleta.');
        if(result.manual.ok===true&&result.manual.data&&!this.pendingJob&&!this.activeJob)this.pendingJob=result.manual.data;
        this.snapshot={...result,_params:params};this.lastAt=Date.now();
        // Uma falha parcial do claim não bloqueia a captura fiscal. O mesmo
        // requestId será recuperado na próxima consulta em caso de dúvida.
        const claimDeferred=previousRequest?.claim==='1'&&params.claim==='0';
        this.pendingRequest=result.manual.ok===false||claimDeferred?{...params,claim:claimDeferred?'1':params.claim}:null;
        return this.snapshot;
      }catch(error){
        if(/unknown_api|unknown api|unsupported|API (?:desconhecida|inválida|nao reconhecida|não reconhecida)|modo (?:inválido|desconhecido)|invalid_api/i.test(String(error.message||error))){
          this.enabled=false;this.pendingRequest=null;
          this.log('ℹ️ Web App anterior: usando consultas compatíveis até a publicação da nova versão.');return null;
        }
        // Mantém requestId para recuperar o MESMO claim após timeout.
        throw error;
      }
    })().finally(()=>{this.inflight=null;});
    return this.inflight;
  }
  async fiscal(config,args,log){
    if(!this.enabled)return this.legacyFiscal(config,args,log);
    const old=this.snapshot,params=old?old._params:{};
    const need=!!old&&((!!args.baseline)!==(params.baseline==='1')||(!args.baseline&&Number(args.afterRow)!==Number(params.afterRow)));
    const snap=await this.poll({force:need,fiscalArgs:{...args,baseline:args.baseline?'1':'0'}});
    if(!this.enabled)return this.legacyFiscal(config,args,log);
    if(snap.fiscal.ok===false)throw Error(snap.fiscal.error||'Falha na consulta fiscal combinada.');
    return snap.fiscal;
  }
  async claim(config,log){
    if(!this.enabled)return this.legacyClaim(config,log);
    await this.poll();
    if(!this.enabled)return this.legacyClaim(config,log);
    if(this.snapshot?.manual?.ok===false)throw Error(this.snapshot.manual.error||'Falha na consulta de pedidos combinada.');
    if(this.activeJob||!this.pendingJob)return {ok:true,data:null};
    this.activeJob=this.pendingJob;this.pendingJob=null;
    return {ok:true,data:this.activeJob};
  }
  async heartbeat(config,{busy},log){
    if(!this.enabled)return this.legacyPing(config,{busy},log);
    await this.poll();
    if(!this.enabled)return this.legacyPing(config,{busy},log);
    return {ok:true};
  }
  jobDone(job){if(this.activeJob?.id===job.id)this.activeJob=null;}
}
module.exports={RobotPollCoordinator};
