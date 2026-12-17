import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLocalInventorySigner} from '../src/cluster-inventory-exchange.mjs';
import {openInventoryChallenges} from '../src/cluster-inventory-challenges.mjs';
import {createClusterInventoryRegistry} from '../src/cluster-inventory-registry.mjs';

test('cached reports scope to the dashboard, reject older data and disappear on key rotation',async t=>{
  const base=await mkdtemp(join(tmpdir(),'lightnas-inventory-registry-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  let now=1000,observed=now,workload='old';
  const clock=()=>now;
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const nodeId='lab',audience='test-nas';
  const row={nodeId,active:true,generation:1,publicKey:publicKey.export({format:'pem',type:'spki'})};
  const challenges=await openInventoryChallenges(join(base,'store'),{clock});
  const registry=createClusterInventoryRegistry({audience,challenges,clock,getEnrollment:n=>n===nodeId?row:null});
  const sign=createLocalInventorySigner({nodeId,audience,clock:()=>observed,
    privateKey:privateKey.export({format:'pem',type:'pkcs8'}),
    collect:()=>({vms:[{id:'101',name:workload}],containers:[],apps:[]})});
  const first=await registry.issue(nodeId),old=await sign(first);
  now=observed=1100;workload='new';
  const second=await registry.issue(nodeId);
  assert.equal(await registry.submit(second.value,await sign(second)),true);
  assert.equal(await registry.submit(first.value,old),false);
  const nodes=[{id:'local',name:'Home'},{id:'lab',name:'Lab'}];
  const options={enterprise:true,enabled:true,localNodeId:'local',nodes,hiddenSidebar:['nodes'],
    selection:{kind:'node',id:'local'},maxAgeMs:100};
  const visible=await registry.workspace(options);
  assert.equal(visible.sidebar,null);
  assert.deepEqual(visible.dashboard.workloads.vms,[]);
  assert.equal(visible.global.workloads.vms[0].name,'new');
  assert.equal((await registry.workspace({...options,enterprise:false})).global.workloads.vms.length,0);
  assert.equal((await registry.workspace({...options,nodes:nodes.slice(0,1)})).global.workloads.vms.length,0);
  now=1201;
  const stale=await registry.workspace(options);
  assert.equal(stale.global.nodes[1].inventory,'stale');
  assert.equal(stale.global.workloads.vms.length,0);
  now=1200;
  row.generation+=2; // A revoke and renew must invalidate an earlier same-key report.
  assert.equal((await registry.workspace(options)).global.nodes[1].inventory,'missing');
  row.generation=1; // Test a separate key-rotation path.
  row.publicKey=generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'});
  assert.equal((await registry.workspace(options)).global.nodes[1].inventory,'missing');
});
