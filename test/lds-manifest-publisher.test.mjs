import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
import {createSlotAcceptor} from '../src/lds-slot-acceptor.mjs';
import {createManifestPublisher} from '../src/lds-manifest-publisher.mjs';
const members=['a','b','c'];
test('publisher never reuses ballot after restart and recovers chosen manifest',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-publisher-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const chunks=new Map(), slots=new Map(), ballots=[];
 const replicas={async put(b){const id=createHash('sha256').update(b).digest('hex');chunks.set(id,b);return {id};},async get(id){assert.ok(chunks.has(id));return chunks.get(id);}};
 const rpcForSlot=slot=>{
  if(!slots.has(slot))slots.set(slot,new Map(members.map(id=>{
   const records=[];return [id,createSlotAcceptor({replay:()=>records,async append(value){records.push({value});}},members)];
  })));
  return async(peer,method,p)=>{
   if(method==='prepare')ballots.push(p.ballot[0]);
   const a=slots.get(slot).get(peer);
   return method==='prepare'?a.prepare(p.ballot,'a'):a.accept(p.ballot,'a',p.value);
  };
 };
 const path=join(dir,'ballots');
 let wal=await openMetadataWal(path), first;
 try{
  const publisher=createManifestPublisher({id:'a',members,ballotWal:wal,replicas,rpcForSlot});
  first=await publisher.publish('v1',Buffer.from('first'));
  assert.equal(first.committed,true);
 }finally{await wal.close();}
 wal=await openMetadataWal(path);
 try{
  const publisher=createManifestPublisher({id:'a',members,ballotWal:wal,replicas,rpcForSlot});
  assert.deepEqual(await publisher.publish('v1',Buffer.from('second')),{committed:false,chosen:first.chosen,recovered:true});
  assert.equal((await publisher.publish('v2',Buffer.from('second'))).committed,true);
  assert.deepEqual([...new Set(ballots)],[1,2,3]);
 }finally{await wal.close();}
});
test('ballot persistence failure prevents chunk and consensus operations',async()=>{
 const never=()=>assert.fail('unexpected storage operation');
 const publisher=createManifestPublisher({id:'a',members,ballotWal:{replay:()=>[],async append(){throw Error('disk failure');}},replicas:{put:never,get:never},rpcForSlot:never});
 await assert.rejects(publisher.publish('v1',Buffer.from('data')),/disk failure/);
 await assert.rejects(publisher.publish('v2',Buffer.from('data')),/recovery/);
});
