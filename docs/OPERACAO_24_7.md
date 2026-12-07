# Migrar para operação 24/7 — versão 2.1.0

O robô permanece ativo todos os dias, inclusive à noite e aos domingos, sem encerrar às 15h. A agenda atravessa a meia-noite e repete as tarefas diárias. O modo exige atualização do Node **e do Apps Script**, pois a versão Google anterior também bloqueava pedidos e edição fora do turno.

## Atualizar uma instalação existente

1. Reservar manutenção, parar a única instância e fazer backup de configuração, `state/`, fontes Google e planilhas. Preservar as sessões do navegador.
2. Obter a versão 2.1.0 com `git pull` no repositório instalado e executar `npm ci`. Não substituir acessos reais pelos modelos genéricos.
3. No `config.js` privado, acrescentar `operacao: { continua: true }` ao objeto exportado e atualizar `horarios` com a lista abaixo. Usar todos os dias em `diasSemanaAtivos` para clareza; a operação contínua já ignora a restrição semanal anterior.
4. No Apps Script corporativo, atualizar os cinco arquivos compatíveis do diretório `AppsScript/`, preservando o ID real de monitoramento e as propriedades privadas. Definir `PETLOVE_OPERACAO_CONTINUA` como texto `true`. Publicar **nova versão** da implantação `/exec` e recarregar o painel.
5. Atualizar o supervisor para serviço permanente, sem limite de duração de oito horas ou parada às 15h. Desativar o disparo diário antigo e impedir instâncias simultâneas. O `iniciar-agendado.ps1` atualizado não bloqueia madrugada/domingo.
6. Iniciar com `npm start` no ambiente configurado. Conferir logs, fila manual e central; homologar madrugada, domingo, meia-noite e reconexão após reinício da VM.

Trecho para incorporar à configuração privada:

```js
operacao: { continua: true },
diasSemanaAtivos: [0, 1, 2, 3, 4, 5, 6],
horarios: [
  '00:50', '01:50', '02:50', '03:50', '04:50', '05:50', '06:50',
  '07:00', '07:50', '08:50', '09:50', '10:50', '11:50', '12:50',
  '13:50', '14:50', '15:50', '16:50', '17:50', '18:50', '19:50',
  '20:50', '21:50', '22:50', '23:50'
],
```

Em instalação nova, `config.example.js` já contém essa configuração. Ativar somente `continua` mantém os horários que você já tinha: para receber reports à noite, expandir também `horarios`.

## Comportamento esperado

- Reports horários durante as 24 horas, mais o ciclo adicional das 07:00. A disponibilidade contínua não significa envio de mensagens a cada segundo.
- Fila individual, avisos fiscais e, quando habilitada, análise de mensagens funcionam sem os cortes anteriores de horário/dia.
- Checklist das 15h, coleta MELI das 12h e rascunhos das 14:35/14:55 continuam diários. Não provocam encerramento. Tarefas podem atrasar enquanto outra ação está em execução; o checklist também é verificado durante o ciclo das 14:50.
- O fiscal preserva cursor e pendências na virada do dia. Eventos/pendências com mais de 24 horas deixam de ser elegíveis para envio; resultado incerto continua exigindo conferência humana.
- Pedidos mantêm validade de oito horas, reserva idempotente e prazo de 13 minutos por execução, inclusive atravessando meia-noite.
- Após reiniciar, o estado impede repetir eventos já concluídos. Reports perdidos fora da tolerância de cinco minutos não são todos reenviados. MELI/checklist pendentes podem ser recuperados no mesmo dia.

As propriedades antigas de `fimTurno` e as janelas `shadow.inicio/fim` permanecem por compatibilidade com o modo anterior. Em operação contínua, `fimTurno.ciclo` identifica o checkpoint diário do checklist; `encerrarAte` não encerra a agenda. Os limites de chamadas/mídias da IA continuam diários: revisar capacidade e orçamento para o período maior de funcionamento.

## Supervisão e validação

Manter um único processo, armazenamento persistente, relógio sincronizado e reinício em falha. Se o Chromium encerrar, o agendador detecta o encerramento e sinaliza falha para o supervisor recuperar. Sessão expirada, QR, CAPTCHA ou indisponibilidade de serviço externo podem exigir intervenção; a alteração não garante disponibilidade ininterrupta desses serviços.

Os testes locais cobrem domingo, madrugada, dois dias de agenda, recorrência diária, retomada, fila atravessando meia-noite, preservação do fiscal e falha de MELI sem bloquear os próximos reports. Homologar o ambiente real sem duplicar a instância de produção.

## GitHub Desktop no PC

O GitHub Desktop facilita clonar, visualizar alterações, criar commits e sincronizar o repositório. Instalar, entrar na conta e clonar `Kutelak/petlove-report-bot` em uma pasta própria. Configurar acessos apenas no `config.js`/gestor de segredos local, que ficam fora do Git. O Desktop não mantém o robô rodando no servidor; essa tarefa pertence ao supervisor da VM. [Referência GitHub](https://docs.github.com/en/desktop/overview/about-github-desktop).
