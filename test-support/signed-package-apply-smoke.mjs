import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {generateKeyPairSync, sign} from 'node:crypto';
import {once} from 'node:events';
import {createServer as reservePort} from 'node:net';
import {join, resolve} from 'node:path';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {withStagedControlCenterPackage} from '../src/control-center-package-stage.mjs';
// Application-level rehearsal only. Never writes a live service, checkout or
// data directory. Use a disposable Control Center and fixture signing keys.
if (process.argv.length !== 7) {
 throw Error('Usage: node test-support/signed-package-apply-smoke.mjs OLD_SOURCE DEPENDENCIES PINNED_PACKAGE_SHA256 VERSION TIER');
}
const [old, dependencies]=process.argv.slice(2,4).map(path=>resolve(path));
const [expectedDigest,version,tier]=process.argv.slice(4);
assert.match(expectedDigest,/^[a-f0-9]{64}$/);
assert.ok(['community','enterprise'].includes(tier));
const endpoint=new URL(process.env.LIGHTNAS_UPDATE_MANIFEST_URL);
assert.ok(['localhost','127.0.0.1'].includes(endpoint.hostname),'Disposable loopback fixture required.');
const downloadReceipt=tier==='enterprise'?await readFile(process.env.STAGE_RECEIPT_FILE,'utf8'):undefined;
const dir=await mkdtemp(join(tmpdir(),'lightnas-signed-apply-fixture-'));
const current=join(dir,'candidate');
const refuseStartup=join(dir,'refuse-startup.cjs');
const extraction=`
import pathlib, shutil, sys, tarfile
archive, dest = sys.argv[1:]
dest = pathlib.Path(dest)
seen, root, total = set(), None, 0
with tarfile.open(archive, 'r|gz') as stream:
    for count, item in enumerate(stream, 1):
        parts = item.name.rstrip('/').split('/')
        if count > 20000 or not all(p and p not in ('.', '..') for p in parts):
            raise RuntimeError('Invalid fixture archive path or item count')
        if root is None:
            root = parts[0]
        if parts[0] != root or not (item.isdir() or item.isfile()):
            raise RuntimeError('Only one fixture tree with regular files is allowed')
        if not parts[1:]:
            if not item.isdir():
                raise RuntimeError('Expected a source-tree directory')
            continue
        target = dest.joinpath(*parts[1:])
        if target in seen:
            raise RuntimeError('Repeated fixture archive path')
        seen.add(target)
        if item.isdir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            total += item.size
            if total > 128 * 1024 * 1024:
                raise RuntimeError('Expanded fixture exceeds limit')
            target.parent.mkdir(parents=True, exist_ok=True)
            with stream.extractfile(item) as src, target.open('xb') as output:
                shutil.copyfileobj(src, output, 128*1024)
`;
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
 const processToStop=child;
 const done=once(processToStop,'exit'); processToStop.kill();
 const forced=setTimeout(()=>processToStop.kill('SIGKILL'),4000); forced.unref();
 try { await done; } finally { clearTimeout(forced); }
}
async function boot(cwd, {injectFailure=false}={}){
 // A new loopback port for each process. The TLS certificate belongs only
 // to this synthetic fixture, so a port collision cannot hit real NAS data.
 const socket=reservePort();
 await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve);});
 port=String(socket.address().port);
 await new Promise((resolve,reject)=>socket.close(error=>error?reject(error):resolve()));
 child=spawn(process.execPath,['--max-old-space-size=256',...(injectFailure?['--require',refuseStartup]:[]),'src/server.mjs'],{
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
 // Use the verified Control Center download, not a pre-extracted candidate.
 await withStagedControlCenterPackage({
   tier, currentVersion:'0.12.0', version, receipt:downloadReceipt
 }, async ({path,sha256})=>{
   assert.equal(sha256,expectedDigest,'Only the explicitly pinned fixture package may run');
   await mkdir(current,{mode:0o700});
   execFileSync('python3',['-c',extraction,path,current],{timeout:15000});
 });
 await symlink(dependencies,join(current,'node_modules'),'dir');
 await writeFile(refuseStartup,"console.error('INJECTED_FIXTURE_START_FAILURE'); process.exit(42);\n",{flag:'wx'});
 await stop();
 try {
   await boot(current,{injectFailure:true});
   throw Error('Fault injection did not prevent the candidate from starting.');
 } catch (error) {
   if (!String(error.message).includes('INJECTED_FIXTURE_START_FAILURE')) throw error;
   await stop(); await boot(old); verify(); await verifyEntitlement(false);
   console.log('PASS automatic fixture recovery after signed candidate startup refusal');
 }
 await stop(); await boot(current);
 const user=verify();
 await verifyEntitlement(true);
 const preference={language:'es-MX',timeZone:'America/New_York',dateFormat:'dmy'};
 const regional=call('/api/profile/regional',{method:'PUT',cookie:user,body:preference});
 assert.equal(regional.status,200,regional.body);
 assert.deepEqual(JSON.parse(regional.body),preference);
 await stop();await boot(current);
 assert.deepEqual(JSON.parse(call('/api/profile/regional',{cookie:verify()}).body),preference);
 await verifyEntitlement(true);
 console.log('PASS signed '+tier+' package boot and restart: file bytes, roles, and new regional preference');
 await stop();await boot(old);verify();
 await verifyEntitlement(false);
 console.log('PASS signed fixture receipt and instance ID survived upgrade, restart and rollback');
 console.log('PASS previous app code reopened upgraded fixture, preserving file bytes and roles');
}finally{await stop();await rm(dir,{recursive:true,force:true});}
