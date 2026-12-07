# Instalação e configuração em nuvem

## Arquitetura e requisitos

O caminho de menor alteração é uma **VM com interface gráfica e acesso remoto**, executando o mesmo robô Node.js. O dashboard continua hospedado como Web App do Google Apps Script, com Google Sheets e Cloudflare R2. O perfil do navegador e os arquivos de estado precisam sobreviver a reinícios e atualizações.

| Requisito | Orientação |
| --- | --- |
| Sistema | VM Windows com sessão de usuário ou Linux suportado pelo Playwright, com interface gráfica para o primeiro login. |
| Node.js | Usar Node.js 24 LTS, linha utilizada nesta revisão. O pacote Playwright exige Node >=20, mas isso não significa que toda versão antiga deva ser usada em produção. |
| Dependências | npm, Git, Chromium do Playwright e dependências do sistema. `package-lock.json` fixa a instalação com `npm ci`. |
| Recursos iniciais | Proposta para piloto: 2 vCPUs, 4 GB RAM e 30 GB de disco persistente, ajustando após medir consumo de navegador e mídias. Não é capacidade homologada. |
| Usuário | Conta de serviço operacional sem privilégios de administrador, com diretório e perfil próprios. |
| Rede | Saída HTTPS e conexões persistentes necessárias ao WhatsApp; acesso aos serviços Google, portais configurados, R2 e opcionalmente OpenAI. Confirmar destinos adicionais de autenticação com a TI. |
| Horário | UTC−3, relógio sincronizado. Em Linux, `TZ=America/Recife` alinha o processo aos módulos que usam esse fuso explicitamente. |
| Acesso remoto | RDP ou equivalente protegido para autenticar e recuperar sessões. |

O projeto não foi homologado nesta entrega em Linux, containers ou execução sem interface. Containers/serviços efêmeros exigem adaptação de persistência e login. Funções serverless e uma simples hospedagem de páginas não atendem ao processo de navegador atual.

## 1. Instalar os fontes e dependências

Clone o repositório de entrega:

```bash
git clone https://github.com/Kutelak/petlove-report-bot.git
cd petlove-report-bot
npm ci
npx playwright install chromium
```

