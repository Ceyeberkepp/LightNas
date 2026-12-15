import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {generateKeyPairSync, sign} from 'node:crypto';
import {once} from 'node:events';
import {createServer as reservePort} from 'node:net';
import {join, resolve} from 'node:path';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
// Run only against source checkouts. State, mock Unix socket location and TLS
// credentials are allocated here; never read an appliance's runtime.env.
if (process.argv.length !== 4) throw Error('Usage: node test-support/appliance-upgrade-smoke.mjs PREVIOUS_CHECKOUT CANDIDATE_CHECKOUT');
const [old,current]=process.argv.slice(2).map(path=>resolve(path));
assert.notEqual(old,current);
const dir=await mkdtemp(join(tmpdir(),'lightnas-appliance-upgrade-'));
process.umask(0o077);
const password='Local-upgrade-fixture-123!';
const bytes='LightNAS upgrade fixture: '+ 'keep this data\n'.repeat(1000);
const receiptPath=join(dir,'license-receipt.json');
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const env={
  LIGHTNAS_LICENSE_RECEIPT:receiptPath,
  LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:publicKey.export({type:'spki',format:'pem'}),
  LIGHTNAS_LICENSE_SERVER_URL:'',LIGHTNAS_CONTROL_CENTER_SUPPORT_URL:'',
  PATH:process.env.PATH,HOME:dir,NAS_DATA_FILE:join(dir,'state.json'),LIGHTNAS_HOST_SOCKET:join(dir,'absent.sock'),LIGHTNAS_TLS_CERT_FILE:join(dir,'cert.pem'),LIGHTNAS_TLS_KEY_FILE:join(dir,'key.pem'),
  LIGHTNAS_CATALOG_CACHE_DIR:join(dir,'catalog'),LIGHTNAS_MIGRATION_RESUME_DIR:join(dir,'resumable'),NAS_HOST:'127.0.0.1'};
