import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createConnection} from 'node:net';
import {openNamespace} from '../src/lds-namespace.mjs';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';

const script=resolve('scripts/lds-snapshot-service.sh');
const request=(path,body)=>new Promise((resolve,reject)=>{
 const s=createConnection(path);let output='';
 s.setTimeout(3000,()=>s.destroy(Error('timeout')));
 s.on('connect',()=>s.write(JSON.stringify(body)+'\n'));
 s.setEncoding('utf8');s.on('data',c=>output+=c);
 s.on('error',reject);s.on('end',()=>{try{resolve(JSON.parse(output));}catch(e){reject(e);}});
});
function launch(...args){
 const p=spawn('bash',[script,...args],{stdio:['ignore','pipe','pipe']});
 const exit=once(p,'exit');let stderr='';
 p.stderr.on('data',c=>stderr+=c);
 return {p,exit,stderr:()=>stderr};
}
test('snapshot service reopens durable state, serves original bytes and excludes second owner',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-snapshot-'));
 let child,ns,mount,mountExit,mountpoint;
 try{
   const chunks=await new LdsChunkStore(join(root,'store')).init();
   ns=await openNamespace(join(root,'metadata.wal'),chunks);
   await ns.mkdir('/data');await ns.write('/data/file',Buffer.from('before'));
   await ns.createSnapshot('stable');await ns.write('/data/file',Buffer.from('after'));
   await ns.close();ns=null;
   const socket=join(root,'view.sock');
   child=launch(root,'stable',socket);
   const ready=new Promise((resolve,reject)=>{
      child.p.stdout.on('data',c=>{if(c.toString().includes('LDS snapshot ready'))resolve();});
      child.exit.then(()=>reject(Error(child.stderr()||'service exited')));
   });
   let timer;
   try{await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('ready timeout')),5000);})]);}
   finally{clearTimeout(timer);}
   const duplicate=launch(root,'stable',join(root,'other.sock'));
   assert.notEqual((await duplicate.exit)[0],0);
   assert.deepEqual(await request(socket,{op:'info'}),{ok:true,result:{version:1,readOnly:true,snapshot:'stable'}});
   const r=await request(socket,{op:'read',path:'/data/file',offset:0,length:10});
   assert.equal(Buffer.from(r.result.data,'base64').toString(),'before');
   assert.deepEqual(await request(socket,{op:'write',path:'/data/file'}),{ok:false,error:'EROFS'});
   if(process.env.LDS_MOUNT_BINARY){
     const probe=spawn(process.env.LDS_MOUNT_BINARY,[socket,'--probe'],{stdio:'inherit'});
     assert.equal((await once(probe,'exit'))[0],0);
     if(process.env.LDS_MOUNT_KERNEL==='1'){
       mountpoint=join(root,'mount');await mkdir(mountpoint);
       mount=spawn(process.env.LDS_MOUNT_BINARY,[socket,mountpoint],{stdio:'inherit'});
       mountExit=once(mount,'exit');
       for(let i=0;i<100;i++){
         if(spawnSync('mountpoint',['-q',mountpoint]).status===0)break;
         if(mount.exitCode!==null)throw Error('native mount exited');
         await new Promise(r=>setTimeout(r,100));
       }
       assert.equal(spawnSync('mountpoint',['-q',mountpoint]).status,0,'kernel mount never became ready');
       assert.deepEqual(await readdir(join(mountpoint,'data')),['file']);
       assert.equal(await readFile(join(mountpoint,'data/file'),'utf8'),'before');
       await assert.rejects(writeFile(join(mountpoint,'data/file'),'overwrite'),{code:'EROFS'});
     }
   }
 }finally{
   if(mount){
     if(spawnSync('mountpoint',['-q',mountpoint]).status===0){
       const result=spawnSync('fusermount3',['-u',mountpoint],{stdio:'inherit'});
       assert.equal(result.status,0,'unmount failed; preserving test state');
     }
     if(mount.exitCode===null)mount.kill('SIGTERM');
     await mountExit;
   }
   await ns?.close();
   if(child){child.p.kill('SIGTERM');await child.exit;}
   await rm(root,{recursive:true,force:true});
 }
});
