import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {readFile,writeFile,stat,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createServer as reserve} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {createServer} from 'node:https';
import {request} from 'node:http';
const root=process.env.FIXTURE_ROOT, nasRoot=process.env.FIXTURE_NAS_ROOT;
assert.match(root,/^\/tmp\/ln-paired\.[\w]+$/);
const routes=new Map();
let reportAttempts=0;
const allowed=/^\/api\/v1\/(?:auth\/login|admin\/licenses(?:\/[a-f0-9-]{36}\/revoke)?|license\/(?:verify|status)|agent\/report)$/;
const t=createServer({key:await readFile(root+'/tls.key'),cert:await readFile(root+'/tls.pem')},(req,res)=>{
 if(req.method!=='POST'||!allowed.test(req.url))return res.writeHead(404).end();
 if(req.url==='/api/v1/agent/report')reportAttempts++;
 const p=request({host:'127.0.0.1',port:8091,path:req.url,method:req.method,headers:req.headers},u=>{
   routes.set(req.url,[...(routes.get(req.url)??[]),u.statusCode]);res.writeHead(u.statusCode,u.headers);u.pipe(res);
 });
 p.on('error',()=>res.writeHead(502).end());req.pipe(p);
});
await new Promise((done,fail)=>{t.once('error',fail);t.listen(0,'127.0.0.1',done)});
let appliance;
try{
 const origin='https://127.0.0.1:'+t.address().port;
 const endpoint='/api/v1/license/verify', statusRoute='/api/v1/license/status';
 const invoke=(p,data,heads={})=>fetch(origin+p,{method:'POST',headers:{'content-type':'application/json',...heads},body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(10000)});
 const login=await invoke('/api/v1/auth/login',{username:'fixture-admin',password:process.env.FIXTURE_ADMIN_PASS},{'x-lightnas-dashboard':'1'});
 assert.equal(login.status,200,'authenticate disposable Control Center admin');
 assert.equal((await login.json()).role,'admin');
 const admin={'x-lightnas-dashboard':'1',cookie:login.headers.get('set-cookie').split(';')[0]};
 const issue=async()=>{
  const r=await invoke('/api/v1/admin/licenses',{edition:'enterprise',maxInstances:1,expiresAt:new Date(Date.now()+3600000).toISOString()},admin);
  assert.equal(r.status,200,'issue disposable license');return r.json();
 };
 const receipt=root+'/license-receipt.json', keyFile=root+'/device.pem';
 await mkdir(root+'/bin',{mode:0o700});
 await writeFile(root+'/bin/systemd-detect-virt','#!/bin/sh\nprintf "fixture-virtualized\\n"\n',{mode:0o700});
 const sock=reserve();await new Promise((ok,fail)=>sock.once('error',fail).listen(0,'127.0.0.1',ok));
 const port=sock.address().port;await new Promise(ok=>sock.close(ok));
 const childEnv={
  PATH:root+'/bin:/usr/bin:/bin',HOME:root,NODE_EXTRA_CA_CERTS:root+'/tls.pem',
  NAS_HOST:'127.0.0.1',NAS_PORT:String(port),NAS_DATA_FILE:root+'/nas/state.json',NAS_SHARE_ROOT:root+'/shares',
  LIGHTNAS_TLS_KEY_FILE:root+'/tls.key',LIGHTNAS_TLS_CERT_FILE:root+'/tls.pem',
  LIGHTNAS_STORAGE_AGENT_SOCKET:root+'/missing-storage.sock',LIGHTNAS_HOST_SOCKET:root+'/missing-host.sock',
  LIGHTNAS_MIGRATION_RESUME_DIR:root+'/imports',LIGHTNAS_CATALOG_CACHE_DIR:root+'/catalogs',
  LIGHTNAS_UPDATE_MANIFEST_URL:'',LIGHTNAS_CONTROL_CENTER_SUPPORT_URL:'',
  LIGHTNAS_LICENSE_SERVER_URL:origin+endpoint,LIGHTNAS_LICENSE_RECEIPT:receipt,
  LIGHTNAS_LICENSE_PUBLIC_KEY_FILE:root+'/authority.pub',LIGHTNAS_LICENSE_DEVICE_KEY_FILE:keyFile,
  LIGHTNAS_ENTERPRISE_REPORTING:'1',
 };
 appliance=spawn(process.execPath,['src/server.mjs'],{cwd:nasRoot,env:childEnv,stdio:'inherit'});
 const pid=appliance.pid;
 const base='https://127.0.0.1:'+port;
 const alive=()=>{assert.equal(appliance.pid,pid);assert.equal(appliance.exitCode,null);process.kill(pid,0);};
 const awaitResult=async (fn,limit,label)=>{
  const deadline=Date.now()+limit;
  while(Date.now()<deadline){alive();if(await fn())return;await sleep(500);}
  throw Error(label);
 };
 await awaitResult(async()=>{try{return (await fetch(base+'/api/status',{signal:AbortSignal.timeout(1000)})).ok;}catch{return false;}},12000,'NAS HTTPS unavailable'); 
 let cookie;
 const api=(p,data,method=data===undefined?'GET':'POST')=>fetch(base+p,{
   method,headers:{'X-LightNAS-Request':'1',...(cookie?{cookie}:{}),...(data!==undefined?{'content-type':'application/json'}:{})},
   ...(data!==undefined?{body:JSON.stringify(data)}:{}),signal:AbortSignal.timeout(10000),
 });
 assert.equal((await api('/api/license')).status,401);
 const setup=await api('/api/setup',{deviceName:'license-lab',username:'owner',password:process.env.FIXTURE_ADMIN_PASS,timezone:'UTC'});
 assert.equal(setup.status,201,setup.status===201?'':await setup.text());cookie=setup.headers.get('set-cookie').split(';')[0];
 const status=async()=>{const r=await api('/api/license');assert.equal(r.status,200);return r.json()};
 const initial=await status();assert.equal(initial.edition,'community');
 const id=initial.instanceId,device=generateKeyPairSync('ed25519');
 const original=await issue();
 await writeFile(keyFile,device.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});
 const activate=async issued=>{
   const r=await api('/api/license/verify',{licenseKey:issued.licenseKey});
   assert.equal(r.status,200,'NAS-bound license activation failed (HTTP '+r.status+')');
   assert.equal((await status()).instanceId,id,'Appliance identity changed during activation');
   assert.equal((await status()).edition,'enterprise');
 };
 await activate(original);
 const agentRoute='/api/v1/agent/report';
 assert.equal((await status()).edition,'enterprise');
 await awaitResult(()=>routes.get(agentRoute)?.includes(200),68000,'No report was accepted by the exact Control Center');
 console.log('PASS actual Control Center accepted an opted-in fixture report over private HTTPS');
 const before=await readFile(receipt,'utf8');
 const revoke=await invoke('/api/v1/admin/licenses/'+original.id+'/revoke',{},admin);
 assert.equal(revoke.status,200,'authenticated real Control Center revocation');
 await revoke.json();
 await awaitResult(async()=> (await status()).edition==='community',68000,'No signed Community transition from background polling');
 assert.ok(routes.get(statusRoute)?.includes(200),'No successful signed status response');
 assert.notEqual(await readFile(receipt,'utf8'),before,'Signed poll should replace stored receipt itself');
 const downgraded=await status();
 assert.equal(downgraded.verified,true); assert.equal(downgraded.supportAvailable,false);assert.deepEqual(downgraded.features,{});
 alive();console.log('PASS background signed revocation persisted Community with unchanged NAS PID');
 // Allow an already-in-flight heartbeat to settle; verify a full subsequent reporting interval.
 await sleep(2000);const count=reportAttempts;
 await sleep(62000);alive();
 assert.equal(reportAttempts,count,'Reports attempted after signed Community downgrade');
 assert.equal((await status()).edition,'community');
 console.log('PASS no further report attempt across a full heartbeat interval, unchanged NAS PID');
 const acceptedBefore=(routes.get(agentRoute)??[]).filter(code=>code===200).length;
 const replacement=await issue();
 await activate(replacement);
 await awaitResult(()=>(routes.get(agentRoute)??[]).filter(code=>code===200).length>acceptedBefore,
   68000,'Original opt-in did not resume accepted reports after bound reissue');
 alive();
 console.log('PASS replacement bound Enterprise accepted a report under original opt-in, same NAS PID and appliance identity');
}finally{
 if(appliance?.pid&&appliance.exitCode===null){appliance.kill();await new Promise(done=>appliance.once('exit',done));}
 t.closeAllConnections();await new Promise(done=>t.close(done));
}
