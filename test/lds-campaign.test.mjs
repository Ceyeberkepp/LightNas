import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
import {createElectionState} from '../src/lds-election-state.mjs';
import {campaign} from '../src/lds-campaign.mjs';
const members=['a','b','c'], log={lastLogTerm:0,lastLogIndex:0};
async function cluster(t) {
  const dir=await mkdtemp(join(tmpdir(),'lds-election-'));
  const states={}, wals=[];
  t.after(async()=>{for(const wal of wals) await wal.close(); await rm(dir,{recursive:true,force:true});});
  for(const id of members){
    const wal=await openMetadataWal(join(dir,id)); wals.push(wal);
    states[id]=createElectionState(wal,members);
  }
  const vote=(peer,v)=>states[peer].requestVote({...v,localLogTerm:0,localLogIndex:0});
  return {states,vote};
}
test('majority with one unavailable voter',async t=>{
  const {states,vote}=await cluster(t);
  const result=await campaign({id:'a',members,state:states.a,log,requestVote:(p,v)=>p==='c'?Promise.reject(Error('offline')):vote(p,v)});
  assert.deepEqual(result,{term:1,won:true,voters:['a','b']});
});
test('isolated candidate cannot win and network wait is bounded',async t=>{
  const {states}=await cluster(t);
  const result=await campaign({id:'a',members,state:states.a,log,timeoutMs:20,requestVote:()=>new Promise(()=>{})});
  assert.equal(result.won,false); assert.deepEqual(result.voters,['a']);
});
test('higher term overrides apparent majority',async t=>{
  const {states,vote}=await cluster(t);
  await states.c.observeTerm(3);
  const result=await campaign({id:'a',members,state:states.a,log,requestVote:vote});
  assert.equal(result.won,false); assert.equal(states.a.snapshot().term,3);
});
test('concurrent candidates cannot both win the same term',async t=>{
  const {states,vote}=await cluster(t);
  const results=await Promise.all(['a','b'].map(id=>campaign({id,members,state:states[id],log,requestVote:vote})));
  assert.ok(results.filter(r=>r.won).length<=1);
});
