import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
const wizard=readFileSync(new URL('../public/migration-wizard.html',import.meta.url),'utf8');
const wizardJs=readFileSync(new URL('../public/migration-wizard.js',import.meta.url),'utf8');
const discovery=readFileSync(new URL('../src/migration-discovery.mjs',import.meta.url),'utf8');
test('Migration Center belongs to Admin Center and opens a modal',()=>{
 assert.match(app,/\['migration', 'Migration Center'\]/);
 assert.match(app,/data-open-migration-wizard/);
 assert.match(app,/dialog\.showModal\(\)/);
 assert.match(app,/migration-wizard\.html/);
});
test('guided wizard has connect scan review and clears credentials',()=>{
 for(const id of ['source','host','username','password','token','scan','results','review','plan'])assert.ok(wizard.includes('id="'+id+'"'),id);
 assert.match(wizardJs,/el\('password'\)\.value=''/);
 assert.match(wizardJs,/el\('token'\)\.value=''/);
 assert.match(wizard,/Advanced migration tools/);
});
test('Proxmox login and per-server TrueNAS fingerprint approval are scoped',()=>{
 assert.match(discovery,/proxmoxPasswordSession/);
 assert.match(discovery,/access\/ticket/);
 assert.match(discovery,/redirect:'error'/);
 assert.match(discovery,/source === 'proxmox'/);
 assert.match(discovery,/trustedFingerprint \? \{rejectUnauthorized:false\} : \{\}/);
 assert.match(discovery,/actual!==trustedFingerprint\.toUpperCase\(\)/);
 assert.match(discovery,/peerPinned=true/);
 assert.match(discovery,/if\(!peerPinned\)return finish/);
});

test('network mappings remain proposals and cannot produce a ready-to-transfer state',async()=>{
 const {planMigration}=await import('../src/migration-planner.mjs');
 const input={source:'vmware',items:[{id:'net-1',name:'Storage VLAN',type:'network'}]};
 const proposed=planMigration({...input,mappings:{'net-1':{target:'br-storage'}}});
 assert.equal(proposed.steps[0].target,'br-storage');
 assert.equal(proposed.steps[0].status,'needs-live-network-check');
 assert.deepEqual(proposed.blockers,['net-1']);
 assert.equal(proposed.migrationStarted,false);
 assert.equal(proposed.steps[0].automaticCutover,false);
 for(const target of ['br storage',['br-storage'],'/dev/eth0'])
  assert.throws(()=>planMigration({...input,mappings:{'net-1':{target}}}),/valid destination/);
 assert.equal(planMigration(input).steps[0].status,'needs-mapping');
 assert.match(wizardJs,/data-network-mapping/);
 assert.match(wizardJs,/Proposal only.*Verify VLANs/);
 assert.match(wizardJs,/resetMigrationMappings\(\);inventory=result.items/);
});

test('operator proposal reaches the read-only planner and does not persist across new scans',async()=>{
 const {runInContext,createContext}=await import('node:vm');
 const {planMigration}=await import('../src/migration-planner.mjs');
 const proposals=[], inputs=[], elements=new Map();
 const get=id=>{
  if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',classList:{toggle(){}},
   addEventListener(){},querySelectorAll:selector=>selector==='[data-network-mapping]'?inputs:[]});
  return elements.get(id);
 };
 get('source').value='vmware';
 const ctx=createContext({document:{getElementById:get},fetch:async (path,opts)=>{
  assert.equal(path,'/api/migration/plan');
  const request=JSON.parse(opts.body);proposals.push(request);
  return {ok:true,json:async()=>planMigration(request)};
 }});
 runInContext(wizardJs,ctx);
 runInContext("currentSelection=[{id:'net-1',name:'Storage VLAN',type:'network'}]",ctx);
 await runInContext('checkMigrationMappings()',ctx);
 assert.match(get('plan').innerHTML,/Proposed bridge or interface for Storage VLAN/);
 assert.match(get('plan').innerHTML,/Network interface mapping requires a separate destination network check/);
 inputs.push({value:' br-storage '});
 await runInContext('checkMigrationMappings()',ctx);
 assert.deepEqual(proposals.at(-1).mappings,{'net-1':{target:'br-storage'}});
 assert.match(get('plan').innerHTML,/Needs live network check/);
 inputs[0].value='';
 await runInContext('checkMigrationMappings()',ctx);
 assert.deepEqual(proposals.at(-1).mappings,{});
 inputs[0].value='br-old';
 await runInContext('checkMigrationMappings()',ctx);
 runInContext('resetMigrationMappings()',ctx);
 inputs.length=0;
 await runInContext('checkMigrationMappings()',ctx);
 assert.deepEqual(proposals.at(-1).mappings,{});
});
