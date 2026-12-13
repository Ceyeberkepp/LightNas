import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {previewNetworkMigration} from '../src/migration-network-preflight.mjs';
const net={name:'br0',mode:'trunk',allowedVlans:[10,20],management:true};
test('networks discover but never apply without opt-in',()=>{
 const r=previewNetworkMigration({networks:[net]});
 assert.equal(r.discovered,true);assert.equal(r.selectedForTransfer,false);assert.equal(r.networkChangesApplied,false);
});
test('opt-in still requires safe mapping and validation',()=>{
 const r=previewNetworkMigration({networks:[net],transferNetworkSettings:true});
 assert.equal(r.selectedForTransfer,true);assert.equal(r.results[0].readyForExecution,false);
 assert.match(r.results[0].issues.join(' '),/Management interface/);
});
test('invalid trunk tags rejected',()=>assert.throws(()=>previewNetworkMigration({networks:[{name:'br0',mode:'trunk',allowedVlans:[5000]}]}),/Invalid VLAN/));
test('wizard includes optional network checkbox and network scans',()=>{
 const html=readFileSync(new URL('../public/migration-wizard.html',import.meta.url),'utf8');
 const js=readFileSync(new URL('../public/migration-wizard.js',import.meta.url),'utf8');
 const discovery=readFileSync(new URL('../src/migration-discovery.mjs',import.meta.url),'utf8');
 assert.match(html,/id="transfer-network-settings"/);
 assert.match(js,/includeNetwork\|\|x\.type!=='network'/);
 assert.match(discovery,/interface.query/);
});

test('destination mapping uses actual names and does not coerce arrays or objects',()=>{
 const inventory={networks:[net],transferNetworkSettings:true};
 for(const value of [42,['br1'],{name:'br1'},'not a bridge']){
  const result=previewNetworkMigration({...inventory,mappings:{br0:{interface:value}}});
  assert.equal(result.results[0].targetInterface,null);
  assert.match(result.results[0].issues.join(' '),/Explicit destination/);
 }
 assert.throws(()=>previewNetworkMigration({...inventory,networks:[{...net,name:['br0']}]}),/Invalid.*interface/);
 assert.throws(()=>previewNetworkMigration({...inventory,mappings:[]}),/Invalid destination mappings/);
});
test('consolidating multiple interfaces on a destination requires isolation review, never applies changes',()=>{
 const networks=[net,{name:'lan1',mode:'access',vlan:20},{name:'trunk-empty',mode:'trunk',allowedVlans:[]}];
 const mapped=previewNetworkMigration({networks,transferNetworkSettings:true,mappings:{
  br0:{interface:'lanbr0'},lan1:{interface:'lanbr0'},'trunk-empty':{interface:'other'},
 }});
 assert.equal(mapped.cutoverAuthorized,false);
 assert.equal(mapped.networkChangesApplied,false);
 for(const result of mapped.results.slice(0,2)){
  assert.equal(result.targetInterface,'lanbr0');
  assert.equal(result.readyForExecution,false);
  assert.match(result.issues.join(' '),/Multiple source interfaces.*VLAN separation/);
 }
 assert.match(mapped.results[2].issues.join(' '),/No allowed VLANs/);
 assert.doesNotMatch(mapped.results[2].issues.join(' '),/Multiple source interfaces/);
});
