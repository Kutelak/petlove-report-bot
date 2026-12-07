function montarReport(viagem, rotaInfo, { teste = false, posicaoConhecida = false, semLocalizacao = false } = {}) {
  const prefixo = teste ? '⚠️ TESTE DE AUTOMAÇÃO - FAVOR DESCONSIDERAR\n\n' : '';

  const linhas = [
    '🔸 MULTICOM LOSÜNG 🔸',
    '       🟣 PETLOVE 🟣',
    '',
    `🛣️  Rota: ${viagem.rota}`,
    `📄 Protocolo: ${viagem.protocolo}`,
    `🛰️ Status: ${viagem.statusReport}`,
    `🚚 Placa: ${viagem.placasExibicao.join(' / ')}`,
    `👤 Motorista: ${viagem.motorista}`
  ];

  if (viagem.tipoEtapa === 'POSTO_FISCAL') {
    linhas.push('⚠️ Veículo parado em posto fiscal, aguardando liberação.');
  }

  if (viagem.baseAtual) {
    linhas.push(`📍 Base atual: ${viagem.baseAtual}`);
  }

  if (viagem.baseDestino) {
    linhas.push(`🎯 Próxima base: ${viagem.baseDestino}`);
  } else if (viagem.destinoFinal) {
    linhas.push('✅ Veículo no destino final da rota.');
  }

  const saida = viagem.saidaBase;
  const saidaEm = saida && new Date(saida.at);
  if (saida && saida.base && saidaEm && !Number.isNaN(saidaEm.getTime())) {
    const horario = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Recife', day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(saidaEm);
    linhas.push(`🕒 Saída de ${saida.base}: ${horario}`);
  }

  if (rotaInfo && rotaInfo.distanceReport && rotaInfo.durationReport) {
    linhas.push(`🛣️ Distância faltante: ${rotaInfo.distanceReport} (${rotaInfo.durationReport})`);
  }
  if(rotaInfo?.indisponivel)linhas.push('⚠️ Distância e tempo indisponíveis nesta atualização.');

  if (rotaInfo && rotaInfo.routeUrl) {
    linhas.push(`🚩Posição atual: ${rotaInfo.routeUrl}`);
  } else if (semLocalizacao) {
    linhas.push('📍 Posição atual não solicitada neste ciclo; status operacional mantido.');
  } else if (posicaoConhecida && viagem.enderecoAtual) {
    linhas.push(`📍 Local conhecido: ${viagem.enderecoAtual}`);
  }

  return prefixo + linhas.join('\n');
}

function avisoGerando({ teste = false, consultandoTracking = false } = {}) {
  const p = teste ? '⚠️ TESTE DE AUTOMAÇÃO - FAVOR DESCONSIDERAR\n' : '';
  if (consultandoTracking) {
    return p + '🔄 Gerando atualização das rotas ativas PetLove. Consultando as posições dos veículos em deslocamento; favor aguardar os reports.';
  }
  return p + '🔄 Gerando atualização das rotas ativas PetLove.';
}

module.exports = { montarReport, avisoGerando };
