import test from 'node:test';
import assert from 'node:assert/strict';
import {createConnection} from 'node:net';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {openNamespace} from '../src/lds-namespace.mjs';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {openLdsMountIpc,handleLdsMountRequest} from '../src/lds-mount-ipc.mjs';

function rpc(path,request) {
  return new Promise((resolve,reject) => {
    const socket=createConnection(path), parts=[];
    socket.on('error',reject);
    socket.on('close',()=>reject(Error('Socket closed before response')));
    socket.on('data',chunk=>parts.push(chunk));
    socket.on('end',()=>{
      try {resolve(JSON.parse(Buffer.concat(parts).toString()));}
      catch(error) {reject(error);}
    });
    socket.on('connect',()=>socket.end(request));
  });
}
const request=(ipc,op,path,extra={})=>rpc(ipc.path,JSON.stringify({op,path,...extra}));
test('private local IPC reads durable files and snapshots without enabling mutations',async()=>{
  const root=await mkdtemp(join(tmpdir(),'lds-ipc-test-'));
  let ns, ipc, snap;
  try {
    const chunks=await new LdsChunkStore(join(root,'chunks')).init();
    ns=await openNamespace(join(root,'meta.wal'),chunks);
    await ns.mkdir('/data');
    await ns.write('/data/file',Buffer.from('before'));
    await ns.createSnapshot('first');
    await ns.write('/data/file',Buffer.from('after'));
    ipc=await openLdsMountIpc(ns,{parent:root});
    snap=await openLdsMountIpc(ns,{parent:root,snapshot:'first'});
    assert.equal((await stat(dirname(ipc.path))).mode&0o777,0o700);
    assert.equal((await stat(ipc.path)).mode&0o777,0o600);
    assert.equal((await request(ipc,'getattr','/data/file')).result.size,5);
    assert.deepEqual((await request(ipc,'readdir','/data')).result.entries,[{name:'file',type:'file'}]);
    assert.equal(Buffer.from((await request(ipc,'read','/data/file',{offset:0,length:10})).result.data,'base64').toString(),'after');
    assert.equal(Buffer.from((await request(snap,'read','/data/file',{offset:0,length:10})).result.data,'base64').toString(),'before');
    assert.deepEqual(await request(ipc,'write','/data/file'),{ok:false,error:'EROFS'});
    assert.deepEqual(await request(ipc,'getattr','/../file'),{ok:false,error:'EINVAL'});
    assert.deepEqual(await rpc(ipc.path,'{"bad":'),{ok:false,error:'EINVAL'});
    assert.deepEqual(await rpc(ipc.path,Buffer.from([0xff])),{ok:false,error:'EINVAL'});
    await ipc.close();
    await ipc.close();
    await assert.rejects(stat(dirname(ipc.path)),{code:'ENOENT'});
  } finally {
    await Promise.all([ipc?.close(),snap?.close()]);
    await ns?.close();
    await rm(root,{recursive:true,force:true});
  }
});
test('oversized requests are disconnected; internal error details stay private',async()=>{
  const ipc=await openLdsMountIpc({stat:async()=>{throw Error('secret storage path');}});
  try {
    await assert.rejects(rpc(ipc.path,'x'.repeat(16385)));
    assert.deepEqual(await request(ipc,'getattr','/'),{ok:false,error:'EIO'});
  } finally { await ipc.close(); }
});
test('close waits for already executing namespace access',async()=>{
  let release, entered;
  const started=new Promise(resolve=>entered=resolve);
  const gate=new Promise(resolve=>release=resolve);
  const ipc=await openLdsMountIpc({stat:async()=>{entered();await gate;return {type:'file',id:'a',size:1};}});
  const read=request(ipc,'getattr','/file').catch(()=>{});
  await started;
  let finished=false;
  const closing=ipc.close().then(()=>{finished=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(finished,false);
  release();
  await closing;
  await read;
  assert.equal(finished,true);
});

test('request decoding bounds inputs and exposes only public error codes',async()=>{
  const dispatch=async request=>{
    if(request.op==='read') return {length:1,data:'YQ=='};
    if(request.op==='missing') throw Object.assign(Error('private path'),{code:'ENOENT'});
    throw Error('private details');
  };
  const call=body=>handleLdsMountRequest(dispatch,Buffer.from(body));
  assert.deepEqual(await call('{"op":"read"}'),{ok:true,result:{length:1,data:'YQ=='}});
  assert.deepEqual(await call('{"op":"missing"}'),{ok:false,error:'ENOENT'});
  assert.deepEqual(await call('{}'),{ok:false,error:'EIO'});
  assert.deepEqual(await call('{'),{ok:false,error:'EINVAL'});
  assert.deepEqual(await call('x'.repeat(16385)),{ok:false,error:'EINVAL'});
  assert.deepEqual(await handleLdsMountRequest(dispatch,Buffer.from([0xff])),{ok:false,error:'EINVAL'});
});

test('disconnected clients cannot exhaust unbounded namespace operations', {timeout:15000}, async()=>{
  let release, entered;
  const gate=new Promise(resolve=>release=resolve);
  const started=new Promise(resolve=>entered=resolve);
  let calls=0;
  const ipc=await openLdsMountIpc({stat:async()=>{
    calls++; entered(); await gate;
    return {type:'file',id:'a',size:1};
  }});
  const sockets=[];
  try {
    for(let i=0;i<8;i++){
      const socket=createConnection(ipc.path);
      sockets.push(socket);
      socket.on('error',()=>{});
      await new Promise((resolve,reject)=>{
        socket.once('error',reject);
        socket.once('connect',()=>socket.end(JSON.stringify({op:'getattr',path:'/file'}),resolve));
      });
    }
    await started;
    // Allow the server to consume FINs before destroying the client ends.
    await new Promise(resolve=>setTimeout(resolve,100));
    for(const socket of sockets) socket.destroy();
    await new Promise(resolve=>setTimeout(resolve,100));
    await assert.rejects(rpc(ipc.path,JSON.stringify({op:'getattr',path:'/file'})));
    release();
    await ipc.close();
    assert.equal(calls,8);
  } finally {
    release();
    for(const socket of sockets) socket.destroy();
    await ipc.close();
  }
});
