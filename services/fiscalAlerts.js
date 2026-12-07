'use strict';
const {isContinuous}=require('../lib/operation');
// Captura e entrega contínuas quando operacao.continua está ativa.
// O modo anterior por turno permanece disponível para compatibilidade.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { consultarAvisosFiscais, baixarPrimeiraEvidenciaFiscal } = require('./sheets');
const { enviarAvisoFiscal } = require('./whatsapp');
const { extensaoPorMime } = require('./evidence');
const { buscarPosicaoTracking } = require('./tracking');
const { normalizarCoords } = require('../lib/coordinates');
const { diaPermitido } = require('../lib/utils');

const TIMEZONE = 'America/Recife';
const DEFAULT_GROUP = 'Problemas Fiscais - PETLOVE';
const DEFAULT_POLL_MS = 15000;

function clockParts(value, timezone = TIMEZONE) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const obj = {};
  for (const part of new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
  }).formatToParts(date)) {
    if (part.type !== 'literal') obj[part.type] = part.value;
  }
  const day = `${obj.year}-${obj.month}-${obj.day}`;
  return { day, hhmmss: `${obj.hour}:${obj.minute}:${obj.second}` };
}
function withinCapture(date, config) {
  if(isContinuous(config))return !!clockParts(date);
  const local = clockParts(date);
  return !!local && local.hhmmss >= '07:00:00' && local.hhmmss < '15:00:00';
}
function beforeDeliveryCutoff(date, config) {
  if(isContinuous(config))return !!clockParts(date);
  const local = clockParts(date);
  return !!local && local.hhmmss < '15:05:00';
}
function eligibleEvent(ev, now, config) {
  const date = new Date(ev?.recordedAt || NaN);
  const at = clockParts(date);
  const current = clockParts(now);
  return !!ev?.id && Number.isInteger(Number(ev.row)) && Number(ev.row) >= 2 &&
    ['POSTO_FISCAL','CHEGADA_DESTINO','FINALIZAR'].includes(ev.eventType) &&
    !!at && !!current && (isContinuous(config)
      ? date.getTime() <= now.getTime()+60000 && now.getTime()-date.getTime() <= 24*3600000
      : at.day === current.day && withinCapture(date));
}
function formatDateTime(iso) {
  const c = clockParts(iso);
  if (!c) return 'não informado';
  const [y,m,d] = c.day.split('-');
  return `${d}/${m}/${y} ${c.hhmmss.slice(0,5)}`;
}
function buildFiscalMessage(ev, hasPhoto) {
  const fiscal = ev.eventType === 'POSTO_FISCAL';
  const arrival=ev.eventType==='CHEGADA_DESTINO';
  const title = fiscal ? '🚨 *CHEGADA AO POSTO FISCAL — PETLOVE*' : arrival
    ? `📍 *CHEGADA AO DESTINO D${ev.stage} — PETLOVE*` : '✅ *VIAGEM FINALIZADA — PETLOVE*';
  const lines = [title, '',
    `*Protocolo:* ${ev.protocol || '—'}`,
    `*Placa do cavalo:* ${ev.plate || '—'}`,
    `*Motorista:* ${ev.driver || '—'}`
  ];
  if ((fiscal||arrival) && ev.stage) lines.push(`*Etapa:* D${ev.stage}`);
  if (ev.base) lines.push(`*Base:* ${ev.base}`);
  lines.push(`*Ocorrência:* ${formatDateTime(ev.eventAt || ev.recordedAt)}`);
  if (ev.operator) lines.push(`*Operador:* ${ev.operator}`);
  if(arrival)lines.push('',`*Fiscal:* Por favor, encerrar o manifesto referente a ${ev.base||`D${ev.stage}`}.`);
  if(fiscal){
    lines.push(`*Observação do operador:* ${String(ev.notes||'').trim()||'Não informada'}`);
    lines.push(ev.trackingUrl
      ? `*Localização do posto fiscal (Losung Tracking):* ${ev.trackingUrl}`
      : '*Localização do posto fiscal:* indisponível no Losung Tracking no momento.');
  }
  return lines.join('\n');
}

function trackingLink(position,ev,now) {
  const coords=normalizarCoords(position?.coords);
  const at=Date.parse(position?.positionAt||'');
  if(!coords||!Number.isFinite(at)||at>now.getTime()+5*60000||now.getTime()-at>20*60000)return '';
  if(position.placa&&String(position.placa).toUpperCase()!==String(ev.plate||'').toUpperCase())return '';
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${coords.lat},${coords.lng}`)}`;
}

class FiscalAlertMonitor {
  constructor({config, state, whatsappPage, trackingPage=null, isBusy=()=>false, log = () => {}, now = () => new Date(), deps = {}}) {
    this.config = config;
    this.state = state;
    this.page = whatsappPage;
    this.trackingPage=trackingPage;
    this.isBusy=isBusy;
    this.log = log;
    this.now = now;
    this.apiList = deps.list || consultarAvisosFiscais;
    this.apiPhoto = deps.photo || baixarPrimeiraEvidenciaFiscal;
    this.sendAlert = deps.sendAlert || enviarAvisoFiscal;
    this.locate=deps.locate||buscarPosicaoTracking;
    this.group = String(config?.fiscal?.grupo || DEFAULT_GROUP).trim();
    this.pollMs = Math.max(5000, Number(config?.fiscal?.intervaloMs || DEFAULT_POLL_MS));
    this.timer = null;
    this.polling = false;
    this.delivering = false;
    this.stopped = false;
    this.pollPromise = Promise.resolve();
    this.deliveryPromise = Promise.resolve();
  }

