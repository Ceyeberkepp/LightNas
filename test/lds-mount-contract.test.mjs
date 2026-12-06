import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openNamespace} from '../src/lds-namespace.mjs';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {createLdsMountContract} from '../src/lds-mount-contract.mjs';

test('mount contract reads real durable LDS chunks, directories and snapshots',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-mount-'));
 let ns;
 try {
  const chunks=await new LdsChunkStore(join(root,'store')).init();
  ns=await openNamespace(join(root,'metadata.wal'),chunks);
  await ns.mkdir('/data');
  await ns.write('/data/file',Buffer.from('original'));
  await ns.createSnapshot('before');
  await ns.write('/data/file',Buffer.from('updated'));
  const live=createLdsMountContract(ns);
  const snap=createLdsMountContract(ns,{snapshot:'before'});
  assert.equal((await live({op:'getattr',path:'/'})).type,'directory');
  assert.equal((await live({op:'getattr',path:'/data/file'})).size,7);
  assert.deepEqual(await live({op:'readdir',path:'/data'}),{entries:[{name:'file',type:'file'}],next:null});
  assert.equal(Buffer.from((await live({op:'read',path:'/data/file',offset:2,length:3})).data,'base64').toString(),'dat');
  assert.equal(Buffer.from((await snap({op:'read',path:'/data/file',offset:0,length:20})).data,'base64').toString(),'original');
  assert.equal((await live({op:'read',path:'/data/file',offset:99,length:8})).length,0);
  await assert.rejects(live({op:'write',path:'/data/file'}),{code:'EROFS'});
  await assert.rejects(live({op:'getattr',path:'/../file'}),{code:'EINVAL'});
  await assert.rejects(live({op:'read',path:'/data/file',offset:0,length:1048577}),{code:'EINVAL'});
  await ns.close();ns=await openNamespace(join(root,'metadata.wal'),chunks);
  assert.equal((await createLdsMountContract(ns)({op:'getattr',path:'/data/file'})).size,7);
 } finally {try{await ns?.close();}finally{await rm(root,{recursive:true,force:true});}}
});
test('mount contract rejects overlapping requests and releases guard after failure',async()=>{
 let release;const gate=new Promise(resolve=>{release=resolve});
 const dispatch=createLdsMountContract({stat:async()=>{await gate;throw Object.assign(Error('missing'),{code:'ENOENT'});}});
 const first=dispatch({op:'getattr',path:'/missing'});
 await assert.rejects(dispatch({op:'getattr',path:'/other'}),{code:'EBUSY'});
 release();await assert.rejects(first,{code:'ENOENT'});
 await assert.rejects(dispatch({op:'getattr',path:'/other'}),{code:'ENOENT'});
});

test('mount contract rejects unsafe end offsets before backend reads',async()=>{
 let reads=0;
 const dispatch=createLdsMountContract({stat:async()=>({}),readRange:async()=>{reads++;return Buffer.alloc(0);}});
 await assert.rejects(dispatch({op:'read',path:'/file',offset:Number.MAX_SAFE_INTEGER,length:1}),{code:'EINVAL'});
 assert.equal(reads,0);
 assert.equal((await dispatch({op:'read',path:'/file',offset:Number.MAX_SAFE_INTEGER,length:0})).length,0);
 assert.equal(reads,1);
});

test('mount directory pagination validates before listing and rejects malformed responses',async()=>{
 let calls=0;
 const dispatch=createLdsMountContract({stat:async()=>({}),readdir:async()=>{calls++;return calls===1?[{name:'a',type:'file'},{name:'b',type:'file'}]:null;}});
 await assert.rejects(dispatch({op:'readdir',path:'/',offset:Number.MAX_SAFE_INTEGER,limit:1}),{code:'EINVAL'});
 await assert.rejects(dispatch({op:'readdir',path:'/',limit:0}),{code:'EINVAL'});
 assert.equal(calls,0);
 assert.deepEqual(await dispatch({op:'readdir',path:'/',limit:1}),{entries:[{name:'a',type:'file'}],next:1});
 await assert.rejects(dispatch({op:'readdir',path:'/'}),{code:'EIO'});
});

test('mount rejects malformed inode metadata and releases request guard',async()=>{
 const invalid=[null,{}, {id:'x',type:'symlink',size:1},{id:'x',size:-1},{id:'x',size:Number.MAX_SAFE_INTEGER+1},{id:'',size:0}];
 let entry;
 const dispatch=createLdsMountContract({stat:async()=>entry});
 for (const value of invalid) {
  entry=value;
  await assert.rejects(dispatch({op:'getattr',path:'/file'}),{code:'EIO'});
 }
 entry={id:'legacy-file',size:0};
 assert.deepEqual(await dispatch({op:'getattr',path:'/file'}),{type:'file',id:'legacy-file',size:0,mode:0o100400});
 entry={id:'root',type:'directory'};
 assert.equal((await dispatch({op:'getattr',path:'/'})).type,'directory');
});

test('mount rejects malformed directory entries and strips unexpected metadata',async()=>{
 let entries;
 const dispatch=createLdsMountContract({stat:async()=>({}),readdir:async()=>entries});
 for (const invalid of [null,{name:'..',type:'file'},{name:'a/b',type:'file'},
   {name:'a\0b',type:'file'},{name:'x'.repeat(256),type:'file'},
   {name:'x',type:'symlink'},{name:'',type:'directory'}]) {
  entries=[invalid];
  await assert.rejects(dispatch({op:'readdir',path:'/'}),{code:'EIO'});
 }
 entries=[{name:'a',type:'file'},{name:'a',type:'directory'}];
 await assert.rejects(dispatch({op:'readdir',path:'/'}),{code:'EIO'});
 entries=[{name:'valid',type:'directory',internalPath:'/private'}];
 assert.deepEqual(await dispatch({op:'readdir',path:'/'}),{entries:[{name:'valid',type:'directory'}],next:null});
});

test('mount rejects duplicate names spanning directory pages',async()=>{
 const entries=[{name:'a',type:'file'},{name:'b',type:'file'},{name:'a',type:'directory'}];
 const dispatch=createLdsMountContract({stat:async()=>({}),readdir:async()=>entries});
 await assert.rejects(dispatch({op:'readdir',path:'/',offset:0,limit:1}),{code:'EIO'});
 await assert.rejects(dispatch({op:'readdir',path:'/',offset:2,limit:1}),{code:'EIO'});
 entries.pop();
 assert.deepEqual(await dispatch({op:'readdir',path:'/',limit:1}),{entries:[{name:'a',type:'file'}],next:1});
});

test('mount rejects lossy UTF-8 aliases without rejecting valid Unicode',async()=>{
 let calls=0;
 let entries=[{name:'\uD800',type:'file'}];
 const dispatch=createLdsMountContract({stat:async()=>{calls++;return {id:'x',size:0};},readdir:async()=>entries});
 for(const path of ['/\uD800','/\uDC00']) await assert.rejects(dispatch({op:'getattr',path}),{code:'EINVAL'});
 assert.equal(calls,0);
 await assert.rejects(dispatch({op:'readdir',path:'/'}),{code:'EIO'});
 entries=[{name:'\uFFFD',type:'file'},{name:'\uD83D\uDE00',type:'file'}];
 assert.deepEqual(await dispatch({op:'readdir',path:'/'}),{entries,next:null});
 assert.equal((await dispatch({op:'getattr',path:'/\uD83D\uDE00'})).id,'x');
 assert.equal(calls,1);
});
