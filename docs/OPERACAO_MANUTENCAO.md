# Operação e manutenção

## Rotina e horários

A versão 2.1.0 opera **24/7** com `operacao.continua: true`, no horário UTC−3:

| Rotina | Funcionamento |
| --- | --- |
| Dias | Todos, inclusive domingos e feriados. |
| Reports | Às `HH:50` em todas as 24 horas, mais 07:00. A lista `horarios` pode ser ajustada. |
| MELI | Uma coleta diária às 12:00, com recuperação pendente do dia. |
| Fila manual/fiscal | Consulta e processamento durante todo o dia, sem corte às 15h/15h05. |
| Rascunho de passagem | Tarefas diárias às 14:35 e 14:55. |
| Checklist | Diário às 15:00. Não encerra o processo nem interrompe os reports seguintes. |
| Virada do dia | Agenda o próximo dia; mantém cursor fiscal e pendências para evitar perda/duplicação na meia-noite. |

A operação é contínua; a frequência dos reports continua obedecendo à lista configurada. O agendamento usa a hora local do processo; módulos Google/fiscal usam `America/Recife`. Alinhar tudo em UTC−3. Sem a opção `operacao.continua` em configurações antigas, a compatibilidade com a janela anterior permanece: migrar conforme o [guia 24/7](OPERACAO_24_7.md).

Pedidos manuais continuam com reserva, confirmação e limite de 13 minutos por execução. Pedidos pendentes expiram após oito horas e podem atravessar a meia-noite. O fiscal conserva o cursor e as pendências na troca de data, processa eventos recentes de até 24 horas e não repete envios inconclusivos. Na primeira ativação, a baseline evita reenviar todo o histórico. Falhas prolongadas ainda precisam de acompanhamento do operador.

No modo automático, o robô tenta Tracking e usa BRK/posição manual quando necessário. Rejeita posições sem horário ou fora dos critérios de atualidade; a regra corrente considera posição de até 20 minutos e tolerância futura de cinco minutos. Falhas de rota podem permitir envio com distância/tempo indisponíveis (`reports.permitirSemRota`). HTTP 429 no Tracking provoca espera compartilhada; não insistir com vários logins ou instâncias.

## Comandos e efeitos

Executar na pasta instalada. Os comandos de produção devem usar uma única instância; não abrir outro `index.js` com o mesmo perfil enquanto o serviço estiver ativo.

| Comando | Efeito |
| --- | --- |
| `npm test` | Suíte local selecionada pelo executor. Pode abrir Chromium em testes simulados; não precisa de serviços operacionais. |
| `npm start` | Produção: monitores, ciclos, mensagens, coleta e estado. |
| `npm run test:api` | Consulta real do Web App e imprime viagens; não envia WhatsApp. |
| `npm run test:tracking -- ABC1D23` | Consulta real de posição para a placa informada. |
| `npm run test:meli` | Coleta real e gravação MELI; não envia WhatsApp. |
| `npm run test:whatsapp` | Envia mensagem real ao grupo de reports. |
| `npm run test:mention` | Envia mensagem real com menção à BRK. |
| `npm run test:cycle` | Executa um ciclo de teste integrado; tratar como conectado e capaz de enviar mensagens. |
| `npm start -- --att` | Força ciclo imediato e depois segue a agenda. |
| `npm start -- --checklist` | Força checklist imediato e continua a agenda 24/7. |
| `npm start -- --brk` | Usa BRK/manual no lugar do Tracking. |
| `npm start -- --manual` | Usa posições manuais. |
| `npm start -- --tracking-only` | Restringe a localização ao Tracking. |
| `npm run posicao -- ABC1D23 "-7.12345,-34.98765"` | Registra posição manual local, que o robô pode ler sem reiniciar. A placa é ilustrativa. |
| `npm run skip:evidence -- PETL123` | Marca evidências atuais do protocolo como consumidas sem envio. Usar somente após conferência de recuperação. |
| `npm run perf -- logs/AAAA-MM-DD.log` | Resume tempos registrados de chamadas de API. |

Os aliases `test:live:*` também usam serviços reais. Outros scripts em `tests/` e `tools/` podem consultar produção ou alterar estado. Não executar todos os arquivos de teste por curinga.

## Central de decisões e IA

O nome histórico “modo sombra” cobre hoje mais de um recurso. A leitura gera sugestões locais. Avaliações como `CONFIRMADO`/`REJEITADO` são feedback; o fluxo explícito de revisão/aprovação de chegada ou saída elegível pode gravar no dashboard. O código revalida viagem e revisão, exige operador/horário/conferências e usa chave idempotente. Saída da última base é recusada nesse fluxo: seguir o procedimento de finalização.

`shadow.alertasContatoAtivos: true` pode habilitar mensagens a um contato configurado; por isso não descrever todo o módulo como incapaz de enviar mensagens. Conferir `shadow.contatoAvisos` antes de ativar. O exemplo de entrega deixa esse recurso e a análise de mídia desativados.

