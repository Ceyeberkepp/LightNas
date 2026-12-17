import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLocalInventorySigner,createInventoryExchange} from '../src/cluster-inventory-exchange.mjs';
import {openInventoryChallenges} from '../src/cluster-inventory-challenges.mjs';
import {projectClusterInventory} from '../src/cluster-inventory-view.mjs';

test('two enrolled nodes contribute distinct workloads without publishing private metadata',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lightnas-exchange-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const clock=()=>4000,audience='appliance',rows=new Map();
  const challenges=await openInventoryChallenges(join(dir,'challenge'),{clock});
  const exchange=createInventoryExchange({audience,challenges,getEnrollment:node=>rows.get(node),clock});
  const signers=new Map();
  for (const nodeId of ['alpha','beta']) {
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    rows.set(nodeId,{nodeId,active:true,publicKey:publicKey.export({format:'pem',type:'spki'})});
    signers.set(nodeId,createLocalInventorySigner({nodeId,audience,clock,
      privateKey:privateKey.export({format:'pem',type:'pkcs8'}),
      collect:async()=>({vms:[{id:'101',name:'Web',secret:'must stay on node'}],containers:[],apps:[]})}));
  }
  assert.equal(await exchange.issue('unknown'),null);
  const alpha=await exchange.issue('alpha'), beta=await exchange.issue('beta');
  assert.equal(await signers.get('alpha')(beta),null);
  const [reportA,reportB]=await Promise.all([signers.get('alpha')(alpha),signers.get('beta')(beta)]);
  assert.equal(reportA.payload.includes('must stay on node'),false);
  assert.equal(await exchange.accept(alpha.value,reportB),null);
  const snapshots=await Promise.all([exchange.accept(alpha.value,reportA),exchange.accept(beta.value,reportB)]);
  const view=projectClusterInventory({nodes:[{id:'alpha',name:'Home'},{id:'beta',name:'Lab'}],
    snapshots,now:clock(),maxAgeMs:100});
  assert.equal(view.complete,true);
  assert.equal(new Set(view.workloads.vms.map(x=>x.key)).size,2);
  assert.equal(await exchange.accept(alpha.value,reportA),null);
  const beforeRevocation=await exchange.issue('beta');
  const staleGrant=await signers.get('beta')(beforeRevocation);
  rows.get('beta').active=false;
  assert.equal(await exchange.accept(beforeRevocation.value,staleGrant),null);
  assert.equal(await exchange.issue('beta'),null);
});
