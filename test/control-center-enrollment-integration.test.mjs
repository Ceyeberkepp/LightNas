import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createPublicKey,generateKeyPairSync,randomUUID,sign,verify} from 'node:crypto';
import {mkdtemp,readFile,rm,stat,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createControlCenterReporter} from '../src/control-center-agent-lifecycle.mjs';
import {sendAgentReport} from '../src/control-center-agent.mjs';
import {supportTickets} from '../src/control-center-support.mjs';

let caseNumber=0;
const instanceId=randomUUID(),licenseId=randomUUID(),version='0.12.0';
const key='LN-'+'a'.repeat(64);
const managerUrl='https://manager.example/api/v1/license/verify';
const digest=value=>createHash('sha256').update(value).digest('base64url');

async function fixture(run,{enabled=true,url=managerUrl}={}) {
 const dir=await mkdtemp(join(tmpdir(),'lightnas-enroll-integration-'));
 const file=join(dir,'license-receipt.json'),manager=generateKeyPairSync('ed25519');
 const env={LIGHTNAS_LICENSE_RECEIPT:file,LIGHTNAS_LICENSE_SERVER_URL:url,
  LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:manager.publicKey.export({format:'pem',type:'spki'}),
  LIGHTNAS_CONTROL_CENTER_DEVICE_ENROLLMENT:enabled?'1':'0'};
 const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 const originalFetch=globalThis.fetch;
 Object.assign(process.env,env);
 try {
  const module=await import(`../src/license.mjs?enrollment-integration=${++caseNumber}`);
  const receipt=(overrides={})=>{
   const bytes=Buffer.from(JSON.stringify({instanceId,licenseId,edition:'enterprise',
    expiresAt:new Date(Date.now()+60000).toISOString(),features:{support:true},...overrides}));
   return {payload:bytes.toString('base64url'),signature:sign(null,bytes,manager.privateKey).toString('base64url')};
  };
  await run({module,dir,file,receipt});
 } finally {
  globalThis.fetch=originalFetch;
  for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;
  await rm(dir,{recursive:true,force:true});
 }
}

test('activation and subsequent ticket requests prove possession of the same persistent identity',()=>fixture(async({module,dir,receipt,file})=>{
 let publicKey,encodedKey;
 const nonces=new Set();
 globalThis.fetch=async(url,req)=>{
  assert.equal(url,managerUrl);assert.equal(req.redirect,'error');
  const body=JSON.parse(req.body),headers=req.headers;
  assert.deepEqual(Object.keys(body).sort(),['devicePublicKey','instanceId','licenseKey','version']);
  assert.equal(body.licenseKey,key);assert.equal(body.instanceId,instanceId);
  assert.equal(headers['x-lightnas-device-mode'],'enroll');
  if(encodedKey)assert.equal(body.devicePublicKey,encodedKey);
  encodedKey=body.devicePublicKey;
  publicKey=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:encodedKey}});
  const nonce=headers['x-lightnas-device-nonce'];assert.ok(!nonces.has(nonce));nonces.add(nonce);
  const canonical=['lightnas-device-enrollment-v1',instanceId,nonce,headers['x-lightnas-device-time'],encodedKey,digest(key)].join('\n');
  assert.ok(verify(null,Buffer.from(canonical),publicKey,Buffer.from(headers['x-lightnas-device-signature'],'base64url')));
  return Response.json(receipt());
 };
 for(let i=0;i<2;i++)assert.equal((await module.verifyLicense({licenseKey:key,instanceId,version})).edition,'enterprise');
 assert.equal((await stat(join(dir,'device-identity','device.pem'))).mode&0o777,0o600);
 const saved=JSON.parse(await readFile(file,'utf8'));
 let calls=0;
 const ticketId=randomUUID();
 const options={instanceId,endpoint:'https://manager.example/api/v1/support/tickets',authorize:module.supportRequestAuthorization,
  fetchImpl:async(url,r)=>{
   calls++;assert.equal(url,'https://manager.example/api/v1/support/tickets');
   const h=r.headers,credential=saved.payload+'.'+saved.signature;
   assert.equal(h.Authorization,'Bearer '+credential);
   const nonce=h['x-lightnas-device-nonce'];assert.ok(!nonces.has(nonce));nonces.add(nonce);
   const canonical=['lightnas-device-proof-v1','paid',licenseId,instanceId,nonce,h['x-lightnas-device-time'],digest(credential)].join('\n');
   assert.ok(verify(null,Buffer.from(canonical),publicKey,Buffer.from(h['x-lightnas-device-signature'],'base64url')));
   assert.equal(h['x-lightnas-device-mode'],undefined);
   return r.method==='POST'?Response.json({id:ticketId}):Response.json([]);
  }};
 assert.deepEqual(await supportTickets({...options,input:{subject:'Storage',description:'Test',severity:5}}),{id:ticketId});
 assert.deepEqual(await supportTickets(options),{tickets:[]});
 assert.equal(calls,2);
 await unlink(join(dir,'device-identity','device.pem'));
 await assert.rejects(supportTickets(options),{status:403});
 assert.equal(calls,2);
 await assert.rejects(stat(join(dir,'device-identity','device.pem')),{code:'ENOENT'});
}));

