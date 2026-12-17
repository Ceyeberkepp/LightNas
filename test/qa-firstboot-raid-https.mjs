import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {hashPassword} from '../src/auth.mjs';

const dir=process.env.RAID_QA_DIR;
assert.ok(dir?.startsWith('/tmp/lightnas-raid-'));
const disk=(id,path)=>({id,serial:id,path,size:10737418240,system:false,readOnly:false,children:[],mounts:[],holders:[],signatures:[]});
const a=disk('disk-a','/dev/vdd'), b=disk('disk-b','/dev/vde');
let disks=[a,b], calls=[];
const socket=join(dir,'fixture.sock');
const agent=createServer((req,res)=>{
 calls.push(req.method+' '+req.url);
 if(req.method!=='GET'||req.url!=='/v1/inventory'||req.headers.authorization!=='Bearer raid-fixture-token'){
   res.writeHead(403).end();return;
 }
 res.setHeader('content-type','application/json');
 res.end(JSON.stringify({initializationEnabled:true,environment:{rawDiskAccess:true},filesystems:[],disks}));
});
agent.listen(socket); await once(agent,'listening');
const plan='/etc/lightnas/data-pool-plan.json';
const before=await readFile(plan);
const pw='fixture-not-a-real-password-12';
const file=join(dir,'state.json');
await writeFile(file,JSON.stringify({config:{deviceName:'RaidFixture',username:'owner',passwordHash:await hashPassword(pw),timezone:'UTC',totpEnabled:false}}));
const base='https://127.0.0.1:34443';
const server=spawn(process.execPath,['src/server.mjs'],{env:{...process.env,NAS_HOST:'127.0.0.1',NAS_PORT:'34443',NAS_DATA_FILE:file,
 LIGHTNAS_TLS_CERT_FILE:join(dir,'cert.pem'),LIGHTNAS_TLS_KEY_FILE:join(dir,'key.pem'),
 LIGHTNAS_STORAGE_AGENT_SOCKET:socket,LIGHTNAS_STORAGE_AGENT_TOKEN_FILE:join(dir,'token')},
 stdio:['ignore','pipe','inherit']});
try {
 await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('HTTPS server startup timed out')),20000);
   server.stdout.on('data',d=>{process.stdout.write(d);if(d.toString().includes('https://127.0.0.1:34443')) {clearTimeout(timer);resolve();}});
   server.once('exit',code=>{clearTimeout(timer);reject(Error('app exited '+code));});
 });
 const path='/api/storage/agent/installation-plan';
 const get=(cookie,method='GET')=>fetch(base+path,{method,headers:{origin:base,'sec-fetch-site':'same-origin','x-lightnas-request':'1',...(cookie?{cookie}:{})}});
 assert.ok([401,403].includes((await get()).status));
 assert.deepEqual(calls,[]);
 const loginBody=JSON.stringify({username:'owner',password:pw});
 const loginHeaders={origin:base,'sec-fetch-site':'same-origin','content-type':'application/json'};
 const missingMarker=await fetch(base+'/api/login',{method:'POST',headers:loginHeaders,body:loginBody});
 assert.equal(missingMarker.status,403);
 assert.match((await missingMarker.json()).error,/must originate from the LightNAS interface/);
 console.log('PASS missing LightNAS request marker receives the expected same-origin gate 403');
 const login=await fetch(base+'/api/login',{method:'POST',headers:{...loginHeaders,'x-lightnas-request':'1'},body:loginBody});
 assert.equal(login.status,200,await login.clone().text());
 const cookie=login.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
 const ready=await get(cookie); assert.equal(ready.status,200); assert.equal(ready.headers.get('cache-control'),'no-store');
 assert.deepEqual(await ready.json(),{status:'ready',proposal:{type:'pool.create',filesystem:'btrfs',profile:'raid1',label:'DataPool',diskIds:['disk-a','disk-b']},estimatedBytes:10737418240,redundant:true});
 console.log('PASS exact HTTPS read-only review after device renumbering');
 for(const fixture of [[a],[a,{...b,serial:'replacement'}]]) {
   disks=fixture;
   const stale=await get(cookie);assert.equal(stale.status,200);
   assert.deepEqual(await stale.json(),{status:'changed'});
 }
 assert.ok([403,404,405].includes((await get(cookie,'POST')).status));
 assert.deepEqual(calls,['GET /v1/inventory','GET /v1/inventory','GET /v1/inventory']);
 assert.deepEqual(await readFile(plan),before);
 console.log('PASS missing/replaced media refused, persistent plan unchanged, zero job calls');
} finally {
 server.kill();agent.close();
}