  start() {
    if (this.timer || this.stopped || this.config?.fiscal?.ativo === false) return;
    this.log(`📢 Avisos fiscais ativos no grupo "${this.group}": ${isContinuous(this.config)?'24/7':'captura 07:00–15:00, envio até 15:05'}.`);
    this.timer = setInterval(() => { void this.tick(); }, this.pollMs);
    void this.tick();
  }

  async tick() {
    if (this.polling || this.stopped || !diaPermitido(this.config,this.now())) return;
    if(!withinCapture(this.now(),this.config)){
      if(beforeDeliveryCutoff(this.now(),this.config)&&clockParts(this.now()).hhmmss>='15:00:00')await this.deliverPending();
      return;
    }
    this.polling = true;
    this.pollPromise = (async () => {
      try {
        const day = clockParts(this.now()).day;
        this.state.resetFiscalDay(day,{preserve:isContinuous(this.config)});
        const fiscal = this.state.getFiscalState();
        if (!fiscal.cursor) {
          // Na primeira ativação do módulo, não reenviar histórico já existente.
          const shiftStart = `${day}T07:00:00-03:00`;
          const nearOpen = !isContinuous(this.config) && clockParts(this.now()).hhmmss < '07:03:00';
          const snapshot = await this.apiList(this.config,{
            baseline:true, ...(nearOpen ? {replayFrom:shiftStart} : {})
          },this.log);
          this.state.saveFiscalCursor(Math.max(1,Number(snapshot.cursor||1)));
          this.log(`📢 Fiscal: baseline criada na linha ${this.state.getFiscalState().cursor}. Eventos anteriores não serão reenviados.`);
        } else {
          let loops = 0;
          let more = false;
          do {
            const previous = this.state.getFiscalState().cursor;
            const res = await this.apiList(this.config,{afterRow:previous,limit:200},this.log);
            if (!Number.isInteger(Number(res.cursor)) || Number(res.cursor) < previous)
              throw new Error('Cursor fiscal inválido, preservado para reconsulta.');
            for (const ev of Array.isArray(res.data) ? res.data : []) {
              if (!eligibleEvent(ev,this.now(),this.config)) continue;
              if (!this.state.getFiscalState().alerts[ev.id]) {
                this.state.upsertFiscalAlert({
                  ...ev, status:'pending', detectedAt:this.now().toISOString()
                });
                this.log(`📢 Nova ocorrência para Fiscal: ${ev.protocol} / ${ev.eventType}.`);
              }
            }
            this.state.saveFiscalCursor(Number(res.cursor));
            more = res.hasMore === true && Number(res.cursor) > previous;
          } while (more && ++loops < 20 && withinCapture(this.now(),this.config) && !this.stopped);
        }
        void this.deliverPending();
      } catch (e) {
        this.log(`⚠️ Fiscal: falha de leitura do dashboard: ${e.message || e}.`);
      } finally { this.polling = false; }
    })();
    await this.pollPromise;
  }

  async deliverPending() {
    if (this.delivering || this.stopped || !diaPermitido(this.config,this.now()) || !beforeDeliveryCutoff(this.now(),this.config)) return;
    this.delivering = true;
    this.deliveryPromise = (async () => {
      try {
        const items = Object.values(this.state.getFiscalState().alerts)
          .filter(x => x.status === 'pending')
          .sort((a,b) => a.row - b.row);
        for (const ev of items) {
          if (this.stopped || !beforeDeliveryCutoff(this.now(),this.config)) break;
          if(isContinuous(this.config)&&this.now().getTime()-Date.parse(ev.recordedAt||'')>24*3600000){
            this.state.upsertFiscalAlert({id:ev.id,status:'expired'});continue;
          }
          await this.deliverOne(ev);
        }
      } finally { this.delivering = false; }
    })();
    await this.deliveryPromise;
  }

