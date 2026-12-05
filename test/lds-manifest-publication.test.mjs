import test from 'node:test';
import assert from 'node:assert/strict';
import {createSlotAcceptor} from '../src/lds-slot-acceptor.mjs';
import {LdsReplicaSet} from '../src/lds-replica-set.mjs';
import {publishManifest} from '../src/lds-manifest-publication.mjs';
import {createHash} from 'node:crypto';
const members=['a','b','c'];
function setup(){
 const slots=new Map(), offline=new Set(), unavailable=new Set();
 const replicas=new LdsReplicaSet(members.map(id=>{
 const chunks=new Map();
 return {id,domain:id,store:{async put(b){if(unavailable.has(id))throw Error('offline');const h=createHash('sha256').update(b).digest('hex');chunks.set(h,b);return h;},async get(h){if(unavailable.has(id)||!chunks.has(h))throw Error('missing');return chunks.get(h);}}};
 }));
 function rpcForSlot(slot){
 if(!slots.has(slot))slots.set(slot,new Map(members.map(id=>{
 const records=[];return [id,createSlotAcceptor({replay:()=>records,async append(value){records.push({value:structuredClone(value)});}},members)];
 })));
 return async(id,method,p)=>{if(offline.has(id))throw Error('partition');const a=slots.get(slot).get(id);return method==='prepare'?a.prepare(p.ballot,p.ballot[1]):a.accept(p.ballot,p.ballot[1],p.value);};
 }
 return {offline,unavailable,publish:(data,ballot,slot='version1')=>publishManifest({slot,ballot,members,replicas,data:Buffer.from(data),rpcForSlot})};
}
test('competing manifest recovers chosen content and does not acknowledge replacement',async()=>{
 const s=setup();
 const a=await s.publish('first',[1,'a']);
 assert.equal(a.committed,true);
 s.offline.add('a');
 const b=await s.publish('second',[2,'b']);
 assert.deepEqual(b,{committed:false,chosen:a.chosen,recovered:true});
 assert.equal((await s.publish('second',[3,'b'],'version2')).committed,true);
});
test('minority consensus cannot publish despite durable chunk quorum',async()=>{
 const s=setup();s.offline.add('b');s.offline.add('c');
 assert.deepEqual(await s.publish('data',[1,'a']),{committed:false});
});
test('chunk minority cannot initiate metadata publication',async()=>{
 const s=setup();s.unavailable.add('b');s.unavailable.add('c');
 await assert.rejects(s.publish('data',[1,'a']),/quorum unavailable/);
});
