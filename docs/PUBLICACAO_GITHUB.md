# Publicação no GitHub

## O que publicar

Publicar fontes e documentação permite que a TI clone e mantenha o sistema. A empresa não precisa que o repositório seja público para instalá-lo: acesso a um repositório privado também funciona. Se a decisão for público, revisar previamente os dados e as regras internas que poderão ser vistos por qualquer pessoa e definir a licença com os responsáveis. Este pacote não escolhe uma licença em nome da empresa.

A pasta de operação original contém sessões de navegador, dados e documentos históricos. **Não fazer upload dessa pasta inteira.** O `.gitignore` reduz acidentes, mas não é um detector de segredos nem retira do histórico arquivos já publicados.

## Gerar o pacote separado

Na raiz original:

```bash
node tools/preparar-entrega.js
```

O comando cria uma pasta nova `entrega-github-<data-hora>/`, sem modificar a configuração de produção. Ele copia somente arquivos/diretórios autorizados, coloca modelos genéricos de configuração, substitui nomes/placas de exemplos e troca o ID fixo de monitoramento por um marcador **na cópia exportada** de `AppsScript/Code.gs`. A TI precisa preenchê-lo no projeto Google.

Inclui fontes, os cinco arquivos Apps Script, testes JavaScript, ferramentas JavaScript e estes documentos. Não inclui `config.js`, `config.local.json`, sessões, `state/`, `logs/`, `node_modules/`, backups, capturas, ZIPs antigos, relatórios históricos nem executáveis do navegador. `iniciar-agendado.ps1` e `INFORMAR_POSICAO.cmd` são incluídos como utilitários Windows, sem implantação automática no servidor.

`MANIFESTO-ENTREGA.json` registra a lista e o SHA-256 de cada arquivo copiado. O manifesto não inclui seu próprio hash. Regerar o pacote após mudar fontes ou documentação. O comando recusa arquivos simbólicos e faz verificações básicas de padrões de credenciais e valores privados locais conhecidos. **Isso não garante anonimização completa**: revisar nomes, placas, exemplos de testes, regras de negócio e comentários antes de tornar público.

Na pasta exportada, copiar primeiro `config.example.js` para `config.js` (`Copy-Item config.example.js config.js` no PowerShell ou `cp config.example.js config.js` no Linux). Manter os valores genéricos para os testes locais. Depois executar:

```bash
npm ci
npx playwright install chromium
npm test
```

No Linux usar a instalação de dependências descrita no [guia de implantação](IMPLANTACAO_NUVEM.md). Executar testes locais antes de preencher a configuração de produção.

## Publicar pela sua conta

Você pode autenticar sua conta GitHub no ambiente em que o Codex trabalha. Para criar o repositório e enviar os arquivos, é necessário um acesso com permissão de escrita; conectar uma conta para leitura de repositórios não confirma, por si só, essa capacidade. Não enviar senha, token pessoal ou código de autenticação na conversa.

O plugin GitHub pode ajudar a conectar e trabalhar com repositórios. O caminho de publicação depende das permissões e ferramentas disponíveis após a conexão. Como alternativa, a TI/autor pode usar Git autenticado ou GitHub CLI. Para contas e organização, conferir a [orientação oficial de conexão](https://help.openai.com/en/articles/11145903-connecting-github-to-chatgpt).

Depois da revisão do pacote, criar um repositório vazio no GitHub com o nome e visibilidade combinados. Na **pasta exportada**, inicializar e conferir o que será enviado:

```bash
git init -b main
git add .
git status --short
git diff --cached --stat
```

Conferir os arquivos preparados, inclusive por inspeção do conteúdo. Só então criar o commit e enviar, substituindo `CONTA/REPOSITORIO`:

```bash
git commit -m "Documenta e prepara entrega do PetLove Report Bot"
git remote add origin https://github.com/CONTA/REPOSITORIO.git
git push -u origin main
```

Os comandos pressupõem identidade Git e autenticação configuradas. Não embutir token na URL. Se o repositório já tiver conteúdo, integrar numa cópia separada e revisar conflitos; não usar push forçado para substituir o histórico.

Após o envio, abrir o GitHub e conferir README, links, cinco arquivos Apps Script e ausência de dados privados. Registrar o commit entregue e enviar seu link à equipe pelos canais habituais.

## Publicar apenas a documentação

Também é possível criar um repositório contendo somente `README.md` e `docs/`, se o código precisar permanecer restrito. Nesse caso, ajustar a introdução e os comandos de clone para apontar ao local privado dos fontes; a documentação sozinha não instala o robô. O pacote gerado por esta entrega inclui código e documentação.

## Transferência definitiva

A opção mais direta é a empresa ser dona do repositório desde o começo. Se ele ficar na conta do autor, a organização pode recebê-lo por transferência, sujeita às permissões e condições do GitHub. Conferir a [documentação de transferência](https://docs.github.com/en/repositories/creating-and-managing-repositories/transferring-a-repository). Um fork/cópia de fontes é outra forma de continuidade, mas não transfere automaticamente a administração do repositório original nem as contas externas.

## Revisão antes da visibilidade pública

- Aprovação dos responsáveis para divulgar código, marca e regras internas; licença definida conforme essa decisão.
- Nenhum token, senha, cookie, sessão, URL com `key`/`token`, dado bancário ou cadastro pessoal no conteúdo ou histórico Git.
- Configurações reais fora do Git, inclusive ID de planilha e links privados; modelos identificados como exemplos.
- Exemplos de testes revisados, sem presumir que um dado é fictício apenas por estar num teste.
- Repositório remoto e visibilidade conferidos; contas corporativas e acessos privados tratados separadamente.

Se uma credencial for publicada, revogar/substituir primeiro e tratar o histórico depois; apagar o arquivo em um commit seguinte não torna o segredo novamente privado.
