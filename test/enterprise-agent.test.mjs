import test from 'node:test';
import assert from 'node:assert/strict';
import {createEnterpriseAgent, socketInventory} from '../src/enterprise-agent.mjs';
const enterprise=()=>({verified:true,edition:'enterprise',enterpriseUseAllowed:true,expiresAt:new Date(Date.now()+60000).toISOString(),instanceId:'test'});
test('dormant until verified and unexpired enterprise entitlement',async()=>{
 let license=null, calls=0;
 const a=createEnterpriseAgent({getLicense:async()=>license,inventory:async()=>({physicalSockets:2}),checkHealth:async()=>{calls++;return {checks:[{id:'apps',healthy:true,detail:'private'}]};}});
 for(const invalid of [null,{...enterprise(),edition:'community'},{...enterprise(),verified:false},{...enterprise(),expiresAt:'2000-01-01'}]){
  license=invalid;assert.equal((await a.tick()).state,'dormant');
 }
 assert.equal(calls,0);
 license=enterprise();await a.tick();
 const status=await a.status();assert.equal(status.state,'active');assert.equal(status.hardware.physicalSockets,2);assert.deepEqual(status.health.checks,[{id:'apps',status:'healthy'}]);assert.equal(status.health.status,'unknown');
 license=null;assert.equal((await a.status()).state,'dormant');await a.tick();assert.equal(calls,1);
});
test('virtualized environments never infer physical sockets',async()=>{
 assert.equal((await socketInventory(async()=> 'lxc')).physicalSockets,null);
 const inventory=await socketInventory(async cmd=>cmd==='systemd-detect-virt'?'none':'# Socket\n0\n0\n4\n4');
 assert.equal(inventory.physicalSockets,2);
 assert.equal((await socketInventory(async cmd=>cmd==='systemd-detect-virt'?'none':'-\n0')).physicalSockets,null);
});
test('discard results when license changes during monitoring',async()=>{
 let license=enterprise();
 const a=createEnterpriseAgent({getLicense:async()=>license,inventory:async()=>({physicalSockets:1}),checkHealth:async()=>{license=null;return {checks:[]};}});
 assert.equal((await a.tick()).state,'dormant');
});
test('concurrent ticks coalesce and failed health is unknown',async()=>{
 let calls=0;const license=enterprise();
 const a=createEnterpriseAgent({getLicense:async()=>license,inventory:async()=>({physicalSockets:null}),checkHealth:async()=>{calls++;throw Error('private');}});
 await Promise.all([a.tick(),a.tick()]);assert.equal(calls,1);assert.equal((await a.status()).health.status,'unknown');
});
