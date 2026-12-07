const fs = require('fs');
const path = require('path');

function normalizarParteChave(v) {
  return String(v || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function parseJsonFile(file) {
  const txt = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(txt);
  if (!data || typeof data !== 'object') {
    throw new Error('conteúdo JSON não é um objeto');
  }
  return data;
}

class StateStore {
  constructor(file, opcoes = {}) {
    this.file = file;
    this.backupFile = `${file}.bak`;
    this.reterCiclosDias = Math.max(1, Number(opcoes.reterCiclosDias || 21));
    this.loadWarning = '';
    this.batchDepth = 0;
    this.dirty = false;
    this.recoveredFromBackup = false;
    this.data = {
      cycles: {},
      routeStages: {},
      tripStates: {},
      vehiclePositions: {},
      sentEvidences: {},
      brkAbsenceRequests: {},
      fiscal: { day: '', cursor: 0, alerts: {} }
    };
    this.load();
  }

  load() {
    const principalExiste = fs.existsSync(this.file);
    const backupExiste = fs.existsSync(this.backupFile);

    if (principalExiste) {
      try {
        this.data = parseJsonFile(this.file);
      } catch (ePrincipal) {
        if (backupExiste) {
          try {
            this.data = parseJsonFile(this.backupFile);
            this.recoveredFromBackup = true;
            this.loadWarning =
              `⚠️ O estado principal estava inválido e foi recuperado do backup: ${ePrincipal.message || ePrincipal}`;
          } catch (eBackup) {
            throw new Error(
              `Estado persistente corrompido. Principal: ${ePrincipal.message || ePrincipal}. ` +
              `Backup: ${eBackup.message || eBackup}. ` +
              'O robô foi interrompido para evitar reenvios/duplicidades.'
            );
          }
        } else {
          throw new Error(
            `Estado persistente corrompido e sem backup: ${ePrincipal.message || ePrincipal}. ` +
            'O robô foi interrompido para evitar reenvios/duplicidades.'
          );
        }
      }
    } else if (backupExiste) {
      try {
        this.data = parseJsonFile(this.backupFile);
        this.recoveredFromBackup = true;
        this.loadWarning = '⚠️ O arquivo principal de estado não existia; estado recuperado do backup.';
      } catch (e) {
        throw new Error(
          `Backup do estado persistente está corrompido: ${e.message || e}. ` +
          'O robô foi interrompido para evitar reenvios/duplicidades.'
        );
      }
    }

    if (!this.data || typeof this.data !== 'object') this.data = {};
    if (!this.data.cycles) this.data.cycles = {};
    if (!this.data.routeStages) this.data.routeStages = {};
    if (!this.data.tripStates) this.data.tripStates = {};
    if (!this.data.vehiclePositions) this.data.vehiclePositions = {};
    if (!this.data.sentEvidences) this.data.sentEvidences = {};
    if (!this.data.brkAbsenceRequests) this.data.brkAbsenceRequests = {};
    if (!this.data.fiscal || typeof this.data.fiscal !== 'object')
      this.data.fiscal = { day: '', cursor: 0, alerts: {} };
    if (!this.data.fiscal.alerts || typeof this.data.fiscal.alerts !== 'object') this.data.fiscal.alerts = {};

    this.pruneOldCycles();
    this.pruneOldEvidenceMarks();
  }

  getLoadWarning() {
    return this.loadWarning || '';
  }

  pruneOldCycles() {
    const limite = Date.now() - this.reterCiclosDias * 24 * 60 * 60 * 1000;
    const cycles = this.data.cycles || {};

    for (const [id, ciclo] of Object.entries(cycles)) {
      const ref = new Date(ciclo?.finishedAt || ciclo?.startedAt || 0).getTime();
      if (Number.isFinite(ref) && ref > 0 && ref < limite) {
        delete cycles[id];
      }
    }
  }

  pruneOldEvidenceMarks() {
    const limite = Date.now() - 45 * 24 * 60 * 60 * 1000;
    const items = this.data.sentEvidences || {};
    for (const [id, item] of Object.entries(items)) {
      const ref = new Date(item?.sentAt || item?.updatedAt || 0).getTime();
      if (Number.isFinite(ref) && ref > 0 && ref < limite) delete items[id];
    }
  }

  batch(callback) {
    this.batchDepth++;
    try { return callback(); }
    finally { this.batchDepth--; if (!this.batchDepth && this.dirty) this.save(); }
  }

  save(durable = false) {
    if (this.batchDepth && !durable) { this.dirty = true; return; }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.pruneOldCycles();
    this.pruneOldEvidenceMarks();

    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');

    // Mantém uma cópia do último estado íntegro antes de substituir o principal.
    if (fs.existsSync(this.file) && !this.recoveredFromBackup) {
      try {
        fs.copyFileSync(this.file, this.backupFile);
      } catch {
        // Se a cópia falhar, o replace atômico ainda é preferível a gravar direto.
      }
    }

    fs.renameSync(tmp, this.file);
    this.dirty = false;
    this.recoveredFromBackup = false;

    // Na primeira gravação, cria também um backup válido.
    if (!fs.existsSync(this.backupFile)) {
      try { fs.copyFileSync(this.file, this.backupFile); } catch {}
    }
  }

  ensureCycle(id) {
    if (!this.data.cycles[id]) {
      this.data.cycles[id] = {
        startedAt: new Date().toISOString(),
        requests: [],
        positions: {},
        reportsSent: {},
        reportAttempts: {},
        errors: []
      };
      this.save();
    }

    if (!this.data.cycles[id].reportAttempts) {
      this.data.cycles[id].reportAttempts = {};
    }

    return this.data.cycles[id];
  }

  wasBrkAbsenceRequested(day, protocol, plate) {
    return !!this.data.brkAbsenceRequests?.[`${day}|${normalizarParteChave(protocol)}|${normalizarParteChave(plate)}`];
  }

  markBrkAbsenceRequested(day, protocol, plate) {
    const key = `${day}|${normalizarParteChave(protocol)}|${normalizarParteChave(plate)}`;
    this.data.brkAbsenceRequests[key] = new Date().toISOString();
    // Remove reservas muito antigas sem tocar no histórico de relatórios.
    const cutoff = Date.now() - 7*86400000;
    for (const [k,v] of Object.entries(this.data.brkAbsenceRequests)) {
      if (new Date(v).getTime() < cutoff) delete this.data.brkAbsenceRequests[k];
    }
    this.save();
  }

  addRequest(id, placas) {
    const c = this.ensureCycle(id);
    c.requests.push({ at: new Date().toISOString(), placas: [...placas] });
    this.save();
  }

  reserveBrkRequest(id, placas, {protocolosPorPlaca = {}, ausenciaConfirmada = [], dia = String(id).slice(0,10)} = {}) {
    const c=this.ensureCycle(id), at=new Date().toISOString();
    c.brkDeliveries ||= {};
    const absent=new Set(ausenciaConfirmada.map(normalizarParteChave));
    for (const placa of placas) {
      const key=normalizarParteChave(placa);
      const absenceKeys=[];
      if(absent.has(key))for(const protocol of protocolosPorPlaca[placa] || [placa]){
        const absenceKey=`${dia}|${normalizarParteChave(protocol)}|${key}`;
        this.data.brkAbsenceRequests[absenceKey]=at;absenceKeys.push(absenceKey);
      }
      c.brkDeliveries[key]={status:'attempted',at,attemptedAt:at,absenceKeys};
    }
    c.requests.push({at,placas:[...placas],deliveryStatus:'attempted'});
    this.save(true);
  }

  finishBrkRequest(id, placas, {status,detail=''} = {}) {
    const c=this.ensureCycle(id);c.brkDeliveries ||= {};
    for(const placa of placas){const key=normalizarParteChave(placa),old=c.brkDeliveries[key]||{};
      if(status==='pre_send_failed')for(const absenceKey of old.absenceKeys||[])if(this.data.brkAbsenceRequests[absenceKey]===old.at)delete this.data.brkAbsenceRequests[absenceKey];
      c.brkDeliveries[key]={...old,status,detail,updatedAt:new Date().toISOString()};}
    this.save(true);
  }

  wasBrkRequestReserved(id, placa) {
    return ['attempted','confirmed','uncertain'].includes(this.data.cycles?.[id]?.brkDeliveries?.[normalizarParteChave(placa)]?.status);
  }

  getBrkRequest(id,placa){const value=this.data.cycles?.[id]?.brkDeliveries?.[normalizarParteChave(placa)];return value?{...value}:null;}

  reserveReport(id, protocolo, extra = {}) {
    const c=this.ensureCycle(id);c.reportDeliveries ||= {};
    c.reportDeliveries[protocolo]={...extra,status:'attempted',at:new Date().toISOString()};
    this.save(true);
  }

  finishReportDelivery(id, protocolo, status, detail='') {
    const c=this.ensureCycle(id);c.reportDeliveries ||= {};
    c.reportDeliveries[protocolo]={...(c.reportDeliveries[protocolo]||{}),status,detail,updatedAt:new Date().toISOString()};
    this.save(true);
  }

  reportDeliveryUncertain(id, protocolo) {
    return ['attempted','uncertain'].includes(this.data.cycles?.[id]?.reportDeliveries?.[protocolo]?.status);
  }

  setPosition(id, placa, pos) {
    const c = this.ensureCycle(id);
    c.positions[placa] = { ...pos, at: new Date().toISOString() };
    this.save();
  }

  getPosition(id, placa) {
    const c = this.data.cycles?.[id];
    return c?.positions?.[placa] ? { ...c.positions[placa] } : null;
  }

  addReportAttempt(id, protocolo, extra = {}) {
    const c = this.ensureCycle(id);
    const atual = c.reportAttempts[protocolo] || { count: 0, lastAt: null, lastError: null };
    c.reportAttempts[protocolo] = {
      ...atual,
      count: Number(atual.count || 0) + 1,
      lastAt: new Date().toISOString(),
      ...extra
    };
    this.save();
    return c.reportAttempts[protocolo];
  }

  getReportAttemptCount(id, protocolo) {
    const c = this.data.cycles?.[id];
    return Number(c?.reportAttempts?.[protocolo]?.count || 0);
  }

  markReportSent(id, protocolo, extra = {}) {
    const c = this.ensureCycle(id);
    c.reportsSent[protocolo] = { at: new Date().toISOString(), ...extra };
    if(c.reportDeliveries?.[protocolo])c.reportDeliveries[protocolo].status='confirmed';
    if (c.reportAttempts?.[protocolo]) {
      c.reportAttempts[protocolo].sentAt = new Date().toISOString();
    }
    this.save();
  }

  reportWasSent(id, protocolo) {
    return !!this.data.cycles?.[id]?.reportsSent?.[protocolo];
  }

  addError(id, msg) {
    const c = this.ensureCycle(id);
    c.errors.push({ at: new Date().toISOString(), msg: String(msg) });
    this.save();
  }

  routeStageKey(protocolo, placa) {
    const p = normalizarParteChave(protocolo);
    const c = normalizarParteChave(placa);
    return `${p}|${c}`;
  }

  getRouteStage(protocolo, placa) {
    const key = this.routeStageKey(protocolo, placa);
    const item = this.data.routeStages[key];
    if (!item) return null;
    const indice = Number(item.indiceDestino);
    return Number.isInteger(indice) && indice >= 1 ? indice : null;
  }

  setRouteStage(protocolo, placa, indiceDestino, extra = {}) {
    const indice = Number(indiceDestino);
    if (!Number.isInteger(indice) || indice < 1) return;

    const key = this.routeStageKey(protocolo, placa);
    const anterior=this.data.routeStages[key];
    if(anterior && anterior.indiceDestino===indice && Object.entries(extra).every(([k,v])=>JSON.stringify(anterior[k])===JSON.stringify(v)))return;
    this.data.routeStages[key] = {
      indiceDestino: indice,
      updatedAt: new Date().toISOString(),
      ...extra
    };
    this.save();
  }

  getTripState(protocolo, placa) {
    const key = this.routeStageKey(protocolo, placa);
    const item = this.data.tripStates[key];
    if (item && typeof item === 'object') return { ...item };

    const ciclos = Object.values(this.data.cycles || {});
    let melhor = null;

    for (const ciclo of ciclos) {
      const r = ciclo?.reportsSent?.[protocolo] || null;
      if (!r || !r.statusReport) continue;

      const placaR = normalizarParteChave(r.placa);
      const placaAlvo = normalizarParteChave(placa);
      if (placaR && placaAlvo && placaR !== placaAlvo) continue;

      const at = new Date(r.at || 0).getTime();
      if (!melhor || at > melhor._at) {
        melhor = {
          statusReport: r.statusReport,
          statusOrigem: r.statusOrigem,
          etapaDestino: r.etapaDestino,
          baseDestino: r.baseDestino,
          reportedAt: r.at || null,
          _at: Number.isFinite(at) ? at : 0
        };
      }
    }

    if (!melhor) return null;
    delete melhor._at;
    return melhor;
  }

  setTripState(protocolo, placa, estado = {}) {
    const key = this.routeStageKey(protocolo, placa);
    if(this.data.tripStates[key] && Object.entries(estado).every(([k,v])=>JSON.stringify(this.data.tripStates[key][k])===JSON.stringify(v)))return;
    this.data.tripStates[key] = {
      ...(this.data.tripStates[key] || {}),
      ...estado,
      updatedAt: new Date().toISOString()
    };
    this.save();
  }


  getVehiclePosition(placa) {
    const key = normalizarParteChave(placa);
    const item = this.data.vehiclePositions?.[key];
    return item && typeof item === 'object' ? { ...item } : null;
  }

  setVehiclePosition(placa, pos = {}) {
    const key = normalizarParteChave(placa);
    if (!key) return;
    if (!this.data.vehiclePositions) this.data.vehiclePositions = {};
    if(this.data.vehiclePositions[key] && Object.entries(pos).every(([k,v])=>JSON.stringify(this.data.vehiclePositions[key][k])===JSON.stringify(v)))return;
    this.data.vehiclePositions[key] = {
      ...(this.data.vehiclePositions[key] || {}),
      ...pos,
      updatedAt: new Date().toISOString()
    };
    this.save();
  }

  getFiscalState() { return this.data.fiscal; }

  resetFiscalDay(day, { preserve = false } = {}) {
    if (this.data.fiscal.day === day) return;
    this.data.fiscal = preserve
      ? { ...this.data.fiscal, day }
      : { day, cursor: 0, alerts: {} };
    if (preserve) {
      const cutoff = new Date(day + 'T00:00:00-03:00').getTime() - 7*86400000;
      for (const [id, alert] of Object.entries(this.data.fiscal.alerts)) {
        if (alert.status !== 'pending' && Date.parse(alert.recordedAt || '') < cutoff) delete this.data.fiscal.alerts[id];
      }
    }
    this.save();
  }

  saveFiscalCursor(cursor) {
    const n = Number(cursor);
    if (Number.isInteger(n) && n > this.data.fiscal.cursor) {
      this.data.fiscal.cursor = n;
      this.save();
    }
  }

  upsertFiscalAlert(alert) {
    if (!alert || !alert.id) return;
    const old = this.data.fiscal.alerts[alert.id] || {};
    this.data.fiscal.alerts[alert.id] = { ...old, ...alert };
    this.save();
  }

  evidenceWasSent(evidenceId) {
    const id = String(evidenceId || '').trim();
    if (!id) return false;
    return !!this.data.sentEvidences?.[id];
  }

  markEvidenceSent(evidenceId, extra = {}) {
    const id = String(evidenceId || '').trim();
    if (!id) return;
    if (!this.data.sentEvidences) this.data.sentEvidences = {};
    this.data.sentEvidences[id] = {
      ...(this.data.sentEvidences[id] || {}),
      ...extra,
      sentAt: new Date().toISOString()
    };
    this.save();
  }

  getSentEvidenceIdsForEvent(eventId) {
    const alvo = String(eventId || '').trim();
    if (!alvo) return [];
    return Object.entries(this.data.sentEvidences || {})
      .filter(([, item]) => String(item?.eventId || item?.statusEventId || '').trim() === alvo)
      .map(([id]) => id);
  }

  cycleFinished(id) {
    const c = this.data.cycles?.[id];
    return !!(c && c.finishedAt);
  }

  finishCycle(id) {
    const c = this.ensureCycle(id);
    c.finishedAt = new Date().toISOString();
    this.save();
  }
}

module.exports = { StateStore };
