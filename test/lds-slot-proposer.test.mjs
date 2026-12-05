import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
import {createSlotAcceptor} from '../src/lds-slot-acceptor.mjs';
import {proposeSlot} from '../src/lds-slot-proposer.mjs';
const members=['a','b','c'];
test('majority survives partition and recovers previously chosen value',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-majority-'));
 const wals=new Map(), nodes=new Map();
 t.after(async()=>{for(const w of wals.values())await w.close();await rm(dir,{recursive:true,force:true});});
 async function start(id){const w=await openMetadataWal(join(dir,id));wals.set(id,w);nodes.set(id,createSlotAcceptor(w,members));}
 for(const id of members)await start(id);
 function run(ballot,value,reachable){
 return proposeSlot({members,ballot,value,rpc:async(id,method,p)=>{
 if(!reachable.includes(id))throw Error('partition');
 const n=nodes.get(id);
 return method==='prepare'?n.prepare(p.ballot,ballot[1]):n.accept(p.ballot,ballot[1],p.value);
 }});
 }
 assert.equal((await run([1,'a'],'first',['a','b'])).chosen,true);
 assert.equal((await run([2,'c'],'other',['c'])).chosen,false);
 await wals.get('b').close();await start('b');
 const recovered=await run([3,'c'],'other',['b','c']);
 assert.equal(recovered.chosen,true);assert.equal(recovered.value,'first');
 assert.equal((await run([1,'a'],'first',['a','b'])).chosen,false);
});
test('unresponsive peers are bounded and cannot form a quorum',async()=>{
 const result=await proposeSlot({members,ballot:[1,'a'],value:'x',timeoutMs:25,rpc:()=>new Promise(()=>{})});
 assert.deepEqual(result,{chosen:false});
});
test('malformed accepted ballot fails closed',async()=>{
 await assert.rejects(proposeSlot({members,ballot:[1,'a'],value:'x',rpc:async()=>({ok:true,promised:[1,'a'],accepted:{ballot:[2,'b'],value:'y'}})}),/invalid accepted/);
});
