'use strict';

// Opt-in explícito para instalações existentes; o exemplo de entrega usa 24/7.
function isContinuous(config) { return config?.operacao?.continua === true; }
module.exports = { isContinuous };
