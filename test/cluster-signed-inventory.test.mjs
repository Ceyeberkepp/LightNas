import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {inventorySigningBytes,verifyNodeInventory} from '../src/cluster-signed-inventory.mjs';

function fixture(){
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const challenge={nodeId:'node-lab',audience:'primary-appliance',value:randomBytes(32).toString('base64url'),expiresAt:10_000};
  const info={nodeId:challenge.nodeId,audience:challenge.audience,challenge:challenge.value,observedAt:9000,
    vms:[{id:'101',name:'web'}],containers:[],apps:[]};
  const enrollment={nodeId:info.nodeId,publicKey:publicKey.export({type:'spki',format:'pem'})};
  const signData=(snapshot,key=privateKey)=>{
    const payload=Buffer.from(JSON.stringify(snapshot));
    return {payload,signature:sign(null,inventorySigningBytes(payload),key)};
  };
  const used=new Set();
  const consumed=async ch=>{
    if(used.has(ch.value)) return false;
    used.add(ch.value);return true;
  };
  return {challenge,info,enrollment,signData,params:{challenge,enrollment,now:9050,consumeChallenge:consumed}};
}

test('a genuine inventory uses the challenge exactly once even for simultaneous requests',async()=>{
  const f=fixture();
  const args={...f.params,...f.signData(f.info)};
  const answers=await Promise.all([verifyNodeInventory(args),verifyNodeInventory(args)]);
  assert.equal(answers.filter(Boolean).length,1);
  const accepted=answers.find(Boolean);
  assert.equal(accepted.nodeId,'node-lab');
  assert.deepEqual(accepted.vms,[{id:'101',name:'web'}]);
  assert.ok(!Object.hasOwn(accepted,'challenge'));
});

test('cross-node, wrong-audience, wrong-nonce and stale signed evidence cannot consume the valid challenge',async()=>{
  const f=fixture();
  for (const changes of [{nodeId:'another-node'},{audience:'other-appliance'},{challenge:'0'.repeat(43)},
    {observedAt:9051},{observedAt:9000-200_000},{vms:null}]) {
    assert.equal(await verifyNodeInventory({...f.params,...f.signData({...f.info,...changes})}),null);
  }
  assert.equal(await verifyNodeInventory({...f.params,now:10_001,...f.signData(f.info)}),null);
  assert.ok(await verifyNodeInventory({...f.params,...f.signData(f.info)}));
});

test('modified bytes, untrusted signer and unavailable replay store are refused',async()=>{
  const f=fixture(), bytes=f.signData(f.info);
  const wrong=generateKeyPairSync('ed25519').privateKey;
  assert.equal(await verifyNodeInventory({...f.params,...f.signData(f.info,wrong)}),null);
  assert.equal(await verifyNodeInventory({...f.params,...bytes,payload:Buffer.concat([bytes.payload,Buffer.from(' ')])}),null);
  assert.equal(await verifyNodeInventory({...f.params,...bytes,consumeChallenge:async()=>{throw new Error('fixture');}}),null);
  assert.ok(await verifyNodeInventory({...f.params,...bytes}));
});
