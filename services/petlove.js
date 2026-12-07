const { normalizarChave, isValorReal, normalizarPlaca } = require('../lib/utils');
const {
  aguardarAcessoApi,
  buscarViagensApi
} = require('./sheets');

function campoDestino(numero) {
  if (numero <= 1) return { nome: 'destino', endereco: 'enderecoDestino' };
  return { nome: `destino${numero}`, endereco: `enderecoDestino${numero}` };
}

function metaDestino(v, numero) {
  const arr = Array.isArray(v && v.destinoMeta) ? v.destinoMeta : [];
  return arr[numero - 1] || null;
}

function etapaAtual(statusViagem, etapaFallback = null) {
  const s = normalizarChave(statusViagem);

  let m = s.match(/^EM ANDAMENTO\s+D\s*(\d+)/);
  if (m) {
    const indice = Number(m[1]);
    return { tipo: 'EM_ANDAMENTO', indiceDestino: indice, etapaAtual: Math.max(0, indice - 1), usouFallback: false };
  }

  m = s.match(/^NO DESTINO\s*(\d+)/);
  if (m) {
    const atual = Number(m[1]);
    return { tipo: 'NO_DESTINO', indiceDestino: atual + 1, etapaAtual: atual, usouFallback: false };
  }

  // Compatibilidade com a validação externa onde o primeiro destino pode ser
  // exibido apenas como "No destino".
  if (s === 'NO DESTINO') {
    return { tipo: 'NO_DESTINO', indiceDestino: 2, etapaAtual: 1, usouFallback: false };
  }

  if (s.startsWith('POSTO FISCAL')) {
    m = s.match(/^POSTO FISCAL(?:\s+D?\s*(\d+))?/);
    if (m && m[1]) {
      const indice = Number(m[1]);
      return { tipo: 'POSTO_FISCAL', indiceDestino: indice, etapaAtual: Math.max(0, indice - 1), usouFallback: false };
    }

    const fallback = Number(etapaFallback);
    if (Number.isInteger(fallback) && fallback >= 1) {
      return { tipo: 'POSTO_FISCAL', indiceDestino: fallback, etapaAtual: Math.max(0, fallback - 1), usouFallback: true };
    }

    return { tipo: 'POSTO_FISCAL', indiceDestino: null, etapaAtual: null, usouFallback: false };
  }

  if (s === 'NA ORIGEM') {
    return { tipo: 'NA_ORIGEM', indiceDestino: 1, etapaAtual: 0, usouFallback: false };
  }

  const auxiliares = new Set([
    'AG DESCARGA',
    'PERNOITE',
    'PERMITE',
    'PARADO',
    'AG APRESENTACAO',
    'AG. APRESENTACAO'
  ]);

  if (auxiliares.has(s)) {
    const fallback = Number(etapaFallback);
    return {
      tipo: 'ESTACIONARIO',
      indiceDestino: Number.isInteger(fallback) && fallback >= 1 ? fallback : null,
      etapaAtual: null,
      usouFallback: Number.isInteger(fallback) && fallback >= 1
    };
  }

  // Compatibilidade defensiva para status antigos.
  if (s.startsWith('EM ANDAMENTO')) {
    return { tipo: 'EM_ANDAMENTO', indiceDestino: 1, etapaAtual: 0, usouFallback: false };
  }

  return null;
}

function inferirEtapaDoRegistro(v) {
  const campos = [v && v.statusLogistics, v && v.check, v && v.observacoes]
    .filter(Boolean)
    .map(normalizarChave);

  for (const texto of campos) {
    const padroesDestino = [
      /\b(\d+)\s*(?:O|A|º|ª)?\s*DESTINO\b/,
      /\bDESTINO\s*(\d+)\b/
    ];
    for (const padrao of padroesDestino) {
      const m = texto.match(padrao);
      if (m) {
        const indice = Number(m[1]);
        if (Number.isInteger(indice) && indice >= 1) return indice;
      }
    }
  }

  for (const texto of campos) {
    const m = texto.match(/\bD\s*(\d+)\b/);
    if (m) {
      const indice = Number(m[1]);
      if (Number.isInteger(indice) && indice >= 1) return indice;
    }
  }

  return null;
}

function statusParaReport(tipo, statusOrigem, etapa) {
  const s = normalizarChave(statusOrigem);
  if (tipo === 'EM_ANDAMENTO') return `Em andamento D${etapa.indiceDestino}`;
  if (tipo === 'NO_DESTINO') return `No destino D${etapa.etapaAtual}`;
  if (tipo === 'POSTO_FISCAL') return etapa.indiceDestino ? `Posto fiscal D${etapa.indiceDestino}` : 'Posto fiscal';
  if (tipo === 'NA_ORIGEM') return 'Na origem';

  const nomes = {
    'AG DESCARGA': 'Ag. descarga',
    'PERNOITE': 'Pernoite',
    'PERMITE': 'Permite',
    'PARADO': 'Parado',
    'AG APRESENTACAO': 'Ag. apresentação',
    'AG. APRESENTACAO': 'Ag. apresentação'
  };
  return nomes[s] || String(statusOrigem || '').trim();
}

function chaveEtapa(v) {
  const protocolo = String(v && v.travelId || '').trim().toUpperCase();
  const placa = normalizarPlaca(v && v.cavalo);
  return `${protocolo}|${placa}`;
}

