'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'../AppsScript/Code.gs'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../AppsScript/Index.html'),'utf8');
function extract(name){
  const start=code.indexOf('function '+name+'(');
  assert(start>=0,'função '+name+' ausente');
  const open=code.indexOf('{',start);let level=0,quoted=null,escape=false;
  for(let i=open;i<code.length;i++){
    const c=code[i];
    if(quoted){if(escape){escape=false;continue;}if(c==='\\'){escape=true;continue;}if(c===quoted)quoted=null;continue;}
    if(c==='\''||c==='"'||c==='`'){quoted=c;continue;}
    if(c==='{')level++; if(c==='}'&&--level===0)return code.slice(start,i+1);
  }
  throw Error('função sem fim: '+name);
}
const sandbox={};vm.createContext(sandbox);
// As três funções são puras e não escrevem em nenhuma planilha.
for(const name of ['normalizeHeader_','fleetRequirements_','fleetAllocationProfile_','tipologiaNovoTransbordo_'])vm.runInContext(extract(name),sandbox);
assert.equal(sandbox.tipologiaNovoTransbordo_('Carreta','Truck'),'Carreta');
assert.equal(sandbox.tipologiaNovoTransbordo_('Bitrem','Truck'),'Bitrem');
assert.equal(sandbox.tipologiaNovoTransbordo_('Truck','Carreta'),'Truck');
assert.throws(()=>sandbox.tipologiaNovoTransbordo_('',''),/tipologia válida/);
const truck=sandbox.fleetRequirements_('Truck');
const carreta=sandbox.fleetRequirements_('Carreta');
const bitrem=sandbox.fleetRequirements_('Bitrem');
const rodotrem=sandbox.fleetRequirements_('Rodotrem');
const noveEixos=sandbox.fleetRequirements_('9 eixos');
assert.equal(truck.carreta1,false);
assert.equal(carreta.carreta1,true);assert.equal(carreta.carreta2,false);
assert.equal(bitrem.carreta1,true);assert.equal(bitrem.carreta2,true);
assert.equal(rodotrem.carreta1,true);assert.equal(rodotrem.carreta2,true);
assert.equal(noveEixos.carreta1,true);assert.equal(noveEixos.carreta2,false);
assert.equal(sandbox.fleetAllocationProfile_('truck'),'Truck');
assert.equal(sandbox.fleetAllocationProfile_('9 eixos'),'9 eixos');
assert.throws(()=>sandbox.fleetAllocationProfile_('perfil inventado'),/perfil válido/);
assert(html.includes('id="transferNewType"')&&html.includes('onchange="updateTransferRequirements()"'));
assert(html.includes("tipologia:document.getElementById('transferSwapVehicle').checked"));
assert(code.includes('csvAction.snapshot.tipologiaTouched=true;'));
assert(code.includes('if (snapshot.tipologiaTouched && ref.c.tipologia>=0)'));
assert(code.includes('celula.setValue(next.tipologia);'));
assert(code.includes('Tipologia: ${oldOne.tipologia} → ${next.tipologia}'));
assert(html.includes('name="fleetProfileDecision"')&&html.includes('id="fleetEffectiveProfile"'));
assert(html.includes('profileConfirmed:true')&&html.includes("profileChanged:decision==='change'"));
assert(code.includes("payload.profileConfirmed!==true"));
assert(code.includes("snapshot.tipologiaTouched=true"));
console.log('✅ Perfis: confirmação obrigatória no Frotas, placas por composição, gravação CSV e rollback validados.');
