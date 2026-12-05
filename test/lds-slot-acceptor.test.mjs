import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
import {createSlotAcceptor} from '../src/lds-slot-acceptor.mjs';
const members=['a','b','c'];
test('durable promises and accepted values survive restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-slot-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'wal');
 let wal=await openMetadataWal(path);
 try {
 const a=createSlotAcceptor(wal,members);
 assert.equal((await a.accept([1,'a'],'a','x')).ok,false);
 assert.equal((await a.prepare([1,'a'],'a')).ok,true);
 assert.equal((await a.accept([1,'a'],'a','x')).ok,true);
 await assert.rejects(a.accept([1,'a'],'a','y'),/conflicting/);
 }finally{await wal.close();}
 wal=await openMetadataWal(path);
 try{
 const a=createSlotAcceptor(wal,members);
 const p=await a.prepare([2,'b'],'b');
 assert.deepEqual(p.accepted,{ballot:[1,'a'],value:'x'});
 assert.equal((await a.accept([1,'a'],'a','x')).ok,false);
 assert.equal((await a.accept([2,'b'],'b','x')).ok,true);
 }finally{await wal.close();}
});
test('identity binding and concurrent ballot ordering',async()=>{
 const records=[];
 const a=createSlotAcceptor({replay:()=>records,append:async value=>records.push({value})},members);
 await assert.rejects(a.prepare([1,'a'],'b'),/proposer/);
 await a.prepare([1,'a'],'a');
 const p=a.prepare([1,'b'],'b');
 const old=a.accept([1,'a'],'a','x');
 assert.equal((await p).ok,true);
 assert.equal((await old).ok,false);
});
test('failed persistence prevents acknowledgements',async()=>{
 const a=createSlotAcceptor({replay:()=>[],append:async()=>{throw Error('disk');}},members);
 await assert.rejects(a.prepare([1,'a'],'a'),/disk/);
 await assert.rejects(a.prepare([2,'b'],'b'),/recovery/);
});