  async deliverOne(ev) {
    let filePath = '';
    try {
      if(ev.eventType==='POSTO_FISCAL')ev={...ev,trackingUrl:await this._fiscalTrackingLink(ev)};
      let hasPhoto = false;
      if (ev.hasEvidence) {
        // Consulta pontual por ID+linha, independente do status atual da viagem.
        const result = await this.apiPhoto(this.config,{row:ev.row,eventId:ev.id},this.log);
        if (result.found !== true) throw new Error('A evidência ainda não está disponível; aguardando nova tentativa.');
        const b64 = String(result.dataBase64 || '');
        if (!b64 || !/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(b64))
          throw new Error('Fotografia retornou em formato inválido.');
        const bytes = Buffer.from(b64,'base64');
        if (!bytes.length || bytes.length > 15 * 1024 * 1024) throw new Error('Tamanho inválido para evidência.');
        const ext = extensaoPorMime(result.mime,result.name);
        filePath = path.join(os.tmpdir(),`petlove_fiscal_${String(ev.id).replace(/[^A-Za-z0-9_-]/g,'')}_${Date.now()}${ext}`);
        fs.writeFileSync(filePath,bytes);
        hasPhoto = true;
      }
      // O bloqueio do WhatsApp protege a BRK e os reports de navegação
      // concorrente. A verificação de 15:05 ocorre DENTRO desse bloqueio.
      const sent = await this.sendAlert(this.page,this.group,{
        texto:buildFiscalMessage(ev,hasPhoto),
        mencao:ev.eventType==='POSTO_FISCAL'
          ? String(this.config?.fiscal?.contatoMencao || 'Contato Fiscal Exemplo').trim() : '',
        caminhoArquivo:filePath,
        podeEnviar:() => !this.stopped && beforeDeliveryCutoff(this.now(),this.config),
        // Reserva DURÁVEL imediatamente ANTES da primeira ação de envio.
        antesDoEnvio:() => this.state.upsertFiscalAlert({
          id:ev.id,status:'attempted',attemptedAt:this.now().toISOString()
        }),
        aposTexto:() => this.state.upsertFiscalAlert({
          id:ev.id,status:'text_confirmed',textConfirmedAt:this.now().toISOString()
        }),
        antesDaFoto:() => this.state.upsertFiscalAlert({
          id:ev.id,status:'photo_attempted',photoAttemptedAt:this.now().toISOString()
        })
      },this.config,this.log);
      if (!sent) return;
      this.state.upsertFiscalAlert({id:ev.id,status:'confirmed',confirmedAt:this.now().toISOString()});
      this.log(`✅ Fiscal: ${ev.protocol} / ${ev.eventType} enviado${hasPhoto ? ' com foto' : ' sem foto'}.`);
    } catch (e) {
      const current = this.state.getFiscalState().alerts[ev.id];
      if (['attempted','text_confirmed','photo_attempted'].includes(current?.status)) {
        this.state.upsertFiscalAlert({id:ev.id,status:'uncertain',error:String(e.message||e),
          textAlreadySent: current.status !== 'attempted'});
        this.log(`⚠️ Fiscal ${ev.protocol}: ${current.status === 'attempted' ? 'aviso' : 'fotografia'} inconclusivo(a). ` +
          `${current.status === 'attempted' ? 'O texto pode ter sido enviado.' : 'O texto foi enviado; confira a foto no grupo.'} `+
          `Sem reenvio automático para evitar duplicidade: ${e.message||e}`);
      } else {
        this.log(`⚠️ Fiscal ${ev.protocol}: aguardando fotografia/acesso à API para tentar novamente: ${e.message||e}`);
      }
    } finally {
      if (filePath) { try { fs.unlinkSync(filePath); } catch (_) {} }
    }
  }

  async _fiscalTrackingLink(ev) {
    const cached=this.state.getVehiclePosition?.(ev.plate);
    if(cached?.source==='TRACKING'&&cached.protocolo===ev.protocol){
      const cachedAt=Date.parse(cached.updatedAt||'');
      if(Number.isFinite(cachedAt)&&this.now().getTime()-cachedAt<=5*60000){
        const link=trackingLink({...cached.raw,coords:cached.coords,placa:ev.plate},ev,this.now());
        if(link)return link;
      }
    }
    if(!this.trackingPage||this.isBusy())return '';
    try{
      const fast={...this.config,tracking:{...(this.config.tracking||{}),maxTentativas:1,
        loginTimeoutMs:8000,navigationTimeoutMs:10000,lookupTimeoutMs:6000}};
      const position=await this.locate(this.trackingPage,ev.plate,fast,this.log);
      return trackingLink(position,ev,this.now());
    }catch(e){this.log(`⚠️ Fiscal ${ev.protocol}: Tracking indisponível para o aviso do posto (${e.code||e.message||e}).`);return ''}
  }

  async stop({ awaitGrace = false } = {}) {
    if (this.stopped) return;
    if (awaitGrace && this.timer && !isContinuous(this.config)) {
      const day = clockParts(this.now())?.day;
      while (day && clockParts(this.now())?.day === day && beforeDeliveryCutoff(this.now(),this.config)) {
        const parts = clockParts(this.now());
        // Se encerrarmos antes das 15:00, mantemos a captura até 15:00;
        // a partir daí apenas finalizamos envios que já estavam pendentes.
        if (parts.hhmmss < '14:50:00') break;
        await new Promise(resolve => setTimeout(resolve,Math.min(this.pollMs,5000)));
      }
    }
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await Promise.allSettled([this.pollPromise,this.deliveryPromise]);
    this.log('📢 Fiscal: monitor encerrado.');
  }
}

module.exports = {
  FiscalAlertMonitor, clockParts, withinCapture, beforeDeliveryCutoff,
  eligibleEvent, buildFiscalMessage, trackingLink, DEFAULT_GROUP
};
