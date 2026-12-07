# PetLove Report Bot e Torre Operacional

Automação do acompanhamento de viagens: consulta viagens e posições, prepara reports, envia mensagens pelo WhatsApp Web e auxilia a operação em um painel ligado ao Google Sheets.

Versão do pacote: **2.1.0**. Documentação de entrega revisada em **07/12/2026**, a partir dos fontes desta pasta. A versão implantada no Google deve ser conferida separadamente.

Repositório de entrega: [Kutelak/petlove-report-bot](https://github.com/Kutelak/petlove-report-bot). Os exemplos exportados usam placas e nomes substituídos; configure os dados reais somente no ambiente privado da empresa.

## O que o sistema faz

| Recurso | Funcionamento |
| --- | --- |
| Reports de posição | Seleciona viagens reportáveis no painel, consulta o Tracking, usa BRK/posição manual como alternativa, calcula rota no Google Maps e envia o report ao grupo configurado. |
| Evidências | Busca fotos registradas nos eventos, envia quando aplicável e mantém controle local para reduzir repetições. |
| Avisos fiscais | Acompanha eventos elegíveis do painel e comunica posto fiscal, chegada intermediária e finalização, conforme as regras do módulo. |
| Report individual | Atende pedidos por protocolo feitos no dashboard, com fila, reserva e registro de resultado. |
| Checklist | Monta e envia a passagem de turno com status e observações. |
| MELI | Consulta a programação no portal e registra o snapshot utilizado pelo módulo de cancelamentos. |
| Torre Operacional | Dashboard de viagens, eventos, evidências, transbordos, motoristas/frotas, programação semanal e módulo MELI. |
| Central de decisões opcional | Lê mensagens e, quando configurado, fotos/áudios; sugere eventos e permite revisar ações elegíveis antes de gravar no dashboard. |

O sistema apoia o operador. Posição próxima à base, foto e transcrição são sinais que precisam de contexto; as ações supervisionadas exigem conferência humana. Alguns fluxos de produção enviam mensagens e gravam dados reais.

## Como está dividido

```mermaid
flowchart LR
    O[Operador] --> P[Dashboard Google Apps Script]
    P <--> S[Google Sheets]
    P <--> R[Cloudflare R2: evidências]
    B[Robô Node.js em uma VM] <--> P
    B <--> T[Portal de Tracking]
    B <--> W[WhatsApp Web]
    B <--> M[Google Maps e portal MELI]
    B -. opcional .-> A[API OpenAI]
    O --> C[Central de decisões na VM]
    C --> B
```

**A empresa pode executar o robô no servidor em nuvem**, sem depender do computador do autor. Ele precisa de uma máquina virtual com navegador, sessões autenticadas, disco persistente e supervisão contínua do processo. O dashboard e suas planilhas continuam no Google; o código Apps Script não é um servidor Node que possa ser iniciado com `npm start`.

## Documentação para a entrega

1. [Guia de transferência para a empresa](docs/ENTREGA_EMPRESA.md): roteiro do autor, responsabilidades, migração e aceite.
2. [Instalação e configuração em nuvem](docs/IMPLANTACAO_NUVEM.md): requisitos, Google Apps Script, variáveis, navegador e agendamento.
3. [Operação e manutenção](docs/OPERACAO_MANUTENCAO.md): horários, comandos, backup, atualização e diagnóstico.
4. [Migração para operação 24/7](docs/OPERACAO_24_7.md): configuração existente, publicação Google e serviço permanente.
5. [Publicação no GitHub](docs/PUBLICACAO_GITHUB.md): pacote de entrega, arquivos excluídos e publicação.

O modo padrão do exemplo é **24/7, inclusive domingos**: reports às `HH:50` de todas as horas, mais 07:00, sem encerrar às 15h ou à meia-noite. Checklist das 15h, MELI das 12h e rascunhos continuam sendo tarefas diárias. Em instalações existentes, ativar `operacao.continua` e expandir os horários conforme o [guia de migração](docs/OPERACAO_24_7.md).

## Instalação resumida

Leia o guia de implantação antes de iniciar. Com Node.js 24 LTS, npm e Git disponíveis:

```bash
npm ci
npx playwright install chromium
```

No Linux, instale também as dependências do navegador conforme o guia. Copie `config.example.js` para `config.js` e preencha URL e grupos. Forneça os segredos pelas variáveis documentadas ou por `config.local.json`, usando `config.local.example.json` como modelo. O programa não carrega arquivos `.env` automaticamente.

```bash
npm test
npm run test:api
```

`npm test` usa a suíte local selecionada. `test:api` consulta a integração real e pode mostrar dados de viagens no terminal. A inicialização habitual é `npm start`, após autenticar as sessões e homologar os destinos das mensagens.

## Estrutura dos fontes

| Caminho | Responsabilidade |
| --- | --- |
| `index.js` | Inicialização, agenda contínua e coordenação dos monitores. |
| `services/` | WhatsApp, Tracking, Maps, MELI, reports, fiscal, evidências e central de decisões. |
| `lib/` e `parsers/` | Estado persistente, segredos, coordenadas e interpretação de respostas. |
| `AppsScript/` | Os cinco fontes do dashboard e do servidor Google. |
| `tests/` | Testes locais e scripts de diagnóstico; use o executor selecionado para testes locais. |
| `tools/` | Testes selecionados, posição manual, diagnóstico e preparação da entrega. |
| `config.example.js` | Configuração genérica de referência, sem os acessos locais. |

`config.js`, `config.local.json`, `state/`, `logs/` e `navegador/` pertencem ao ambiente de execução e ficam fora do Git. A publicação do código não instala o sistema nem transfere contas, planilhas ou dados.

## Limites desta entrega

Esta documentação descreve os fontes locais e um procedimento de implantação. A execução na VM, os logins, os serviços externos e o aceite operacional precisam ser validados no ambiente da empresa. A automação depende da interface do WhatsApp e dos portais, que pode mudar. Não há alta disponibilidade ou coordenação entre múltiplas instâncias: mantenha **um único robô ativo por operação**.

A autorização para disponibilizar código e regras da empresa publicamente e a licença de distribuição devem ser definidas pelos responsáveis antes de tornar o repositório público.
