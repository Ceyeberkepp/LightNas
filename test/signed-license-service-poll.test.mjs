import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,sign,verify} from 'node:crypto';
import {createServer as https} from 'node:https';
import {createServer as tcp} from 'node:net';
import {chmod,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {hashPassword} from '../src/auth.mjs';

test('real NAS service polls signed license and authenticated status returns Community without restart', {timeout:95000}, async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ln-signed-poll-'));
 let manager,child;
 const config={instanceId:randomUUID(),deviceName:'signed-fixture',username:'owner',timezone:'UTC'};
 const licenseId=randomUUID(),expiresAt=new Date(Date.now()+600000).toISOString();
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const device=generateKeyPairSync('ed25519'),deviceKeyPath=join(dir,'enrolled-device.pem');
 const envelope=claims=>{const bytes=Buffer.from(JSON.stringify(claims));return {payload:bytes.toString('base64url'),signature:sign(null,bytes,privateKey).toString('base64url')};};
 const enterprise=envelope({instanceId:config.instanceId,licenseId,expiresAt,edition:'enterprise',features:{support:true,compliance_assessments:true,distributed_lds:true,advanced_kubernetes:true,branding:true}});
 const original=enterprise.payload+'.'+enterprise.signature;
 const replacementId=randomUUID();
 const replacement=envelope({instanceId:config.instanceId,licenseId:replacementId,expiresAt,edition:'enterprise',
   features:{support:true,compliance_assessments:true,distributed_lds:true,advanced_kubernetes:true,branding:true}});
 const reissueKeys={old:'fixture-revoked-key',fresh:'fixture-replacement-key'};
 let reissueRequests=0;
 const activationNonces=new Set();
 const receiptPath=join(dir,'receipt.json'), certPath=join(dir,'cert.pem'), keyPath=join(dir,'key.pem');
 function bind(server){return new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',()=>ok(server.address().port)));}
 const seen=[];let invalidRequests=0;
 try{
  execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',keyPath,'-out',certPath],{stdio:'ignore'});
  const cert=await readFile(certPath),key=await readFile(keyPath);
  const {request}=await import('node:https');
  manager=https({cert,key},async(req,res)=>{
    try{
     if(req.method==='POST'&&req.url==='/api/v1/license/verify'){
       const chunks=[];for await(const chunk of req)chunks.push(chunk);
       const activation=JSON.parse(Buffer.concat(chunks).toString());
       assert.equal(activation.instanceId,config.instanceId);
       assert.ok([reissueKeys.old,reissueKeys.fresh].includes(activation.licenseKey));
       const expectedPublic=device.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64url');
       assert.equal(activation.devicePublicKey,expectedPublic);
       const nonce=req.headers['x-lightnas-device-nonce'];
       const timestamp=req.headers['x-lightnas-device-time'];
       const signature=req.headers['x-lightnas-device-signature'];
       assert.match(nonce,/^[a-f0-9-]{36}$/i);
       assert.ok(!activationNonces.has(nonce)&&!seen.some(item=>item.deviceNonce===nonce));
       assert.match(timestamp,/^[0-9]{10,11}$/);
       assert.ok(Math.abs(Math.floor(Date.now()/1000)-Number(timestamp))<=60);
       assert.match(signature,/^[A-Za-z0-9_-]{86}$/);
       const digest=createHash('sha256').update(activation.licenseKey).digest('base64url');
       const enrollmentMessage=['lightnas-device-enrollment-v1',config.instanceId,nonce,timestamp,expectedPublic,digest].join('\n');
       assert.equal(verify(null,Buffer.from(enrollmentMessage),device.publicKey,Buffer.from(signature,'base64url')),true);
       activationNonces.add(nonce);
       reissueRequests++;
       res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(
         activation.licenseKey===reissueKeys.old?enterprise:replacement));
       return;
     }
     if(req.method!=='POST'||req.url!=='/api/v1/license/status'||req.headers.authorization!=='Bearer '+original){
       invalidRequests++;return res.writeHead(403).end();
     }
     const chunks=[];for await(const chunk of req)chunks.push(chunk);
     const {nonce}=JSON.parse(Buffer.concat(chunks).toString());
     assert.match(nonce,/^[a-f0-9]{64}$/);
     const deviceNonce=req.headers['x-lightnas-device-nonce'];
     const deviceTime=req.headers['x-lightnas-device-time'];
     const signature=req.headers['x-lightnas-device-signature'];
     assert.match(deviceNonce,/^[a-f0-9-]{36}$/i);
     assert.match(deviceTime,/^[0-9]{10,11}$/);
     assert.ok(Math.abs(Math.floor(Date.now()/1000)-Number(deviceTime))<=60);
     assert.match(signature,/^[A-Za-z0-9_-]{86}$/);
     assert.ok(!seen.some(item=>item.deviceNonce===deviceNonce));
     const digest=createHash('sha256').update(original+'.'+nonce).digest('base64url');
     const proofMessage=['lightnas-device-proof-v1','license-status',licenseId,config.instanceId,deviceNonce,deviceTime,digest].join('\n');
     assert.equal(verify(null,Buffer.from(proofMessage),device.publicKey,Buffer.from(signature,'base64url')),true);
     seen.push({nonce,deviceNonce,time:Date.now()});
     const proof=envelope({instanceId:config.instanceId,licenseId,edition:'community',reason:'revoked',features:{},expiresAt,
       replaces:createHash('sha256').update(original).digest('hex'),nonce});
     if(seen.length===1)proof.signature=Buffer.alloc(64).toString('base64url');
     res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({status:'revoked',proof}));
    }catch{invalidRequests++;res.writeHead(400).end();}
  });
  const managerPort=await bind(manager);
  const reservation=tcp(),port=await bind(reservation);await new Promise(ok=>reservation.close(ok));
  const origin='https://127.0.0.1:'+port;
  const password=randomBytes(24).toString('hex');
  const file=join(dir,'state.json');
  await writeFile(file,JSON.stringify({config:{...config,passwordHash:await hashPassword(password)}}),{mode:0o600});
  await writeFile(receiptPath,JSON.stringify(enterprise),{mode:0o600});
  await writeFile(deviceKeyPath,device.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const env={PATH:process.env.PATH,HOME:dir,NODE_EXTRA_CA_CERTS:certPath,
    NAS_HOST:'127.0.0.1',NAS_PORT:String(port),NAS_DATA_FILE:file,NAS_SHARE_ROOT:join(dir,'shares'),
    LIGHTNAS_TLS_CERT_FILE:certPath,LIGHTNAS_TLS_KEY_FILE:keyPath,LIGHTNAS_HOST_SOCKET:join(dir,'absent-host.sock'),
    LIGHTNAS_STORAGE_AGENT_SOCKET:join(dir,'absent-storage.sock'),
    LIGHTNAS_MIGRATION_RESUME_DIR:join(dir,'resume'),LIGHTNAS_CATALOG_CACHE_DIR:join(dir,'cache'),
    LIGHTNAS_UPDATE_MANIFEST_URL:'',LIGHTNAS_LICENSE_SERVER_URL:'https://127.0.0.1:'+managerPort+'/api/v1/license/verify',
    LIGHTNAS_LICENSE_DEVICE_KEY_FILE:deviceKeyPath,
    LIGHTNAS_LICENSE_RECEIPT:receiptPath,LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:publicKey.export({type:'spki',format:'pem'})};
  child=spawn(process.execPath,['src/server.mjs'],{env,stdio:'inherit'});const pid=child.pid;
  let cookie;
  const api=(path,data)=>new Promise((ok,fail)=>{
    const body=data===undefined?null:JSON.stringify(data);
    const req=request({hostname:'127.0.0.1',port,path,method:body?'POST':'GET',ca:cert,agent:false,
      headers:{origin,'x-lightnas-request':'1',...(cookie?{cookie}:{}),
       ...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})}},res=>{
      const chunks=[];res.on('data',d=>chunks.push(d));res.on('end',()=>{
       try{ok({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks)),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]});}catch(e){fail(e);}
      });
    });req.setTimeout(1500,()=>req.destroy());req.on('error',fail);req.end(body);
  });
  const until=async (fn,ms,message)=>{const end=Date.now()+ms;while(Date.now()<end){
   assert.equal(child.pid,pid);assert.equal(child.exitCode,null);
   if(await fn())return;await delay(450);
  }throw Error(message);};
  let lastStartupError;
  try{
   await until(async()=>{
    try{
     const {status}=await api('/api/status');
     if(status===200)return true;
     lastStartupError=Error('Status endpoint returned HTTP '+status);
    }catch(error){
     if(!['ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(error.code))throw error;
     lastStartupError=error;
    }
    return false;
   },10000,'NAS startup');
  }catch(error){
   if(lastStartupError&&error.message==='NAS startup')throw Error(error.message,{cause:lastStartupError});
   throw error;
  }
  const auth=await api('/api/login',{username:'owner',password});
  assert.equal(auth.status,200);cookie=auth.cookie;
  await until(()=>seen.length===1,12000,'No boot-time poll');
  await delay(700);
  assert.equal((await api('/api/license')).data.edition,'enterprise');
  assert.deepEqual(JSON.parse(await readFile(receiptPath,'utf8')),enterprise);
  async function assertHomeGates(locked){
    const lds=await api('/api/lds/cluster');
    assert.equal(lds.status,200);
    assert.equal(lds.data.enterpriseLocked,locked);
    assert.equal((await api('/api/settings')).data.brandingUnlocked,!locked);
    if(locked) {
      const kubernetes=await api('/api/storage/agent/kubernetes');
      assert.equal(kubernetes.status,403);
      assert.equal(kubernetes.data.code,'FEATURE_LOCKED');
    }
  }
  const compliance='/api/admin/compliance?profile=baseline';
  await assertHomeGates(false);
  assert.equal((await api(compliance)).status,200);
  console.log('PASS scheduled startup poll rejects an invalid signature without modifying the receipt');
  await until(async()=> (await api('/api/license')).data.edition==='community',68000,'No scheduled signed downgrade');
  assert.equal(seen.length,2);assert.notEqual(seen[0].nonce,seen[1].nonce);
  assert.ok(seen[1].time-seen[0].time>=55000,'Likely triggered outside intended cadence');
  assert.equal(invalidRequests,0);
  console.log('PASS fixture authority verified separate, fresh device-bound status signatures for both polls');
  const result=(await api('/api/license')).data;
  assert.equal(result.verified,true);assert.equal(result.instanceId,config.instanceId);
  assert.equal(result.supportAvailable,false);assert.deepEqual(result.features,{});
  await assertHomeGates(true);
  const blocked=await api(compliance);
  assert.equal(blocked.status,403);assert.equal(blocked.data.code,'FEATURE_LOCKED');
  console.log('PASS same-process signed downgrade relocks all four Enterprise features and blocks the formerly allowed Compliance route');
  const revokedBytes=await readFile(receiptPath,'utf8');
  const stale=await api('/api/license/verify',{licenseKey:reissueKeys.old});
  assert.equal(stale.status,409);
  assert.match(stale.data.error,/revoked/);
  assert.equal(await readFile(receiptPath,'utf8'),revokedBytes);
  assert.equal((await api('/api/license')).data.edition,'community');
  assert.equal((await api(compliance)).status,403);
  await chmod(deviceKeyPath,0o644);
  try {
    const unsafeKey=await api('/api/license/verify',{licenseKey:reissueKeys.fresh});
    assert.equal(unsafeKey.status,409);
    assert.match(unsafeKey.data.error,/device key/);
    assert.equal(reissueRequests,1);
    assert.equal(await readFile(receiptPath,'utf8'),revokedBytes);
  } finally { await chmod(deviceKeyPath,0o600); }
  const activated=await api('/api/license/verify',{licenseKey:reissueKeys.fresh});
  assert.equal(activated.status,200);assert.equal(activated.data.edition,'enterprise');
  assert.equal(activated.data.instanceId,config.instanceId);
  const activeReceipt=JSON.parse(await readFile(receiptPath,'utf8'));
  assert.equal(activeReceipt.payload,replacement.payload);
  assert.equal(activeReceipt.signature,replacement.signature);
  await assertHomeGates(false);
  assert.equal((await api(compliance)).status,200);
  assert.equal(reissueRequests,2);
  assert.equal(invalidRequests,0);
  assert.equal(activationNonces.size,2);
  console.log('PASS reissue binds activation to the enrolled device, refusing an unsafe configured key before any request');
  process.kill(pid,0);
  console.log('PASS old signed activation cannot undo revocation; a newly issued entitlement restores access in the same NAS process');
  console.log('PASS recurring poll applies verified downgrade; authenticated same-process license status returns Community');
 }finally{
  if(child?.pid&&child.exitCode===null){child.kill();await new Promise(ok=>child.once('exit',ok));}
  if(manager){manager.closeAllConnections();await new Promise(ok=>manager.close(ok));}
  await rm(dir,{force:true,recursive:true});
 }
});
