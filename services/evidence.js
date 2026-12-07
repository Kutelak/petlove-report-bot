const fs = require('fs');
const os = require('os');
const path = require('path');
const { buscarEvidenciaApi } = require('./sheets');

function extensaoPorMime(mime, nome = '') {
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  const ext = path.extname(String(nome || '')).toLowerCase();
  return /^\.(jpg|jpeg|png|webp|gif)$/.test(ext) ? ext : '.jpg';
}

function legendaEvento(eventType, stage, placa, indice = null, total = null) {
  const tipo = String(eventType || '').toUpperCase();
  const n = Number(stage || 0);
  let base = '📸 Evidência operacional';
  if (tipo === 'CHEGADA_ORIGEM') base = '📸 Evidência de chegada na origem';
  else if (tipo === 'INICIO_ROTA') base = '📸 Evidência de saída da origem';
  else if (tipo === 'CHEGADA_DESTINO') base = n ? `📸 Evidência de chegada D${n}` : '📸 Evidência de chegada';
  else if (tipo === 'SAIDA_DESTINO') base = n ? `📸 Evidência de saída D${n}` : '📸 Evidência de saída';
  else if (tipo === 'POSTO_FISCAL') base = '📸 Evidência de posto fiscal';
  else if (tipo === 'LIBERADO_POSTO_FISCAL') base = '📸 Evidência de liberação do posto fiscal';

  if (total && total > 1 && indice) base += ` (${indice}/${total})`;
  return `${base} - ${placa}`;
}

async function buscarEvidenciasParaViagem({ viagem, config, state, log }) {
  const statusEventId = String(viagem.statusEventId || '').trim();
  if (!statusEventId) return [];

  // Política de WhatsApp: no máximo UMA foto por ocorrência do dashboard.
  // O dashboard pode continuar armazenando até seis evidências; apenas a primeira
  // é encaminhada ao grupo. Caso a ocorrência já tenha uma tentativa de envio
  // registrada (inclusive após falha de confirmação), não selecionar mais fotos
  // dela em ciclos futuros, mesmo que outras cinco permaneçam não enviadas.
  const idsConsumidos = state.getSentEvidenceIdsForEvent(statusEventId);
  if (idsConsumidos.length > 0) {
    return [];
  }
  const max = 1;
  const sent = new Set(idsConsumidos);
  const resultados = [];
  const vistosNestaBusca = new Set();

  for (let tentativa = 0; tentativa < max; tentativa++) {
    const resposta = await buscarEvidenciaApi(
      config,
      {
        protocolo: viagem.protocolo,
        status: viagem.statusOrigem,
        statusEventId,
        lastEventId: '',
        sentEvidenceIds: [...sent].join(',')
      },
      log
    );

    if (!resposta || resposta.found !== true) break;

    const eventId = String(resposta.eventId || '').trim();
    // Protege também o caso em que a API e o status usam IDs distintos para a
    // mesma ocorrência. Qualquer foto já consumida impede envio de outra foto
    // desse mesmo evento.
    if (eventId && state.getSentEvidenceIdsForEvent(eventId).length > 0) break;
    const evidenceId = String(resposta.evidenceId || '').trim();
    const chave = evidenceId || (eventId ? `EVENT:${eventId}` : '');
    if (!chave) break;

    if (state.evidenceWasSent(chave) || vistosNestaBusca.has(chave)) {
      sent.add(chave);
      if (!evidenceId) break; // backend antigo: evita loop na mesma foto.
      continue;
    }

    const b64 = String(resposta.dataBase64 || '').trim();
    if (!b64) break;

    const ext = extensaoPorMime(resposta.mime, resposta.name);
    const filePath = path.join(
      os.tmpdir(),
      `petlove_evid_${String(viagem.protocolo || 'trip').replace(/[^A-Za-z0-9_-]/g, '_')}_${Date.now()}_${tentativa}${ext}`
    );

    fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));

    resultados.push({
      filePath,
      evidenceId: chave,
      eventId,
      eventType: String(resposta.eventType || '').trim(),
      stage: Number(resposta.stage || 0),
      eventAt: String(resposta.eventAt || '').trim(),
      legenda: legendaEvento(resposta.eventType, resposta.stage, viagem.cavalo)
    });

    vistosNestaBusca.add(chave);
    sent.add(chave);

    // A busca pára na primeira foto: as restantes permanecem disponíveis
    // somente no dashboard, não no grupo WhatsApp.
    if (!evidenceId) break;
  }

  return resultados;
}

// Compatibilidade com chamadas antigas: devolve só a primeira.
async function buscarEvidenciaParaViagem(args) {
  const arr = await buscarEvidenciasParaViagem(args);
  return arr[0] || null;
}

function limparArquivoEvidencia(evidencia) {
  const arquivo = evidencia && evidencia.filePath;
  if (!arquivo) return;
  try {
    if (fs.existsSync(arquivo)) fs.unlinkSync(arquivo);
  } catch {
    // Limpeza de temporário nunca deve interromper o report.
  }
}

module.exports = {
  buscarEvidenciasParaViagem,
  buscarEvidenciaParaViagem,
  limparArquivoEvidencia,
  legendaEvento,
  extensaoPorMime
};
