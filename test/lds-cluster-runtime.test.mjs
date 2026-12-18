import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,copyFile,chmod,rm,truncate,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer,createConnection} from 'node:net';
import {createHash,X509Certificate} from 'node:crypto';

import {ldsStatus} from '../src/lds-status.mjs';
import {createLdsManagement} from '../src/lds-management.mjs';

const script=resolve('scripts/lds-cluster.sh');
async function freePort(){
 const s=createServer();
 await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});
 const port=s.address().port;
 await new Promise(r=>s.close(r));return port;
}
function launch(state,command,args=[],input){
 const p=spawn('bash',[script,state,command,...args],{stdio:['pipe','pipe','pipe']});
 let stdout='',stderr='';
 p.stdout.on('data',b=>stdout+=b);p.stderr.on('data',b=>stderr+=b);
 p.stdin.on('error',()=>{});p.stdin.end(input);
 const exit=once(p,'exit').then(([code])=>({code,stdout,stderr}));
 return {p,exit,ready:()=>new Promise((res,rej)=>{
  let timer=setTimeout(()=>rej(Error('replica startup timeout')),5000);
  const check=()=>{if(stdout.includes('"ready":true')){clearTimeout(timer);res();}};
  p.stdout.on('data',check);check();
  exit.then(r=>{clearTimeout(timer);rej(Error(r.stderr||'replica exited'));});
 })};
}
test('configured LDS cluster writes durable quorum, preserves old snapshots and recovers a missing remote replica',
 {timeout:60000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-cluster-runtime-'));
 const servers=[];
 const stop=async child=>{if(child.p.exitCode===null)child.p.kill('SIGTERM');await child.exit;};
 try{
  const ssl=(...args)=>execFileSync('openssl',args,{cwd:root,stdio:'ignore'});
  ssl('req','-x509','-newkey','rsa:2048','-nodes','-keyout','ca.key','-out','ca.pem','-subj','/CN=LDS test CA','-days','1');
  const dirs=[],pins=[];
  for(let i=0;i<4;i++){
   const dir=join(root,'n'+i);await mkdir(dir,{mode:0o700});dirs.push(dir);
   const name='n'+i;
   ssl('req','-newkey','rsa:2048','-nodes','-keyout',name+'.key','-out',name+'.csr','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1');
   ssl('x509','-req','-in',name+'.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-out',name+'.pem','-days','1','-copy_extensions','copy');
   for(const [src,dst] of [['ca.pem','ca.pem'],[name+'.pem','cert.pem'],[name+'.key','key.pem']]){
     const target=join(dir,dst);await copyFile(join(root,src),target);await chmod(target,0o600);
   }
   pins.push(new X509Certificate(await readFile(join(dir,'cert.pem'))).fingerprint256);
  }
  const config=(i,c)=>writeFile(join(dirs[i],'cluster.json'),JSON.stringify({version:1,cluster:'test',...c}),{mode:0o600});
  const peers=[];
  for(let i=0;i<3;i++){
   const port=await freePort();
   await config(i,{mode:'replica',bind:'127.0.0.1',port,allowedFingerprints:[pins[3]]});
   const server=launch(dirs[i],'serve');servers.push(server);await server.ready();
   peers.push({id:'n'+i,domain:'rack'+i,url:'https://127.0.0.1:'+port,fingerprint:pins[i]});
  }
  // A separate namespace uses only two TLS replicas. The three-replica
  // namespace below remains independent and must still tolerate one outage.
  const pairPath=join(root,'two-replica-namespace');
  await mkdir(pairPath,{mode:0o700});
  for(const file of ['ca.pem','cert.pem','key.pem']){
   const target=join(pairPath,file);await copyFile(join(dirs[3],file),target);await chmod(target,0o600);
  }
  const pairConfig={version:1,cluster:'pair',mode:'namespace',peers:peers.slice(0,2)};
  const pairConfigPath=join(pairPath,'cluster.json');
  const savePair=()=>writeFile(pairConfigPath,JSON.stringify(pairConfig),{mode:0o600});
  await savePair();
  const pairManagement=createLdsManagement({state:pairPath});
  const pairReady=await pairManagement.status();
  assert.equal(pairReady.reachable,2);
  assert.equal(pairReady.required,2);
  assert.equal((await pairManagement.init(pairReady.binding)).status,201);
  const pairRun=(command,args=[],input)=>launch(pairPath,command,args,input).exit;
  const initial=await pairRun('put',['/file'],'two copies');
  assert.equal(initial.code,0,initial.stderr);
  await stop(servers[1]);
  const degraded=await pairManagement.status();
  assert.equal(degraded.reachable,1);
  assert.equal(degraded.required,2);
  const rejected=await pairRun('put',['/file'],'must not replace');
  assert.notEqual(rejected.code,0);
  assert.match(rejected.stderr,/quorum unavailable/);
  assert.equal((await pairRun('get',['/file'])).stdout,'two copies');
  servers[1]=launch(dirs[1],'serve');await servers[1].ready();
  const recovered=await pairRun('put',['/file'],'writes resumed');
  assert.equal(recovered.code,0,recovered.stderr);
  assert.equal((await pairRun('get',['/file'])).stdout,'writes resumed');
  // Lose exactly one durable chunk file on a stopped scratch replica.
  const pairChunkId=createHash('sha256').update('writes resumed').digest('hex');
  const chunk=join(dirs[1],'store','chunks',pairChunkId);
  const metadataBefore=await readFile(join(pairPath,'metadata.wal'));
  await stop(servers[1]);
  await rm(chunk);
  servers[1]=launch(dirs[1],'serve');await servers[1].ready();
  const pairScrub=await pairRun('scrub');
  assert.equal(pairScrub.code,0,pairScrub.stderr);
  assert.deepEqual(JSON.parse(pairScrub.stdout).results.find(x=>x.id===pairChunkId).replicas.map(x=>x.status),['healthy','missing']);
  const pairRepair=await pairRun('repair');
  assert.equal(pairRepair.code,0,pairRepair.stderr);
  const repaired=JSON.parse(pairRepair.stdout).results.find(x=>x.id===pairChunkId);
  assert.deepEqual(repaired.results.map(x=>x.status),['healthy','repaired']);
  assert.equal(repaired.healthy,2);
  assert.equal((await readFile(chunk)).toString(),'writes resumed');
  assert.deepEqual(await readFile(join(pairPath,'metadata.wal')),metadataBefore);
  // Verify the restored replica alone now serves the original committed file.
  await stop(servers[0]);
  const restored=await pairRun('get',['/file']);
  assert.equal(restored.code,0,restored.stderr);
  assert.equal(restored.stdout,'writes resumed');
  servers[0]=launch(dirs[0],'serve');await servers[0].ready();
  pairConfig.peers=peers;
  await savePair();
  assert.deepEqual(await pairManagement.status(),{phase:'binding-error'});

  await config(3,{mode:'namespace',peers});
  const run=async(command,args=[],input,ok=true)=>{
   const r=await launch(dirs[3],command,args,input).exit;
   if(ok)assert.equal(r.code,0,r.stderr);else assert.notEqual(r.code,0);
   return r.stdout;
  };
  await run('init');await run('mkdir',['/share']);
  await stop(servers[2]);
  await run('put',['/share/test'],'original');
  await run('snapshot',['before']);
  await stop(servers[1]);
  await run('put',['/share/test'],'not committed',false);
  assert.equal(await run('get',['/share/test']),'original');
  servers[1]=launch(dirs[1],'serve');await servers[1].ready();
  servers[2]=launch(dirs[2],'serve');await servers[2].ready();
  const scrub=JSON.parse(await run('scrub'));
  assert.equal(scrub.results[0].replicas[2].status,'missing');
  const repair=JSON.parse(await run('repair'));
  assert.equal(repair.results[0].healthy,3);
  await run('put',['/share/test'],'updated');
  assert.equal(await run('snapshot-get',['before','/share/test']),'original');
  assert.equal(await run('get',['/share/test']),'updated');
  const socket=join(dirs[3],'mount.sock');
  const mount=launch(dirs[3],'snapshot-serve',['before',socket]);servers.push(mount);
  await mount.ready();
  const rpc=body=>new Promise((resolve,reject)=>{
   const client=createConnection(socket);const parts=[];
   client.setTimeout(5000,()=>client.destroy(Error('mount RPC timeout')));
   client.on('error',reject);client.on('connect',()=>client.write(JSON.stringify(body)+'\n'));
   client.on('data',chunk=>parts.push(chunk));client.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(parts)));}catch(e){reject(e);}});
  });
  assert.deepEqual((await rpc({op:'info'})).result,{version:1,readOnly:true,snapshot:'before'});
  assert.equal((await rpc({op:'getattr',path:'/share/test'})).result.size,8);
  assert.deepEqual((await rpc({op:'readdir',path:'/share'})).result.entries,[{name:'test',type:'file'}]);
  await stop(servers[2]);
  assert.equal(Buffer.from((await rpc({op:'read',path:'/share/test',offset:0,length:8})).result.data,'base64').toString(),'original');
  assert.equal((await rpc({op:'write',path:'/share/test'})).error,'EROFS');
  if(process.env.LDS_MOUNT_BINARY){
   const probe=spawn(process.env.LDS_MOUNT_BINARY,[socket,'--probe'],{stdio:'inherit'});
   assert.equal((await once(probe,'exit'))[0],0);
   const unsafe=spawn(process.env.LDS_MOUNT_BINARY,['--experimental-write',socket,'--probe'],{stdio:'ignore'});
   assert.notEqual((await once(unsafe,'exit'))[0],0,'writable mode must reject snapshot service');
  }
  await run('put',['/share/test'],'blocked by mount owner',false);
  await stop(mount);
  assert.equal(await run('get',['/share/test']),'updated');
  const live=launch(dirs[3],'live-serve',[socket]);servers.push(live);await live.ready();
  assert.deepEqual((await rpc({op:'info'})).result,{version:1,readOnly:false,snapshot:null,append:true});
  const health = await createLdsManagement({state:dirs[3]}).status();
  assert.equal(health.phase,'initialized');
  assert.equal(health.reachable,2,'web health still probes replicas while the live bridge owns metadata');
  assert.equal(health.canInitialize,false);
  const created=await rpc({op:'create',path:'/share/live'});
  assert.equal(created.ok,true);
  const id=created.result.id;
  const payload=Buffer.alloc(128*1024,65);
  assert.deepEqual(await rpc({op:'write',path:'/share/live',id,offset:0,data:payload.toString('base64')}),{ok:true,result:{length:payload.length}});
  await stop(servers[1]);
  assert.equal((await rpc({op:'write',path:'/share/live',id,offset:0,data:'Qg=='})).error,'EIO');
  assert.equal(Buffer.from((await rpc({op:'read',path:'/share/live',id,offset:0,length:1})).result.data,'base64').toString(),'A');
  await run('put',['/share/live'],'blocked by owner',false);
  if(process.env.LDS_MOUNT_BINARY){
   const probe=spawn(process.env.LDS_MOUNT_BINARY,[socket,'--probe'],{stdio:'ignore'});
   assert.notEqual((await once(probe,'exit'))[0],0,'read-only native client must reject writable service');
  }
  if(process.env.LDS_MOUNT_BINARY) {
   const probe=spawn(process.env.LDS_MOUNT_BINARY,['--experimental-write',socket,'--probe'],{stdio:'inherit'});
   assert.equal((await once(probe,'exit'))[0],0,'explicit writable client can open live service');
  }
  if(process.env.LDS_MOUNT_KERNEL === '1') {
   assert.ok(process.env.LDS_MOUNT_BINARY,'native binary required for kernel verification');
   for(const i of [1,2]){servers[i]=launch(dirs[i],'serve');await servers[i].ready();}
   const point=join(root,'live-mount');await mkdir(point);
   const child=spawn(process.env.LDS_MOUNT_BINARY,['--experimental-write',socket,point],{stdio:'inherit'});
   const done=once(child,'exit');
   try{
    let mounted=false;
    for(let i=0;i<100&&child.exitCode===null;i++){
     const info=await readFile('/proc/self/mountinfo','utf8');
     if(info.split('\n').some(line=>line.includes(' '+point+' ')&&line.includes(' lds-live '))){mounted=true;break;}
     await new Promise(r=>setTimeout(r,50));
    }
    assert.ok(mounted,'writable FUSE mount did not come up');
    const inventory = await ldsStatus();
    assert.equal(inventory.nativeWriteMount,'observed');
    assert.ok(inventory.mounts.some(m => m.mountPoint === point && m.mode === 'live' && !m.readOnly));
    await mkdir(join(point,'testdir'));
    const file=join(point,'testdir','file');
    const input=Buffer.alloc(128*1024+37,90);
    await writeFile(file,input,{flag:'wx'});
    assert.deepEqual(await readFile(file),input);
    await truncate(file,7);
    assert.equal((await readFile(file)).toString(),'ZZZZZZZ');
    await appendFile(file,'-end');
    await appendFile(join(point,'testdir','created-by-append'),'fresh');
    assert.equal((await readFile(file)).toString(),'ZZZZZZZ-end');
    assert.equal((await readFile(join(point,'testdir','created-by-append'))).toString(),'fresh');
    for(const i of [1,2]) await stop(servers[i]);
    await assert.rejects(writeFile(file,'X',{flag:'r+'}),{code:'EIO'});
    await assert.rejects(appendFile(file,'Y'),{code:'EIO'});
    assert.equal((await readFile(file)).toString(),'ZZZZZZZ-end');
   }finally{
    const info=await readFile('/proc/self/mountinfo','utf8');
    if(info.split('\n').some(line=>line.includes(' '+point+' ')&&line.includes(' lds-live '))){
     execFileSync('fusermount3',['-u',point]);
    }
    if(child.exitCode===null) child.kill('SIGTERM');
    await done;
   }
  }
  await stop(live);
  assert.equal((await run('get',['/share/live'])),payload.toString());
  if(process.env.LDS_MOUNT_KERNEL === '1') assert.equal(await run('get',['/testdir/file']),'ZZZZZZZ-end');
  assert.equal(await run('snapshot-get',['before','/share/test']),'original');
  await config(3,{mode:'namespace',peers:peers.map(p=>({...p,domain:p.domain+'-changed'}))});
  await run('get',['/share/test'],undefined,false);
 }finally{await Promise.all(servers.map(stop));await rm(root,{recursive:true,force:true});}
});
