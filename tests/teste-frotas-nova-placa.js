'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const cells = [
  ['MOTORISTA','CPF','PERFIL','CAVALO','CARRETA','CARRETA 2','ANO CAVALO','ANO CARRETA','ANO CARRETA 2','CONTATO','PATRÃO/FROTISTA','INTERMEDIARIO','','','','','','NUMERO DA TAG'],
  ['FULANO DE TAL','012.345.678-90','TRUCK','CBA1A23','-','-',2020,'','', '81999999999','FROTISTA A','INTERMEDIARIO A','','','','','','TAG ANTIGA']
];
const formulas = new Map();
const formats = new Map([['2:2','@']]);
const sheet = {
  getLastRow: () => cells.length,
  getMaxRows: () => 100,
  getRange(row,col,height=1,width=1) {
    return {
      getValues: () => Array.from({length:height},(_,r)=>Array.from({length:width},(_,c)=>cells[row+r-1]?.[col+c-1] ?? '')),
      getDisplayValues: () => Array.from({length:height},(_,r)=>Array.from({length:width},(_,c)=>String(cells[row+r-1]?.[col+c-1] ?? ''))),
      getDisplayValue: () => String(cells[row-1]?.[col-1] ?? ''),
      setValues(values) { values.forEach((line,r)=>line.forEach((value,c)=>{cells[row+r-1] ||= [];cells[row+r-1][col+c-1]=value;})); },
      setNumberFormat(value) { formats.set(`${row}:${col}`,value); },
      getNumberFormat: () => formats.get(`${row}:${col}`) || '@',
      setFormula(value) { formulas.set(`${row}:${col}`,value); },
      clearContent() { cells[row-1][col-1]=''; }
    };
  },
  deleteRow(row) { cells.splice(row-1,1); },
  insertRowsAfter() { throw new Error('Não deveria expandir neste teste.'); }
};
const structure = {sheet,headerRow:1,c:{name:0,cpf:1,profile:2,cavalo:3,carreta1:4,carreta2:5,
  anoCavalo:6,anoCarreta1:7,anoCarreta2:8,contato:9,frotista:10,intermediario:11,tag:17}};
const context = vm.createContext({console,SpreadsheetApp:{flush(){}},CacheService:{},PropertiesService:{}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'..','AppsScript','Code.gs'),'utf8'),context);
context.__testStructure = structure;
vm.runInContext('driverStructure_ = () => __testStructure; perfCacheDelete_ = () => {};',context);

const driver = {row:2,name:'FULANO DE TAL',cpf:'012.345.678-90',profile:'TRUCK',frotista:'FROTISTA A'};
const created = vm.runInContext('ensureDriverPlateRecord_(__driver,"ABC1D23","DEF2G34","","BITREM")',
  Object.assign(context,{__driver:driver}));
assert.equal(created.row,3);
assert.equal(cells[2][1],cells[1][1]);
assert.equal(cells[2][2],'BITREM');
assert.equal(cells[2][3],'ABC1D23');
assert.equal(cells[2][4],'DEF2G34');
assert.equal(cells[2][6],'');
assert.equal(cells[2][10],'FROTISTA A');
assert.equal(cells[2][17],'');
assert.match(formulas.get('3:13'),/BASE FROTISTA/);
assert.equal(vm.runInContext('ensureDriverPlateRecord_(__driver,"ABC1D23","DEF2G34","","BITREM")',context),null);
assert.equal(cells.length,3,'segunda alocação da mesma combinação não duplica cadastro');
assert.match(vm.runInContext('csvFrotistaFormula_(25)',context),/LEVANTAMENTO!B\$2:B=J25/);
assert.match(vm.runInContext('csvFrotistaFormula_(25)',context),/LEVANTAMENTO!D\$2:D\)=M25/);
context.__catalog=[driver,{...driver,row:3,cavalo:'ABC1D23'}];
vm.runInContext('readDriverCatalog_ = () => __catalog;',context);
assert.equal(vm.runInContext('uniqueDriversByCpf_().length',context),1,
  'o seletor do Frotas mostra um motorista só, mesmo com várias placas');
context.__created=created;
vm.runInContext('rollbackDriverPlateRecord_(__created)',context);
assert.equal(cells.length,2,'falha de alocação remove apenas a nova linha');
console.log('✅ Frotas: novo par CPF + placa, fórmula composta, idempotência e reversão.');
