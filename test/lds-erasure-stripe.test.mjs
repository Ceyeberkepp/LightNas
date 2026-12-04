import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {LdsErasureStripeStore} from '../src/lds-erasure-stripe.mjs';

// Separate small XOR reference for exercising placement and durability without
// pretending that the native Rust executable was compiled.
const xor=shards=>Buffer.from(shards[0].map((_,i)=>shards.reduce((v,b)=>v^b[i],0)));
const codec={
 async encode(data){return [xor(data)];},
 async recover(shards){const i=shards.indexOf(null);return [{index:i,bytes:xor(shards.filter(Boolean))}];}
};
async function fixture(fn) {
 const root=await mkdtemp(join(tmpdir(),'lds-stripe-'));
 try{
  const nodes=[];
  for(let i=0;i<3;i++)nodes.push({id:'n'+i,domain:'d'+i,store:await new LdsChunkStore(join(root,'n'+i)).init()});
  await fn(root,nodes);
 }finally{await rm(root,{recursive:true,force:true});}
}
test('stripe placement, degraded reads, missing repair and corrupt no-overwrite',()=>fixture(async(root,nodes)=>{
 const engine=new LdsErasureStripeStore(nodes,{data:2,parity:1,codec});
 const data=[Buffer.from('first'),Buffer.from('other')];
 const m=await engine.putStripe(data);
 assert.deepEqual(await engine.readStripe(m),data);
 await rm(join(root,'n0','chunks',m.ids[0]));
 assert.deepEqual(await engine.readStripe(m),data);
 assert.equal((await engine.repairMissing(m))[0].status,'repaired');
 await writeFile(join(root,'n1','chunks',m.ids[1]),'wrong');
 assert.deepEqual(await engine.readStripe(m),data);
 assert.equal((await engine.repairMissing(m))[1].status,'corrupt');
 await rm(join(root,'n0','chunks',m.ids[0]));
 await assert.rejects(engine.readStripe(m),/insufficient verified/);
 await assert.rejects(engine.readStripe({...m,placement:['n1','n0','n2']}),/placement/);
}));
test('failed shard publication returns no manifest and duplicate failure domains rejected',()=>fixture(async(root,nodes)=>{
 assert.throws(()=>new LdsErasureStripeStore([nodes[0],nodes[1],{...nodes[2],domain:'d1'}],{data:2,parity:1,codec}),/independent/);
 nodes[2].store={get:async()=>{},put:async()=>{throw Error('offline');}};
 const engine=new LdsErasureStripeStore(nodes,{data:2,parity:1,codec});
 await assert.rejects(engine.putStripe([Buffer.from('a'),Buffer.from('b')]),/publication unavailable/);
}));

test('healthy stripe reads do not access parity nodes or the native worker',()=>fixture(async(root,nodes)=>{
 const engine=new LdsErasureStripeStore(nodes,{data:2,parity:1,codec});
 const data=[Buffer.from('first'),Buffer.from('other')];
 const manifest=await engine.putStripe(data);
 let parityReads=0;
 nodes[2].store.get=async()=>{parityReads++;throw Error('unexpected parity read');};
 assert.deepEqual(await engine.readStripe(manifest),data);
 assert.equal(parityReads,0);
}));

test('native dual-parity stripe survives two lost data stores and restores them',
 {skip:!process.env.LDS_PARITY_BINARY},async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-dual-parity-'));
 try {
  const nodes=[];
  for(let i=0;i<5;i++)nodes.push({id:'n'+i,domain:'d'+i,store:await new LdsChunkStore(join(root,'n'+i)).init()});
  const engine=new LdsErasureStripeStore(nodes,{data:3,parity:2,binary:process.env.LDS_PARITY_BINARY});
  const data=['alpha','bravo','delta'].map(b=>Buffer.from(b));
  const manifest=await engine.putStripe(data);
  for(const i of [0,2])await rm(join(root,'n'+i,'chunks',manifest.ids[i]));
  assert.deepEqual(await engine.readStripe(manifest),data);
  const repaired=await engine.repairMissing(manifest);
  assert.equal(repaired[0].status,'repaired');assert.equal(repaired[2].status,'repaired');
  assert.deepEqual(await engine.readStripe(manifest),data);
 }finally{await rm(root,{recursive:true,force:true});}
});
