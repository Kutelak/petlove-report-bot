'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { montarViagemMonitoravel } = require('../services/petlove');
const { montarReport } = require('../services/reportBuilder');

const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../AppsScript/Code.gs'),'utf8'),context);
const at = value => new Date(value);
const events = [
  {id:'start',eventType:'INICIO_ROTA',stage:1,eventAt:at('2026-11-12T10:30:00Z'),eventAtMs:at('2026-11-12T10:30:00Z').getTime()},
  {id:'d1',eventType:'SAIDA_DESTINO',stage:1,eventAt:at('2026-11-12T13:40:00Z'),eventAtMs:at('2026-11-12T13:40:00Z').getTime()}
];
const trip = {status:'Em andamento D2',origin:'PetLog/PE',destinations:['PetLog10/PB','PetLog13/RN']};
const departure = context.robotDepartureForStatus_(trip,events);
assert.equal(departure.base,'PetLog10/PB');
assert.equal(departure.at,'2026-11-12T13:40:00.000Z');
assert.equal(departure.eventId,'d1');
assert.equal(context.robotDepartureForStatus_({...trip,status:'Em andamento D1'},events).base,'PetLog/PE');
assert.equal(context.robotDepartureForStatus_(trip,events.slice(0,1)),null);
assert.equal(context.robotDepartureForStatus_({...trip,status:'Pernoite'},events),null);

const raw = {
  travelId:'PETL200',servico:'PetLog/PE - PetLog10/PB - PetLog13/RN',
  statusViagem:'Em andamento D2',cavalo:'ZXI8J81',motorista1:'Motorista Teste',
  origem:'PetLog/PE',destino:'PetLog10/PB',destino2:'PetLog13/RN',
  enderecoDestino2:'Natal, RN',saidaBase:departure
};
const selected = montarViagemMonitoravel(raw);
assert.equal(selected.ok,true);
const report = montarReport(selected.viagem,null);
assert.match(report,/Saída de PetLog10\/PB: 12\/11\/2026,? 10:40/);
assert.doesNotMatch(montarReport({...selected.viagem,saidaBase:null},null),/Saída de/);
console.log('✅ Horário de saída validado por etapa e sem inventar saída ausente.');
