import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {openErasureNamespace,openErasureChunkStore} from '../src/lds-erasure-chunk-store.mjs';
import {LdsErasureStripeStore} from '../src/lds-erasure-stripe.mjs';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
const xor=shards=>Buffer.from(shards[0].map((_,i)=>shards.reduce((v,b)=>v^b[i],0)));
const codec={async encode(data){return [xor(data)];},async recover(shards){return [{index:shards.indexOf(null),bytes:xor(shards.filter(Boolean))}];}};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function fixture(fn){
 const root=await mkdtemp(join(tmpdir(),'lds-ec-ns-'));
 try{
  const nodes=[];
  for(let i=0;i<3;i++)nodes.push({id:'n'+i,domain:'disk'+i,store:await new LdsChunkStore(join(root,'n'+i)).init()});
  await fn(root,nodes);
 }finally{await rm(root,{recursive:true,force:true});}
}
test('erasure-backed namespace preserves odd-length data, snapshots, degraded reads and replay',()=>fixture(async(root,nodes)=>{
 const nsPath=join(root,'namespace.wal'),manifest=join(root,'stripes.wal');
 let ns=await openErasureNamespace(nsPath,manifest,nodes,{data:2,parity:1,codec});
 try{
  await ns.mkdir('/data');
  await ns.write('/data/file',Buffer.from('abcde'));
  const original=(await ns.stat('/data/file')).chunks[0];
  await ns.createSnapshot('old');
  await ns.write('/data/file',Buffer.from('z'));
  await rm(join(root,'n0','chunks',digest(Buffer.from('abc'))));
  assert.equal((await ns.snapshotRead('old','/data/file')).toString(),'abcde');
  assert.equal((await ns.read('/data/file')).toString(),'z');
  await ns.close();
  await appendFile(manifest,Buffer.from('LDS'));
  ns=await openErasureNamespace(nsPath,manifest,nodes,{data:2,parity:1,codec});
  assert.equal((await ns.repairChunk(original))[0].status,'repaired');
  await ns.restoreSnapshot('old','RESTORE old');
  assert.equal((await ns.read('/data/file')).toString(),'abcde');
 }finally{await ns.close();}
}));
test('failed stripe write cannot replace live namespace mapping',()=>fixture(async(root,nodes)=>{
 const ns=await openErasureNamespace(join(root,'namespace.wal'),join(root,'stripes.wal'),nodes,{data:2,parity:1,codec});
 try{
  await ns.write('/file',Buffer.from('committed'));
  nodes[2].store.put=async()=>{throw Error('offline');};
  await assert.rejects(ns.write('/file',Buffer.from('not committed')),/publication unavailable/);
  assert.equal((await ns.read('/file')).toString(),'committed');
 }finally{await ns.close();}
}));
test('replay rejects malformed stripe mappings before serving files',()=>fixture(async(root,nodes)=>{
 const path=join(root,'stripes.wal'),wal=await openMetadataWal(path);
 await wal.append({kind:'stripe',id:'a'.repeat(64),length:1,manifest:{version:1,data:2,parity:1,size:1,ids:Array(3).fill('b'.repeat(64)),placement:['n1','n0','n2']}});
 await wal.close();
 await assert.rejects(openErasureChunkStore(path,new LdsErasureStripeStore(nodes,{data:2,parity:1,codec})),/invalid erasure chunk mapping/);
}));
test('rejects shared WAL paths even through existing filesystem aliases',()=>fixture(async(root,nodes)=>{
 const {link,writeFile}=await import('node:fs/promises');
 const path=join(root,'wal'),alias=join(root,'alias');
 await writeFile(path,'');await link(path,alias);
 await assert.rejects(openErasureNamespace(path,alias,nodes,{data:2,parity:1,codec}),/distinct/);
}));
test('compiled dual-parity namespace recovers two missing data shards after reopen',
 {skip:!process.env.LDS_PARITY_BINARY},async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-native-ns-'));let ns;
 try{
  const nodes=[];
  for(let i=0;i<5;i++)nodes.push({id:'n'+i,domain:'disk'+i,store:await new LdsChunkStore(join(root,'n'+i)).init()});
  const a=join(root,'namespace.wal'),b=join(root,'stripes.wal');
  const options={data:3,parity:2,binary:process.env.LDS_PARITY_BINARY};
  ns=await openErasureNamespace(a,b,nodes,options);
  await ns.write('/file',Buffer.from('abcdefghi'));
  await ns.close();
  await rm(join(root,'n0','chunks',digest(Buffer.from('abc'))));
  await rm(join(root,'n2','chunks',digest(Buffer.from('ghi'))));
  ns=await openErasureNamespace(a,b,nodes,options);
  assert.equal((await ns.read('/file')).toString(),'abcdefghi');
  const result=await ns.repairChunk((await ns.stat('/file')).chunks[0]);
  assert.equal(result[0].status,'repaired');assert.equal(result[2].status,'repaired');
 }finally{await ns?.close();await rm(root,{recursive:true,force:true});}
});