let child,port;
async function stop(){
 if(!child || child.exitCode!==null || child.signalCode!==null)return;
 const done=once(child,'exit'); child.kill(); await done;
}
async function boot(cwd){
 // A new loopback port for each process. The TLS certificate belongs only
 // to this synthetic fixture, so a port collision cannot hit real NAS data.
 const socket=reservePort();
 await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve);});
 port=String(socket.address().port);
 await new Promise((resolve,reject)=>socket.close(error=>error?reject(error):resolve()));
 child=spawn(process.execPath,['--max-old-space-size=256','src/server.mjs'],{
   cwd,env:{...env,NAS_PORT:port},stdio:['ignore','pipe','pipe']
 });
 let log='';
 child.stdout.on('data',x=>{log+=x;});child.stderr.on('data',x=>{log+=x;});
 for(let i=0;i<120;i++){
   if(log.includes('LightNAS is running at https://127.0.0.1:'+port+'\n'))return;
   if(child.exitCode!==null)break;
   await delay(50);
 }
 throw Error(log);
}
function call(path,{method='GET',cookie,body}={}){
 const a=['--silent','--show-error','--max-time','10','--noproxy','*','--cacert',env.LIGHTNAS_TLS_CERT_FILE,'-i','-X',method,'-H','X-LightNAS-Request: 1'];
 if(cookie)a.push('-H','Cookie: '+cookie);
 if(body!==undefined)a.push('-H','Content-Type: '+(typeof body==='string'?'text/plain':'application/json'),'--data-binary',typeof body==='string'?body:JSON.stringify(body));
 const res=execFileSync('curl',[...a,'https://127.0.0.1:'+port+path],{encoding:'utf8'});
 const end=res.indexOf('\r\n\r\n'); assert.ok(end>=0);
 return {status:Number(res.split(' ')[1]),body:res.slice(end+4),cookie:res.match(/\r\nset-cookie:\s*([^;\r\n]+)/i)?.[1]};
}
function login(username){
 const r=call('/api/login',{method:'POST',body:{username,password}});
 assert.equal(r.status,200,r.body); assert.ok(r.cookie); return r.cookie;
}
function verify(){
 const owner=login('owner'), reader=login('reader');
 const r=call('/api/files/download?path=Documents%2Fupgrade.txt',{cookie:reader});
 assert.equal(r.status,200,r.body);assert.equal(r.body,bytes);
 assert.equal(call('/api/users',{cookie:reader}).status,403);
 assert.equal(call('/api/users',{cookie:owner}).status,200);
 return reader;
}
let instanceId, receipt;
function issueReceipt(owner){
 const response=call('/api/license',{cookie:owner});
 assert.equal(response.status,200,response.body);
 const initial=JSON.parse(response.body);
 assert.equal(initial.edition,'community');
 instanceId=initial.instanceId;
 assert.ok(instanceId);
 const payload=Buffer.from(JSON.stringify({
   instanceId,edition:'enterprise',features:{support:true,branding:true},
   expiresAt:new Date(Date.now()+3600_000).toISOString()
 }));
 receipt=JSON.stringify({payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')});
 return writeFile(receiptPath,receipt,{flag:'wx',mode:0o600});
}
async function verifyEntitlement(requireSupport){
 const owner=login('owner');
 const response=call('/api/license',{cookie:owner});
 assert.equal(response.status,200,response.body);
 const status=JSON.parse(response.body);
 assert.equal(status.instanceId,instanceId);
 assert.equal(status.edition,'enterprise');
 assert.equal(status.enterpriseUseAllowed,true);
 assert.equal(status.features.branding,true);
 const support=call('/api/support/status',{cookie:owner});
 if(requireSupport || support.status!==404){
   assert.equal(support.status,200,support.body);
   assert.equal(JSON.parse(support.body).available,true);
   assert.equal(call('/api/support/status',{cookie:login('reader')}).status,403);
 }
 assert.equal(await readFile(receiptPath,'utf8'),receipt);
}
try{
 execFileSync('openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1',
   '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',env.LIGHTNAS_TLS_KEY_FILE,'-out',env.LIGHTNAS_TLS_CERT_FILE],
   {stdio:'ignore',timeout:15000});
 await boot(old);
 assert.equal(call('/api/status').status,200);
 const setup=call('/api/setup',{method:'POST',body:{deviceName:'upgrade-fixture',username:'owner',password,timezone:'UTC'}});
 assert.equal(setup.status,201,setup.body);
 assert.equal(call('/api/users',{method:'POST',cookie:setup.cookie,body:{username:'reader',password,permissions:['files.view.own','files.own']}}).status,201);
 const w=call('/api/files?path=Documents%2Fupgrade.txt',{method:'PUT',cookie:login('reader'),body:bytes});
 assert.equal(w.status,201,w.body);
 await issueReceipt(setup.cookie);
 await verifyEntitlement(false);
 verify();console.log('PASS original preview: owner, ordinary account, file bytes and roles');
 await stop();await boot(current);
 const user=verify();
 await verifyEntitlement(true);
 const preference={language:'es-MX',timeZone:'America/New_York',dateFormat:'dmy'};
 const regional=call('/api/profile/regional',{method:'PUT',cookie:user,body:preference});
 assert.equal(regional.status,200,regional.body);
 assert.deepEqual(JSON.parse(regional.body),preference);
 await stop();await boot(current);
 assert.deepEqual(JSON.parse(call('/api/profile/regional',{cookie:verify()}).body),preference);
 await verifyEntitlement(true);
 console.log('PASS new build, then restart: file bytes, roles, and new regional preference');
 await stop();await boot(old);verify();
 await verifyEntitlement(false);
 console.log('PASS signed fixture receipt and instance ID survived upgrade, restart and rollback');
 console.log('PASS previous app code reopened upgraded fixture, preserving file bytes and roles');
}finally{await stop();await rm(dir,{recursive:true,force:true});}