function montarViagemMonitoravel(v, { obterEtapaAnterior } = {}) {
  const etapaPersistida = typeof obterEtapaAnterior === 'function' ? obterEtapaAnterior(v) : null;
  const etapaRegistro = inferirEtapaDoRegistro(v);
  const etapaFallback = etapaRegistro || etapaPersistida;
  const etapa = etapaAtual(v.statusViagem, etapaFallback);

  if (!etapa) {
    return { ok: false, motivo: `status não monitorável: ${v.statusViagem || 'vazio'}` };
  }

  if (etapa.tipo === 'POSTO_FISCAL' && !etapa.indiceDestino) {
    return { ok: false, motivo: 'posto fiscal sem D1/D2/D3/D4; não vou adivinhar a próxima base' };
  }

  if (!isValorReal(v.cavalo)) return { ok: false, motivo: 'sem placa de cavalo' };
  if (!isValorReal(v.motorista1)) return { ok: false, motivo: 'sem motorista' };

  let baseDestino = '';
  let enderecoDestino = '';
  let destinoMeta = null;
  if (etapa.indiceDestino) {
    const campos = campoDestino(etapa.indiceDestino);
    baseDestino = String(v[campos.nome] || '').trim();
    enderecoDestino = String(v[campos.endereco] || '').replace(/^Endereço:\s*/i, '').trim();
    destinoMeta = metaDestino(v, etapa.indiceDestino);
  }

  let baseAtual = '';
  let enderecoAtual = '';
  let atualMeta = null;

  if (etapa.tipo === 'NA_ORIGEM') {
    baseAtual = String(v.origem || '').trim();
    enderecoAtual = String(v.enderecoOrigem || '').replace(/^Endereço:\s*/i, '').trim();
    atualMeta = v.origemMeta || null;
  } else if (etapa.tipo === 'NO_DESTINO') {
    const atualCampos = campoDestino(etapa.etapaAtual);
    baseAtual = String(v[atualCampos.nome] || '').trim();
    enderecoAtual = String(v[atualCampos.endereco] || '').replace(/^Endereço:\s*/i, '').trim();
    atualMeta = metaDestino(v, etapa.etapaAtual);
  }

  const semProximaBase = !baseDestino || !enderecoDestino;
  // Para status em deslocamento/ordem fiscal precisamos obrigatoriamente da
  // próxima base. Para veículo já no destino final, ainda há report textual.
  if (semProximaBase && (etapa.tipo === 'EM_ANDAMENTO' || etapa.tipo === 'POSTO_FISCAL')) {
    return { ok: false, motivo: 'sem próxima base (provável destino final)' };
  }

  const placasExibicao = [v.cavalo, v.carreta, v.carreta2]
    .map(x => String(x || '').trim())
    .filter(isValorReal);

  let fontePosicao = 'CACHE';
  if (etapa.tipo === 'EM_ANDAMENTO' || etapa.tipo === 'POSTO_FISCAL') fontePosicao = 'TRACKING';
  if (etapa.tipo === 'NA_ORIGEM' || etapa.tipo === 'NO_DESTINO') fontePosicao = 'BASE';

  return {
    ok: true,
    viagem: {
      protocolo: String(v.travelId || '').trim(),
      rota: String(v.servico || '').trim(),
      statusOrigem: String(v.statusViagem || '').trim(),
      statusReport: statusParaReport(etapa.tipo, v.statusViagem, etapa),
      tipoEtapa: etapa.tipo,
      etapaDestino: etapa.indiceDestino,
      etapaAtual: etapa.etapaAtual,
      etapaUsouFallback: !!etapa.usouFallback,
      etapaFonteFallback: etapa.usouFallback ? (etapaRegistro ? 'registro' : 'cache') : null,
      chaveEtapa: chaveEtapa(v),
      cavalo: String(v.cavalo || '').trim().toUpperCase(),
      placasExibicao,
      motorista: String(v.motorista1 || '').trim(),
      baseAtual,
      enderecoAtual,
      atualMeta,
      baseDestino,
      enderecoDestino,
      destinoMeta,
      destinoFinal: etapa.tipo === 'NO_DESTINO' && semProximaBase,
      fontePosicao,
      statusEventId: String(v.statusEventId || '').trim(),
      statusEventAt: String(v.statusEventAt || '').trim(),
      statusEventType: String(v.statusEventType || '').trim(),
      saidaBase: v.saidaBase && typeof v.saidaBase === 'object' ? v.saidaBase : null,
      raw: v
    }
  };
}

function selecionarViagensAtivas(data, opcoes = {}) {
  const saida = [];
  const ignoradas = [];
  for (const v of Array.isArray(data) ? data : []) {
    const r = montarViagemMonitoravel(v, opcoes);
    if (r.ok) saida.push(r.viagem);
    else ignoradas.push({ protocolo: v.travelId, status: v.statusViagem, motivo: r.motivo });
  }
  return { viagens: saida, ignoradas };
}

async function aguardarLogin(page, config, log) {
  return await aguardarAcessoApi(page, config, log);
}

async function buscarViagens(page, config, log, options = {}) {
  return await buscarViagensApi(page, config, log, options);
}

module.exports = {
  campoDestino,
  metaDestino,
  etapaAtual,
  statusParaReport,
  inferirEtapaDoRegistro,
  chaveEtapa,
  montarViagemMonitoravel,
  selecionarViagensAtivas,
  aguardarLogin,
  buscarViagens
};
