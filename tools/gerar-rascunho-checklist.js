'use strict';
const path = require('path');
const config = require('../config');
const { generateHandoffDraft } = require('../services/handoffDraft');

generateHandoffDraft({ config, log: console.log }).then(draft => {
  const file = path.join(path.dirname(config.arquivos.estado), 'handoff', `${draft.day}.md`);
  console.log(`Rascunho local: ${file}`);
}).catch(e => {
  console.error(`Falha ao gerar rascunho: ${e.message || e}`);
  process.exitCode = 1;
});
