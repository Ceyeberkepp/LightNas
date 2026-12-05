import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {ParallelIsoUploads} from '../src/parallel-iso-upload.mjs';

async function fixture(t){
 const directory=await mkdtemp(join(tmpdir(),'lightnas-iso-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const temporary=join(directory,'.disk.iso.part'),destination=join(directory,'disk.iso');
 const uploads=new ParallelIsoUploads({chunkBytes:4});
 const send=(start,data,total=12)=>uploads.receive({temporary,destination,
   range:{start,end:Math.min(start+4,total)-1,total,length:Math.min(4,total-start)},
   request:Readable.from([Buffer.from(data)]),availableBytes:1000,reserveBytes:0});
 return {send,temporary,destination};
}
test('parallel ranges publish in original order only after every chunk completes',async(t)=>{
 const {send,destination}=await fixture(t);
 assert.equal((await send(0,'abcd')).complete,false);
 assert.equal((await send(8,'ijkl')).complete,false);
 await assert.rejects(stat(destination),{code:'ENOENT'});
 assert.equal((await send(4,'efgh')).complete,true);
 assert.equal(await readFile(destination,'utf8'),'abcdefghijkl');
 assert.equal((await send(4,'efgh')).complete,true);
 assert.equal(await readFile(destination,'utf8'),'abcdefghijkl');
});
test('concurrent ranges do not overlap or publish partial image',async(t)=>{
 const {send,destination}=await fixture(t);
 await send(0,'abcd');
 await Promise.all([send(8,'ijkl'),send(4,'efgh')]);
 assert.equal(await readFile(destination,'utf8'),'abcdefghijkl');
});
test('failed range preserves other ranges and exact retry completes image',async(t)=>{
 const {send,destination}=await fixture(t);
 await send(0,'abcd');
 await assert.rejects(send(4,'ef'),/incomplete/);
 await assert.rejects(send(4,'efghi'),/exceeds/);
 await send(8,'ijkl');
 await assert.rejects(stat(destination),{code:'ENOENT'});
 await send(4,'efgh');
 assert.equal(await readFile(destination,'utf8'),'abcdefghijkl');
});
test('session requires first chunk and rejects inconsistent range boundaries',async(t)=>{
 const {send}=await fixture(t);
 await assert.rejects(send(4,'efgh'),/expired/);
 await assert.rejects(send(1,'xxxx'),/boundary/);
 await send(0,'abcd');
 await assert.rejects(send(4,'efgh',16),/does not match/);
});
