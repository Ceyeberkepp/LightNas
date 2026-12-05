import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
import {createElectionState} from '../src/lds-election-state.mjs';
const members=['a','b','c'];
const vote=(candidate,term=1)=>({candidate,term,lastLogTerm:0,lastLogIndex:0,localLogTerm:0,localLogIndex:0});
test('concurrent candidates cannot both receive a vote; restart preserves vote',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-election-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'votes');
 let wal=await openMetadataWal(path);
 try {
  const s=createElectionState(wal,members);
  const results=await Promise.all([s.requestVote(vote('a')),s.requestVote(vote('b'))]);
  assert.deepEqual(results.map(x=>x.granted),[true,false]);
 } finally {await wal.close();}
 wal=await openMetadataWal(path);
 try {
  const s=createElectionState(wal,members);
  assert.equal((await s.requestVote(vote('b'))).granted,false);
  assert.equal((await s.requestVote(vote('a'))).granted,true);
  assert.equal((await s.requestVote(vote('b',2))).granted,true);
  assert.deepEqual(await s.requestVote(vote('a')), {term:2,granted:false});
 } finally {await wal.close();}
});
test('stale log rejected while higher term is persisted',async()=>{
 const records=[];
 const wal={replay:()=>records,append:async value=>records.push({value})};
 const s=createElectionState(wal,members);
 assert.equal((await s.requestVote({...vote('a',3),localLogTerm:2,localLogIndex:9})).granted,false);
 assert.deepEqual(s.snapshot(),{term:3,votedFor:null});
 assert.deepEqual(createElectionState(wal,members).snapshot(),s.snapshot());
});
test('failed persistence prevents further voting',async()=>{
 const s=createElectionState({replay:()=>[],append:async()=>{throw Error('disk failure')}},members);
 await assert.rejects(s.requestVote(vote('a')),/disk failure/);
 await assert.rejects(s.requestVote(vote('b')),/requires recovery/);
 assert.throws(()=>s.snapshot(),/requires recovery/);
});
test('conflicting durable history rejected',()=>{
 const wal={replay:()=>['a','b'].map(votedFor=>({value:{kind:'election',term:1,votedFor}}))};
 assert.throws(()=>createElectionState(wal,members),/invalid election history/);
});
