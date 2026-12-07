const path = require('path');
const runtimeSecrets = require('./lib/configSecrets').carregarSegredos();

module.exports = {
  operacao: { continua: true },
  webApp: {
    // Depois de implantar o Apps Script como Aplicativo da Web, cole aqui a URL /exec.
    // Exemplo: https://script.google.com/macros/s/AKfycb.../exec
    url: 'https://script.google.com/macros/s/COLE_AQUI/exec',
    apiToken: runtimeSecrets.webApp.apiToken,
    timeoutMs: 30000
  },

  urls: {
    whatsapp: 'https://web.whatsapp.com/',
    googleMaps: 'https://www.google.com/maps'
  },

  whatsapp: {
    timeoutOperacaoMs: 60000,
    grupoBrk: 'CONFIGURAR GRUPO BRK',
    grupoMeli: 'CONFIGURAR GRUPO DE REPORTS',
    contatoBrkMencao: 'CONFIGURAR CONTATO BRK',

    // Exceções de nome para grupos de evidência. A placa continua sendo a
    // chave principal; estes nomes exatos são tentados primeiro.
    gruposMotoristas: {}
  },

  fiscal: {
    grupo: 'CONFIGURAR GRUPO FISCAL',
    contatoMencao: 'CONFIGURAR CONTATO FISCAL'
  },

  checklist: {
    ativo: true,
    grupo: 'CONFIGURAR GRUPO DE CHECKLIST',
    horario: '15:00',
    toleranciaAtrasoMin: 30
  },


  fimTurno: {
    // Janela do modo antigo por turno. No modo contínuo, ciclo/checklist
    // definem apenas o checkpoint diário; o processo segue após as 15h.
    // 14:50 solicita posições; 15:00 envia checklist sem abandonar a espera;
    // 15:10 repete somente placas pendentes; aceita respostas enviadas até
    // 15:30 (inclusive o minuto 15:30) e mantém margem técnica até 15:35.
    ciclo: '14:50',
    checklist: '15:00',
    retryBrk: '15:10',
    aceitarBrkAte: '15:30',
    encerrarAte: '15:35'
  },

  navegador: {
    perfilDir: path.join(__dirname, 'navegador', 'perfil-petlove'),
    headless: false
  },

  horarios: [
    '00:50', '01:50', '02:50', '03:50', '04:50', '05:50', '06:50',
    '07:00',
    '07:50',
    '08:50',
    '09:50',
    '10:50',
    '11:50',
    '12:50',
    '13:50',
    '14:50', '15:50', '16:50', '17:50', '18:50', '19:50', '20:50', '21:50', '22:50', '23:50'
  ],

  diasSemanaAtivos: [0, 1, 2, 3, 4, 5, 6],

  // Recursos opcionais: sugestões e revisão humana em state/shadow.
  // Aprovar uma chegada/saída no painel pode gravar no dashboard.
  // Habilite alertas e análise de mídia somente após a homologação.
  shadow: {
    ativo: false,
    inicio: '07:00',
    fim: '15:00',
    intervaloMs: 45000,
    atualizarViagensMs: 120000,
    raioTriagemKm: 10,
    alertaCarregamentoMinutos: 60,
    reviewPort: 3737,
    mediaEnabled: false,
    mediaRetentionDays: 7,
    maxMidiasRodada: 2,
    maxImagensDia: 12,
    maxAudiosDia: 12,
    modelo: 'gpt-6-luna',
    apiKey: runtimeSecrets.openAI.apiKey,
    maxChamadasDia: 100,
    maxChamadasRodada: 8,
    alertasContatoAtivos: false,
    contatoAvisos: '',
    lembreteMinutos: 10,
    grupos: []
  },

  brk: {
    timeoutPrimeiraRespostaMs: 20 * 60 * 1000,
    maxTentativas: 2,
    intervaloLeituraMs: 5000,
    exigirHorarioMensagem: true
  },

  polling: {combinado: true, intervaloMs: 15000},
  desempenho: {logTempos: true},
  reports: {
    permitirSemRota: true,
    intervaloRevalidacaoStatusMs: 5000,
    // Reutiliza a posição BRK já recebida quando Maps/WhatsApp falham.
    // Nunca pede uma nova posição só porque o envio do report falhou.
    maxTentativasPorCiclo: 3,
    intervaloRetryMs: 3000
  },

  persistencia: {
    // Mantém os ciclos recentes no reports.json e cria reports.json.bak antes
    // de cada substituição do arquivo principal.
    reterCiclosDias: 21
  },

  mapas: {
    timeoutRotaMs: 90000
  },

  arquivos: {
    estado: path.join(__dirname, 'state', 'reports.json'),
    logsDir: path.join(__dirname, 'logs')
  },
  
  tracking: {
    horarioDesconhecido: 'rejeitar',
    toleranciaFuturoMin: 5,
    url: 'https://losungdados.site/tracking/',
    usuario: runtimeSecrets.tracking.usuario,
    senha: runtimeSecrets.tracking.senha,
    loginTimeoutMs: 90000,
    authTimeoutMs: 90000,
    lookupTimeoutMs: 18000,
    maxTentativas: 3,
    intervaloRetryMs: 1800,
    esperaFiltroMs: 450
  },
  meli: {
    "ativo": true,
    "url": "https://losungexpress.app.br/programacao-meli.php",
    "horario": "12:00",
    "timeoutLoginMs": 600000,
    "apiPath": "api/programacao-meli/listar.php",
    "limite": 100,
    "concorrencia": 3,
    "loginUrl": "https://losungexpress.app.br/login.php",
    "apiTimeoutMs": 35000
  }

};

