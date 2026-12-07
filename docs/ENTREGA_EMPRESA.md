# Guia de transferência para a empresa

Referência: 07/12/2026, pacote 2.1.0. Este documento explica como entregar o sistema e encerrar a dependência do computador e das contas pessoais do autor.

## O que você, autor, vai fazer

1. Apresentar o [README](../README.md) ao responsável de TI e ao responsável da operação. Explicar que a entrega inclui robô, painel Google e integrações.
2. Definir com a empresa onde ficará o repositório. A organização GitHub da empresa facilita a continuidade. Também é possível publicar na sua conta e depois transferir o repositório ou a empresa manter uma cópia própria.
3. Preparar o pacote com `node tools/preparar-entrega.js`, revisar os arquivos e seguir o [guia de publicação](PUBLICACAO_GITHUB.md). Publicar apenas o conteúdo da pasta gerada.
4. Passar à TI o link e a versão/commit da entrega. Senhas, sessões, URLs com chave e dados de produção seguem por um canal privado aprovado pela empresa.
5. Acompanhar a instalação na VM e a configuração das contas corporativas. A TI usa o [guia de implantação](IMPLANTACAO_NUVEM.md).
6. Homologar em planilhas e grupos de teste. Depois combinar a data da troca e acompanhar a operação no servidor, incluindo noite e virada de data.
7. Com o servidor validado, desativar o início automático no computador antigo e confirmar que ele não voltou a iniciar. Registrar os responsáveis por suporte e acessos.

## O que precisa ser entregue

| Item | Como entregar | Responsável sugerido |
| --- | --- | --- |
| Fontes e documentação | GitHub, com versão ou commit registrado | Autor e TI |
| VM e acesso remoto | Ambiente corporativo com navegador e disco persistente | TI |
| Planilhas e Apps Script | Transferência de controle ou cópia corporativa validada | Dono Google e TI |
| Layouts e fórmulas das planilhas | Cópia privada da estrutura já usada, mantendo cabeçalhos, fórmulas e permissões | Operação |
| WhatsApp | Número e aparelho sob controle da empresa, nos grupos necessários | Operação |
| Tracking e MELI | Contas autorizadas e login no navegador do servidor | TI e operação |
| Armazenamento R2 | Conta/bucket, credenciais restritas e definição de retenção | TI |
| API OpenAI, se usada | Projeto/chave corporativa, orçamento e definição das mídias permitidas | TI e operação |
| Estado do robô | Cópia privada de `state/` e configuração revisada | Autor e TI |
| Backup, monitoramento e suporte | Política e responsável registrados | TI |

Clonar o GitHub entrega os fontes. **Não entrega** o conteúdo das planilhas, as fórmulas implantadas, propriedades do Apps Script, gatilhos, sessões ou credenciais. Não há um gerador completo de planilhas vazias neste projeto: para uma instalação independente, entregar uma cópia privada do modelo operacional é parte necessária da transferência.

## Troca do computador pelo servidor

### Preparação

- Registrar a versão do código local e a versão publicada no Apps Script; elas podem diferir.
- Guardar backup dos fontes Google, das planilhas, das propriedades e dos objetos R2. Confirmar que a empresa consegue restaurar sem depender da conta do autor.
- Instalar a VM e autenticar WhatsApp/Tracking/MELI sob o mesmo usuário que executará o robô. Preferir nova autenticação; copiar um perfil de navegador entre sistemas não garante que a sessão funcione.
- Conferir cada grupo, contato, exceção de placa e horário em `config.js`. O exemplo público usa nomes genéricos e recursos opcionais desativados.
- Ensaiar a restauração de `state/reports.json` e de seu `.bak` sem acionar produção.

### Corte de produção

1. Escolher uma janela de manutenção e registrar o último ciclo concluído.
2. Parar o robô antigo e desabilitar seu agendamento. Confirmar a saída do processo antes da cópia final.
3. Fazer a cópia final privada de `state/`, incluindo `reports.json`, `.bak` e demais arquivos de deduplicação/revisão. Manter uma cópia intacta para recuperação.
4. Revisar e fornecer as configurações/segredos no servidor. Não sobrescrever as novas sessões com o perfil antigo sem necessidade.
5. Iniciar uma única instância no servidor e conferir logs, grupos, fila, agenda e último ciclo reconhecido.
6. Acompanhar o primeiro turno e registrar o resultado do aceite. Não manter as duas máquinas enviando em paralelo.

Não zerar o estado para resolver uma instalação: isso pode permitir reenvio de reports, evidências ou alertas. A deduplicação reduz repetições, mas não garante entrega exatamente uma vez quando o WhatsApp deixa o resultado incerto.

### Se for necessário voltar

Parar e desagendar o servidor antes de reativar o computador antigo. Conferir mensagens já enviadas e registros feitos no servidor; usar o estado mais recente compatível. Restaurar um backup antigo às cegas pode repetir mensagens. Se também houver mudança Google, voltar à versão compatível do Web App e revisar separadamente fontes/gatilhos e dados.

## Critérios de aceite

| Conferência | Evidência esperada |
| --- | --- |
| Independência | VM reinicia e mantém o serviço 24/7 sem o computador do autor ligado. |
| Horários | Relógio UTC−3, operação à noite/domingo, continuidade após 15h/meia-noite e tarefas diárias observadas. |
| Integração | `test:api` obtém viagens corretas e o dashboard usa as planilhas corporativas. |
| Reports | Um ciclo controlado usa a posição esperada e envia somente ao destino de teste. |
| Alternativas | Falha de Tracking permite BRK/posição manual conforme a configuração. |
| Fila/fiscal/evidências | Solicitação individual, evento fiscal e foto são conferidos num ambiente de teste. |
| MELI | Snapshot e cancelamentos conferidos com o responsável pelo portal. |
| Central opcional | Revisão e aprovação humana conferidas; recursos de mídia/alertas habilitados conscientemente. |
| Recuperação | Reinício preserva o estado e não produz repetição observável no cenário ensaiado. |
| Continuidade | Contas, backups e suporte sob controle da empresa. |

Registrar data, versão do robô, implantação Google, nomes dos responsáveis e pendências. Testes locais aprovados não substituem este aceite.

## Responsabilidades após a entrega

A TI mantém VM, atualizações, backups, monitoramento e acessos. A operação mantém viagens, cadastro, grupos, avaliação das evidências e tratamento de resultados incertos. Um mantenedor técnico deve assumir ajustes quando WhatsApp ou portais mudarem. Combinar separadamente se o autor continuará prestando suporte; a entrega não define por si só manutenção futura.
