import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {LdsNativeParity} from '../src/lds-native-parity.mjs';

const digest=b=>createHash('sha256').update(b).digest('hex');
const data=[Buffer.from([0x80,3]),Buffer.from([0x80,5]),Buffer.from([1,9])];
const parity=[Buffer.from([1,15]),Buffer.from([0x99,0x2d])];
const all=[...data,...parity];
const options={data:3,parity:2,size:2,ids:all.map(digest)};

test('native parity adapter bounds input and requires authenticated expected digests',async()=>{
 const p=new LdsNativeParity('/nonexistent/lds-parity');
 await assert.rejects(p.encode([Buffer.alloc(0),Buffer.alloc(0)]),RangeError);
 await assert.rejects(p.encode([Buffer.alloc(1),Buffer.alloc(2)]),/size mismatch/);
 await assert.rejects(p.recover([null,null,null,...parity],options),/insufficient verified/);
 await assert.rejects(p.recover(all,{...options,ids:['bad']}),/expected digests/);
 await assert.rejects(p.encode(data),{code:'ENOENT'});
});

test('native adapter rejects fraudulent recovery, oversized output and deadlines',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-native-parity-'));
 try {
  const binary=join(root,'worker');
  await writeFile(binary,'#!/bin/sh\ncat >/dev/null\nprintf "\\000\\000"\n',{mode:0o700});
  const p=new LdsNativeParity(binary);
  await assert.rejects(p.recover([null,...all.slice(1)],options),/checksum mismatch/);
  await assert.rejects(p.encode(data),/truncated/);
  await writeFile(binary,'#!/bin/sh\ncat >/dev/null\nprintf "123456789"\n',{mode:0o700});
  await assert.rejects(p.encode(data),/exceeds expected size/);
  await writeFile(binary,'#!/bin/sh\nexec sleep 5\n',{mode:0o700});
  await assert.rejects(new LdsNativeParity(binary,{timeoutMs:50}).encode(data),/deadline/);
 } finally {await rm(root,{recursive:true,force:true});}
});

test('compiled Rust backend matches golden P/Q vector and recovers every erased pair',
 {skip:!process.env.LDS_PARITY_BINARY},async()=>{
 const p=new LdsNativeParity(process.env.LDS_PARITY_BINARY);
 assert.deepEqual(await p.encode(data,2),parity);
 assert.deepEqual(await p.encode(data,1),parity.slice(0,1));
 for(let i=0;i<all.length;i++)for(let j=i;j<all.length;j++){
   const shards=all.map((b,k)=>k===i||k===j?null:b);
   assert.deepEqual(await p.recover(shards,options),[...new Set([i,j])].map(index=>({index,bytes:all[index]})));
 }
 const corrupt=[Buffer.from('xx'),...all.slice(1)];
 assert.deepEqual(await p.recover(corrupt,options),[{index:0,bytes:data[0]}]);
});
