import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
import {createMetadataFence} from '../src/lds-metadata-fence.mjs';
const members=['a','b','c'];
test('fence survives restart and rejects stale or conflicting leaders',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-fence-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'wal');
 let wal=await openMetadataWal(path);
 try {
 const f=createMetadataFence(wal,members);
 await assert.rejects(f.append(1,'a',{}),/fenced/);
 await f.advance(1,'a'); await f.append(1,'a',{x:1});
 await f.advance(2,'b');
 await assert.rejects(f.advance(2,'a'),/conflicting/);
 await assert.rejects(f.append(1,'a',{}),/fenced/);
 } finally {await wal.close();}
 wal=await openMetadataWal(path);
 try {
 const f=createMetadataFence(wal,members);
 assert.deepEqual(f.snapshot(),{term:2,leader:'b'});
 await assert.rejects(f.append(1,'a',{}),/fenced/);
 await f.append(2,'b',{x:2});
 } finally {await wal.close();}
});
test('queued fence advancement precedes subsequent stale write',async()=>{
 const records=[];
 const f=createMetadataFence({replay:()=>records,append:async value=>{records.push({value});return records.length;}},members);
 await f.advance(1,'a');
 const advance=f.advance(2,'b');
 const stale=assert.rejects(f.append(1,'a',{}),/fenced/);
 await Promise.all([advance,stale]);
 assert.equal(records.length,2);
});
test('persistence failure disables further mutations',async()=>{
 const f=createMetadataFence({replay:()=>[],append:async()=>{throw Error('disk failure');}},members);
 await assert.rejects(f.advance(1,'a'),/disk failure/);
 await assert.rejects(f.advance(2,'b'),/recovery/);
 assert.throws(()=>f.snapshot(),/recovery/);
});
test('invalid replay fails closed',()=>{
 assert.throws(()=>createMetadataFence({replay:()=>[{value:{kind:'mutation',term:1,leader:'a',value:{}}}]},members),/history/);
});
