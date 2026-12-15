import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {join, resolve} from 'node:path';
import {mkdtemp, rm} from 'node:fs/promises';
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
const env={PATH:process.env.PATH,HOME:dir,NAS_DATA_FILE:join(dir,'state.json'),LIGHTNAS_HOST_SOCKET:join(dir,'absent.sock'),CERT:join(dir,'cert.pem'),KEY:join(dir,'key.pem')};
let child,port;
async function stop(){
 if(!child || child.exitCode!==null || child.signalCode!==null)return;
 const done=once(child,'exit'); child.kill(); await done;
}
async function boot(cwd){
 const source="const {readFile}=await import('node:fs/promises');const {createServer}=await import('./src/server.mjs');const server=createServer({tls:{cert:await readFile(process.env.CERT),key:await readFile(process.env.KEY)}});server.listen(0,'127.0.0.1',()=>console.log('READY:'+server.address().port));";
 child=spawn(process.execPath,['--input-type=module','-e',source],{cwd,env,stdio:['ignore','pipe','pipe']});
 let log='';
 child.stdout.on('data',x=>{log+=x;});child.stderr.on('data',x=>{log+=x;});
 for(let i=0;i<120;i++){
   const m=log.match(/READY:(\d+)/); if(m){port=m[1];return;}
   if(child.exitCode!==null)break;
   await delay(50);
 }
 throw Error(log);
}
function call(path,{method='GET',cookie,body}={}){
 const a=['--silent','--show-error','--max-time','10','--noproxy','*','--cacert',env.CERT,'-i','-X',method,'-H','X-LightNAS-Request: 1'];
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
try{
 execFileSync('openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1',
   '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',env.KEY,'-out',env.CERT],
   {stdio:'ignore',timeout:15000});
 await boot(old);
 assert.equal(call('/api/status').status,200);
 const setup=call('/api/setup',{method:'POST',body:{deviceName:'upgrade-fixture',username:'owner',password,timezone:'UTC'}});
 assert.equal(setup.status,201,setup.body);
 assert.equal(call('/api/users',{method:'POST',cookie:setup.cookie,body:{username:'reader',password,permissions:['files.view.own','files.own']}}).status,201);
 const w=call('/api/files?path=Documents%2Fupgrade.txt',{method:'PUT',cookie:login('reader'),body:bytes});
 assert.equal(w.status,201,w.body);
 verify();console.log('PASS original preview: owner, ordinary account, file bytes and roles');
 await stop();await boot(current);
 const user=verify();
 const preference={language:'es-MX',timeZone:'America/New_York',dateFormat:'dmy'};
 const regional=call('/api/profile/regional',{method:'PUT',cookie:user,body:preference});
 assert.equal(regional.status,200,regional.body);
 assert.deepEqual(JSON.parse(regional.body),preference);
 await stop();await boot(current);
 assert.deepEqual(JSON.parse(call('/api/profile/regional',{cookie:verify()}).body),preference);
 console.log('PASS new build, then restart: file bytes, roles, and new regional preference');
 await stop();await boot(old);verify();
 console.log('PASS previous app code reopened upgraded fixture, preserving file bytes and roles');
}finally{await stop();await rm(dir,{recursive:true,force:true});}