test('failed enrollment never falls back to unsigned activation or overwrites a previous receipt',()=>fixture(async({module,file,receipt})=>{
 const prior=JSON.stringify(receipt());await writeFile(file,prior);
 let calls=0;
 globalThis.fetch=async(url,req)=>{calls++;assert.equal(req.headers['x-lightnas-device-mode'],'enroll');return Response.json({}, {status:403});};
 await assert.rejects(module.verifyLicense({licenseKey:key,instanceId,version}),{status:409});
 assert.equal(calls,1);assert.equal(await readFile(file,'utf8'),prior);
 globalThis.fetch=async()=>Response.json(receipt({licenseId:null}));
 await assert.rejects(module.verifyLicense({licenseKey:key,instanceId,version}),{status:409});
 assert.equal(await readFile(file,'utf8'),prior);
}));

test('legacy activation remains compatible and scoped activation requires enrollment',()=>fixture(async({module,receipt,dir})=>{
 let calls=0;
 globalThis.fetch=async(url,req)=>{calls++;assert.equal(req.headers['x-lightnas-device-mode'],undefined);assert.equal(JSON.parse(req.body).devicePublicKey,undefined);return Response.json(receipt());};
 await module.verifyLicense({licenseKey:key,instanceId,version});
 assert.deepEqual((await module.supportRequestAuthorization({instanceId})).proofHeaders,{});
 await assert.rejects(module.verifyLicense({licenseKey:'LA-'+'b'.repeat(64),instanceId,version}),{status:409});
 assert.equal(calls,1);await assert.rejects(stat(join(dir,'device-identity')),{code:'ENOENT'});
},{enabled:false}));

test('enrollment rejects another HTTPS path before creating an identity or sending credentials',()=>fixture(async({module,dir})=>{
 globalThis.fetch=async()=>{assert.fail('must not contact this endpoint');};
 await assert.rejects(module.verifyLicense({licenseKey:key,instanceId,version}),{status:409});
 await assert.rejects(stat(join(dir,'device-identity')),{code:'ENOENT'});
},{url:'https://manager.example/verify'}));

test('Enterprise reporter signs each outbound request and remains dormant after opt-out, downgrade or missing identity',()=>fixture(async({module,dir,file,receipt})=>{
 let publicKey;
 globalThis.fetch=async(url,req)=>{
  const body=JSON.parse(req.body);
  publicKey=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:body.devicePublicKey}});
  return Response.json(receipt());
 };
 await module.verifyLicense({licenseKey:key,instanceId,version});
 const active=await readFile(file,'utf8');
 let optIn=true, calls=0, collects=0;
 const nonces=new Set();
 const reporter=createControlCenterReporter({
  agentVersion:version,
  getEnrollment:async()=>{
   if(!optIn)return null;
   const license=await module.licenseStatus({instanceId,version});
   try{return {...license,...await module.agentAuthorization({instanceId}),reportingEnabled:true,trustedLicenseUrl:managerUrl};}
   catch{return null;}
  },
  collect:async()=>{collects++;return {hardware:{environment:'virtualized',physicalSockets:2}};},
  send:options=>sendAgentReport({...options,fetchImpl:async(url,req)=>{
   calls++;
   assert.equal(url,'https://manager.example/api/v1/agent/report');
   assert.equal(req.redirect,'error');
   const r=JSON.parse(active),credential=r.payload+'.'+r.signature;
   assert.equal(req.headers.get('Authorization'),'Bearer '+credential);
   const nonce=req.headers.get('x-lightnas-device-nonce');
   assert.ok(!nonces.has(nonce));nonces.add(nonce);
   const canonical=['lightnas-device-proof-v1','paid',licenseId,instanceId,nonce,req.headers.get('x-lightnas-device-time'),digest(credential)].join('\n');
   assert.ok(verify(null,Buffer.from(canonical),publicKey,Buffer.from(req.headers.get('x-lightnas-device-signature'),'base64url')));
   assert.deepEqual(JSON.parse(req.body),{agent_version:version});
   return Response.json({});
  }})
 });
 assert.deepEqual(await reporter.tick(),{state:'reported'});
 assert.deepEqual(await reporter.tick(),{state:'reported'});
 optIn=false;
 assert.deepEqual(await reporter.tick(),{state:'dormant'});
 optIn=true;
 await writeFile(file,JSON.stringify(receipt({edition:'community'})));
 assert.deepEqual(await reporter.tick(),{state:'dormant'});
 await writeFile(file,active);
 await unlink(join(dir,'device-identity','device.pem'));
 assert.deepEqual(await reporter.tick(),{state:'dormant'});
 assert.equal(calls,2);assert.equal(collects,2);
 await assert.rejects(stat(join(dir,'device-identity','device.pem')),{code:'ENOENT'});
}));
test('legacy Enterprise agent uses signed bearer only; Community never gets an agent credential',()=>fixture(async({module,file,receipt})=>{
 await writeFile(file,JSON.stringify(receipt()));
 assert.deepEqual((await module.agentAuthorization({instanceId})).proofHeaders,{});
 await writeFile(file,JSON.stringify(receipt({edition:'community'})));
 await assert.rejects(module.agentAuthorization({instanceId}),{status:403});
},{enabled:false}));
