import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,lstat,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createConnection} from 'node:net';
import {serveLdsMount} from '../src/lds-mount-transport.mjs';

function request(path,body){
 return new Promise((resolve,reject)=>{
   const socket=createConnection(path);
   let output='';
   socket.setTimeout(2000,()=>socket.destroy(Error('timeout')));
   socket.on('connect',()=>socket.write(body+'\n'));
   socket.on('data',c=>output+=c.toString());
   socket.on('error',reject);
   socket.on('close',()=>resolve(output?JSON.parse(output):null));
 });
}
test('private socket serves real contract and rejects writes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-sock-'));
 const path=join(dir,'m.sock');
 let server;
 try{
  server=await serveLdsMount({stat:async()=>({id:'x',size:3}),readRange:async()=>Buffer.from('abc')},{socketPath:path});
  assert.equal((await lstat(path)).mode&0o777,0o600);
  assert.deepEqual(await request(path,JSON.stringify({op:'read',path:'/file',offset:0,length:3})),{ok:true,result:{data:'YWJj',length:3}});
  assert.deepEqual(await request(path,JSON.stringify({op:'write',path:'/file'})),{ok:false,error:'EROFS'});
  assert.deepEqual(await request(path,'not json'),{ok:false,error:'EINVAL'});
  await assert.rejects(serveLdsMount({},{socketPath:path}),/already exists/);
  assert.equal(await request(path,'x'.repeat(8192)),null);
  await server.close(); await assert.rejects(lstat(path),{code:'ENOENT'});
 }finally{await server?.close();await rm(dir,{recursive:true,force:true});}
});
test('bridge refuses shared parent and preserves existing files',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-sock-'));
 try{
  const shared=join(dir,'shared');await mkdir(shared,{mode:0o755});
  await assert.rejects(serveLdsMount({},{socketPath:join(shared,'m.sock')}),/private directory/);
  const existing=join(dir,'m.sock');await writeFile(existing,'keep');
  await assert.rejects(serveLdsMount({},{socketPath:existing}),/already exists/);
  assert.equal((await lstat(existing)).size,4);
 }finally{await rm(dir,{recursive:true,force:true});}
});
