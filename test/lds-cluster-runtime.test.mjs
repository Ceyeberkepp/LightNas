import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,copyFile,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {X509Certificate} from 'node:crypto';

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
  await config(3,{mode:'namespace',peers:peers.map(p=>({...p,domain:p.domain+'-changed'}))});
  await run('get',['/share/test'],undefined,false);
 }finally{await Promise.all(servers.map(stop));await rm(root,{recursive:true,force:true});}
});