No Linux suportado, a instalação de navegador e bibliotecas pode ser feita com `npx playwright install --with-deps chromium`; a etapa das dependências pode exigir administração do sistema. Instale o navegador para o usuário que executará o robô, pois sua localização normalmente é por usuário. [Referência Playwright](https://playwright.dev/docs/browsers).

No Windows:

```powershell
Copy-Item config.example.js config.js
```

No Linux:

```bash
cp config.example.js config.js
```

`config.js` é local e ignorado pelo Git. Configure nele URL `/exec`, grupos, contatos, `operacao.continua`, horários, perfil e recursos opcionais. Em modo contínuo, todos os dias são permitidos e as janelas antigas dos monitores são ignoradas. Use os nomes exatos encontrados no WhatsApp. Confira também `fiscal.grupo`; os fontes possuem valores de fallback da operação original.

## 2. Configurar Google Sheets e Apps Script

Se a empresa continuará usando o ambiente atual, revisar propriedade, permissões e fontes antes de alterá-lo. Fazer backup e confirmar as diferenças entre os fontes locais e a implantação existente.

Para um novo ambiente, usar uma **cópia privada da estrutura operacional existente**, com fórmulas, layouts e vínculos revisados. O repositório não inclui os dados de produção nem uma planilha modelo completa.

| Planilha/fonte | Estrutura usada pelos fontes |
| --- | --- |
| Monitoramento externo | `MONITORAMENTO`, cabeçalhos na linha 4 e dados a partir da 5. A origem é `PETLOVE_CFG.MONITOR_SOURCE_ID` em `AppsScript/Code.gs`. No pacote exportado esse ID vira `COLE_AQUI_ID_PLANILHA_MONITORAMENTO`. |
| Operacional vinculada ao script | `FONTE_FINALIZADAS`, `FONTE_BASES` e `FONTE_MOTORISTAS`, disponíveis antes de `setupProjeto()`. Autorizar os vínculos `IMPORTRANGE` quando existentes. |
| Programação/frotas | `ACOMPANHAMENTO`, `CSV`, `LEVANTAMENTO`, `BASE FROTISTA`; a programação semanal também usa `BASE END`. Preservar fórmulas e colunas financeiras. |
| Abas de controle | Eventos, observações, fila, transbordos e controles MELI são mantidos pelos módulos conforme utilizados. Não apagar nem renomear para liberar espaço. |

No monitoramento, `requiredSourceColumns_()` exige `Protocolo`, `Serviço` (ou `Servico`), `Origem`, `Destino`, `Motorista`, `Cavalo` e `Data coleta`. O funcionamento completo também depende dos demais campos de rota, status, endereços, datas e fórmulas do modelo. Em `CSV`, são exigidos protocolo/CPF/cavalo; em `LEVANTAMENTO`, motorista/CPF/perfil/cavalo/frotista; em `BASE FROTISTA`, o cabeçalho de frotista. Copiar somente esses títulos não recria o modelo operacional.

1. Na planilha operacional corporativa, abrir **Extensões → Apps Script**. Usar um projeto vinculado, pois as rotinas administrativas dependem da interface da planilha.
2. Criar/substituir os cinco arquivos: `Code.gs`, `ProgramacaoSemanal.gs`, `ChecklistObservacoes.gs`, `Index.html` e `Meli.html`. Não manter cópias duplicadas das funções `.gs`.
3. Ajustar `PETLOVE_CFG.MONITOR_SOURCE_ID` no editor para a planilha de monitoramento autorizada. No projeto original esse valor está fixo no fonte; ele **não** é lido de uma propriedade de script.
4. Configurar o fuso do projeto como `America/Recife` e alinhar os fusos das planilhas. Vários módulos usam esse fuso explicitamente.
5. Preencher as propriedades abaixo em **Configurações do projeto → Propriedades do script**. Para um ambiente novo, gerar duas chaves aleatórias distintas, com pelo menos 24 caracteres; não usar os nomes de exemplo como chaves.
6. Executar `setupProjeto()` e autorizar os serviços Google. As fontes devem estar acessíveis à conta executora. Essa função valida a estrutura e prepara abas de eventos, comentários e SM.
7. Executar `configurarFrotas()` pela planilha, informar a planilha corporativa de programação e validar a sincronização. A função também instala o gatilho de sincronização a cada cinco minutos.
8. Configurar e validar R2 se forem utilizadas evidências. `setupEtapa3()` valida escrita/exclusão e instala manutenção; `instalarGatilhoEvidencias()` mantém o gatilho diário às 3h, no fuso do projeto.
9. Implantar como **Aplicativo da Web**, executando como a conta corporativa proprietária/executora. O código usa esse modelo também nos bloqueios por módulo.
10. O robô consulta via HTTP com token, sem login Google: a implantação precisa permitir essas chamadas. Se a política corporativa exigir login Google em toda chamada, a integração atual precisa ser adaptada antes de funcionar; não basta restringir o acesso e manter o robô igual.
11. Copiar a URL `/exec` para `config.webApp.url`. Cadastrar a mesma URL com `configurarUrlPublica()` ou na propriedade correspondente. `mostrarLinks()` devolve os links com chave; compartilhar privadamente o link público `/exec`, pois o editor pode mostrar também `/dev`.
12. Conferir o dashboard PetLove e o módulo MELI (`&app=meli`) com a nova implantação. Em atualizações, escolher **nova versão** na implantação existente e publicar os cinco fontes compatíveis.

| Propriedade do Apps Script | Conteúdo |
| --- | --- |
| `PETLOVE_SPREADSHEET_ID` | Planilha operacional vinculada; definida por `setupProjeto()`. |
| `PETLOVE_PROGRAM_SOURCE_ID` | Planilha de programação; definida por `configurarFrotas()`. |
| `PETLOVE_DASHBOARD_KEY` | Chave de acesso do dashboard. O link que a contém é um acesso sensível. |
| `PETLOVE_API_TOKEN` | Token compartilhado com o robô. |
| `PETLOVE_OPERACAO_CONTINUA` | Usar `true` para 24/7. O padrão da versão 2.1.0 é contínuo; `false` conserva as restrições do modo anterior no servidor. |
| `PETLOVE_PUBLIC_WEB_APP_URL` | URL `/exec` da implantação corporativa. |
| `PETLOVE_R2_ACCOUNT_ID` | Conta R2. |
| `PETLOVE_R2_ACCESS_KEY_ID` | Identificador da credencial R2. |
| `PETLOVE_R2_SECRET_ACCESS_KEY` | Segredo da credencial R2. |
| `PETLOVE_R2_BUCKET` | Bucket de evidências. |
| `PETLOVE_R2_PREFIX` | Prefixo opcional; padrão `petlove-evidencias`. |

`configurarSeguranca()` é outra forma de cadastrar as duas chaves, por prompts na planilha. Não imprimir propriedades privadas em logs de suporte. As propriedades e os gatilhos não são transferidos por um clone Git.

O painel tem uma chave compartilhada na URL; não há neste código gestão completa de usuários corporativos. A TI deve avaliar esse modelo para o uso pretendido. [Referência de implantação Google](https://developers.google.com/apps-script/guides/web).

## 3. Fornecer os segredos do robô

| Variável de ambiente | Alternativa em `config.local.json` | Uso |
| --- | --- | --- |
| `PETLOVE_API_TOKEN` | `webApp.apiToken` | Mesmo token definido no Apps Script. |
| `LOSUNG_TRACKING_USER` | `tracking.usuario` | Usuário do Tracking. |
| `LOSUNG_TRACKING_PASSWORD` | `tracking.senha` | Senha do Tracking. |
| `OPENAI_API_KEY` | `openAI.apiKey` | Opcional, para os recursos de IA. |

Copiar `config.local.example.json` para `config.local.json` apenas se a TI escolher arquivo local. Os valores do exemplo estão vazios. Restringir leitura à conta do robô e aos administradores autorizados.

Para API e Tracking, a variável de ambiente preenchida tem prioridade. Para OpenAI, o arquivo local preenchido tem prioridade sobre a variável. Evitar definir a mesma chave nas duas fontes. O carregador usa `process.env`; **não existe carregamento automático de `.env`**. O serviço/agendador precisa injetar as variáveis ou usar o arquivo local protegido. Não colocar segredos diretamente no crontab ou em comandos que ficarão no histórico.

MELI usa a sessão do portal no navegador; não há variáveis de usuário/senha MELI implementadas no carregador atual.

## 4. Autenticar e homologar o navegador

1. Manter `navegador.headless: false` na primeira configuração, numa sessão gráfica remota da VM.
2. Executar `npm test` e `npm run test:api`. O segundo usa o Web App real, mas não abre WhatsApp nem envia reports.
3. Com grupos e planilhas de homologação configurados, executar `npm start`. Essa execução pode enviar mensagens e processar registros; não usar a configuração de produção para um ensaio informal.
4. Escanear o QR do WhatsApp com o aparelho corporativo. Autenticar Tracking e MELI conforme solicitado; MFA/CAPTCHA precisam de intervenção do responsável.
5. Fechar o robô ao terminar o ensaio e iniciar novamente com o **mesmo usuário e o mesmo perfil**, verificando a persistência das sessões.
6. Só depois validar operação sem interface se isso for desejado. `headless: true` é configurável, mas não foi homologado nesta entrega. Em Linux, execução com janela requer display; Xvfb fornece display virtual, mas sozinho não oferece uma tela remota para escanear QR. [Referência Playwright](https://playwright.dev/docs/ci).

O perfil padrão é `navegador/perfil-petlove`. Não executar dois Chromiums sobre o mesmo perfil e não executar o serviço como root para contornar problemas de navegador.

## 5. Configurar execução permanente

A configuração de exemplo 2.1.0 usa `operacao.continua: true`: o processo permanece ativo e agenda o dia seguinte sem encerrar às 15h. Os monitores operam também à noite e aos domingos. Não é necessário disparo diário para reabrir o robô.

No Windows, configurar tarefa **Ao fazer logon** da conta operacional, com reinício em falha e opção de não iniciar nova instância se já houver uma. Executar `node.exe index.js` com a pasta correta como diretório inicial, ou usar `iniciar-agendado.ps1`, que agora aceita início em qualquer horário. Não configurar limite de duração de oito horas nem encerramento diário. Em modo com janela, garantir que a sessão gráfica exista após o reinício da VM; validar esse cenário com a TI.

No Linux, usar um serviço persistente do systemd, iniciado no boot, com usuário próprio, `WorkingDirectory`, `TZ=America/Recife`, `Restart=on-failure`, intervalo de recuperação e limite de tentativas. Desabilitar o timer diário antigo para evitar inicialização concorrente. O serviço precisa do display operacional em modo com janela; execução headless deve ser homologada antes.

O agendador repete MELI, checklist e rascunhos a cada data, mantendo os IDs dos ciclos no estado. Um ciclo de report usa prazo limitado em relação ao próximo horário, inclusive após a meia-noite. Se reiniciar, somente reports recentes dentro da tolerância de cinco minutos são retomados; não há disparo retroativo de todos os reports antigos. MELI e checklist pendentes do dia podem ser recuperados. Uma tarefa diária com falha recebe nova tentativa sem impedir os outros eventos de serem selecionados.

Seguir o [guia de migração 24/7](OPERACAO_24_7.md) para adaptar configurações existentes e publicar o lado Google. Manter uma única instância e monitorar falhas de sessão, disco e consumo dos serviços externos.

## 6. Acesso à central de decisões e liberação

A central escuta em **`127.0.0.1:3737` na VM**. Abrir esse endereço no navegador da sessão remota. Alternativamente, com SSH configurado:

```bash
ssh -N -L 3737:127.0.0.1:3737 USUARIO@SERVIDOR
```

Depois acessar `http://127.0.0.1:3737` no computador do operador. Não é necessário abrir a porta 3737 na internet. O serviço não implementa login próprio e contém rotas capazes de gravar aprovações. Acesso remoto e túnel devem ficar limitados aos responsáveis.

Concluir os [critérios de aceite](ENTREGA_EMPRESA.md#critérios-de-aceite), definir backup e acompanhar o primeiro turno antes de considerar a migração concluída.
