import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
import {createBallotAllocator} from '../src/lds-ballot-allocator.mjs';
test('concurrent ballots are unique and survive restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-ballot-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const path=join(dir,'wal');
 let wal=await openMetadataWal(path);
 try{
 const a=createBallotAllocator(wal,'a');
 assert.deepEqual(await Promise.all([a.next(),a.next(9),a.next()]),[[1,'a'],[10,'a'],[11,'a']]);
 }finally{await wal.close();}
 wal=await openMetadataWal(path);
 try{
 assert.deepEqual(await createBallotAllocator(wal,'a').next(),[12,'a']);
 assert.throws(()=>createBallotAllocator(wal,'b'),/history/);
 }finally{await wal.close();}
});
test('ambiguous disk failure poisons allocator until recovery',async()=>{
 const a=createBallotAllocator({replay:()=>[],async append(){throw Error('disk');}},'a');
 await assert.rejects(a.next(),/disk/);
 await assert.rejects(a.next(),/recovery/);
});
test('invalid counters and exhaustion fail closed',async()=>{
 const a=createBallotAllocator({replay:()=>[],async append(){throw Error('unexpected append');}},'a');
 await assert.rejects(a.next(-1),/invalid/);
 await assert.rejects(a.next(Number.MAX_SAFE_INTEGER),/exhausted/);
});