Se `shadow.mediaEnabled` e a chave estiverem configurados, o programa pode capturar mídias, transcrever áudio e analisar imagens pela API OpenAI. Há limites por rodada/dia e retenção local configurável; a limpeza ocorre quando a rotina correspondente volta a executar, não por um serviço externo de retenção. A empresa deve definir quais dados podem sair para essa API e gerenciar os custos da chave corporativa. Sem chave, parte das sugestões por regras permanece disponível; recursos de mídia/modelo ficam limitados. A disponibilidade do modelo configurado precisa ser validada na conta da empresa.

## Persistência e backup

| Conteúdo | Por que preservar |
| --- | --- |
| `state/reports.json` e `.bak` | Ciclos, posições, evidências, alertas e controle de repetição. |
| Demais arquivos de `state/` | Posições manuais, sugestões, aprovações, mídias temporárias e passagem de turno. |
| `navegador/perfil-petlove/` | Sessões autenticadas. Dados sensíveis; novo login costuma ser preferível a transportar perfil. |
| `config.js` e `config.local.json` ou gestor de segredos | Configuração efetiva e acessos. |
| Google Sheets | Dados, fórmulas, histórico e controles. Git não é backup dessas planilhas. |
| Apps Script | Fontes publicados, propriedades, versão de implantação, gatilhos e conta executora. |
| Bucket R2 | Objetos de evidência vinculados aos eventos. A cópia da planilha sozinha não restaura fotos. |

Reservar janelas de manutenção para backup consistente e atualização, pausando o robô quando necessário. Não copiar o perfil enquanto o Chromium escreve nele. Restringir e proteger backups, testar restauração e definir retenção com a empresa. Os `.bak` locais não substituem um backup externo.

O estado retém ciclos recentes conforme `persistencia.reterCiclosDias` (21 no exemplo). Isso não define a retenção de todas as sugestões, mídias, logs ou dados Google. A política R2 dos fontes usa retenção de 31 dias, aviso de 7 GiB e limite de 8 GiB, com limpeza para 7 GiB; são regras do programa, não cotas contratadas do provedor. A manutenção pode excluir evidências: revisar a política antes de ativar em outro ambiente.

## Atualização e reversão

1. Reservar janela de manutenção, parar o robô e fazer backup.
2. Registrar o commit/tag atual. Conferir se os cinco fontes Apps Script também mudaram e precisam ser publicados juntos.
3. Obter a versão revisada com Git, conferir mudanças de configuração e executar `npm ci`. Se Playwright mudou, instalar o Chromium correspondente novamente.
4. Executar `npm test`, validar a API e homologar mudanças conectadas no ambiente de teste.
5. Publicar a versão Google compatível quando necessário. Preservar propriedades e URL da implantação existente, quando aplicável.
6. Reiniciar uma instância, verificar o estado e acompanhar o primeiro ciclo.

Na reversão, voltar ao commit e à implantação compatíveis. Triggers usam o código atual do projeto; voltar somente a implantação do Web App não reverte automaticamente fontes do editor/gatilhos. Mudanças de estrutura de planilha ou registros reais também exigem análise própria. Preservar o estado mais recente compatível e conferir mensagens cujo resultado ficou incerto.

## Diagnóstico

| Sintoma | Conferência/ação |
| --- | --- |
| API devolve HTML/login | Conferir `/exec`, implantação, acesso HTTP sem login Google e token correspondente. |
| Dashboard protegido | Usar o link com a chave correta. Não publicar esse link em chamados abertos. |
| QR ou login reaparece | Abrir sessão gráfica com o mesmo usuário/perfil e autenticar novamente. |
| Erro de perfil em uso | Verificar processo/instância antiga; parar antes de reiniciar. Não apagar o perfil como primeira medida. |
| Falta display no Linux | Validar interface gráfica/`DISPLAY`; operação com janela exige display. |
| Tracking 429/indisponível | Respeitar espera; acompanhar a alternativa BRK/manual. |
| Grupo não localizado | Conferir nome exato, participação da conta e exceções por placa. |
| Report sem rota | Conferir Maps; observar a indicação de dados de distância/tempo indisponíveis. |
| Falha de foto | Conferir metadados no evento, existência do objeto, credencial R2 e retenção. |
| Envio `INCERTO` | Conferir o grupo e a fila antes de qualquer repetição manual. |
| Estado corrompido | Guardar os arquivos para análise; o carregador tenta `.bak` e interrompe se não consegue recuperar. Não zerar o estado. |
| Parou de operar | Conferir supervisor, sessão e logs; em 24/7 não há encerramento diário programado. |
| Porta 3737 não responde | Conferir processo, log e túnel. O listener é local à VM e acompanha a vida do processo. |

Monitorar continuidade do processo, reinícios, falhas, sessão desconectada, espaço em disco, backup e consumo externo. O endpoint `/api/status` da central auxilia diagnóstico enquanto o processo está ativo, mas não prova que todos os envios deram certo. Logs podem conter viagens, mensagens e URLs com token; revisar antes de compartilhar. Não há rotação geral de logs configurada neste pacote.
