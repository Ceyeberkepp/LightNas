import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('signed Support and Enterprise entitlements remain distinct through expiry and replacement', async t=>{
 const directory=await mkdtemp(join(tmpdir(),'lightnas-entitlement-api-'));
 const receiptPath=join(directory,'receipt.json');
 const licenseEndpoint='https://lightnas-licensing.example.invalid/api/v1/license/verify';
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const env={
  NAS_DATA_FILE:join(directory,'state.json'),LIGHTNAS_LICENSE_RECEIPT:receiptPath,
  LIGHTNAS_LICENSE_SERVER_URL:licenseEndpoint,LIGHTNAS_UPDATE_MANIFEST_URL:'',
  LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:publicKey.export({type:'spki',format:'pem'}),
 };
 const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
 const transport=globalThis.fetch;
 let server;
 t.after(async ()=>{
  globalThis.fetch=transport;
  for(const [key,value] of Object.entries(previous)){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
  if(server?.listening)await new Promise(resolve=>server.close(resolve));
  await rm(directory,{recursive:true,force:true});
 });
 Object.assign(process.env,env);
 const {createServer}=await import('../src/server.mjs');
 server=createServer();
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port;
 let cookie, nextReceipt, verificationStatus=200, revocation=false;
 const api=(path,body)=>transport(base+path,{method:body===undefined?'GET':'POST',headers:{
  'X-LightNAS-Request':'1',...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),
 },...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal((await api('/api/license')).status,401);
 const setup=await api('/api/setup',{deviceName:'license-test',username:'owner',password:'Disposable-Lab-Only-123',timezone:'UTC'});
 assert.equal(setup.status,201);
 cookie=setup.headers.get('set-cookie').split(';')[0];
 const initial=await (await api('/api/license')).json();
 const instanceId=initial.instanceId;
 assert.equal(initial.edition,'community');
 assert.equal(initial.enterpriseUseAllowed,false);
 assert.ok(instanceId);
 const receipt=(edition, features, offset=60_000, extra={})=>{
  const bytes=Buffer.from(JSON.stringify({instanceId,edition,features,expiresAt:new Date(Date.now()+offset).toISOString(),...extra}));
  return {payload:bytes.toString('base64url'),signature:sign(null,bytes,privateKey).toString('base64url')};
 };
 globalThis.fetch=async (url,options)=>{
  // Local API requests use the captured transport. The verification response
  // is generated in-process; nothing can contact an external license server.
  if(url===licenseEndpoint.replace('/verify','/status')){
   assert.equal(revocation,true);
   const current=JSON.parse(await readFile(receiptPath));
   const bearer=current.payload+'.'+current.signature;
   assert.equal(options.headers.Authorization,'Bearer '+bearer);
   const {nonce}=JSON.parse(options.body);
   return Response.json({status:'revoked',proof:receipt('community',{},60_000,{
    licenseId:'revoked-fixture',reason:'revoked',nonce,replaces:createHash('sha256').update(bearer).digest('hex')
   })});
  }
  assert.equal(url,licenseEndpoint);
  assert.equal(options.redirect,'error');
  assert.equal(JSON.parse(options.body).instanceId,instanceId);
  return new Response(JSON.stringify(verificationStatus===200 ? nextReceipt : {error:'Fixture verification unavailable'}),{status:verificationStatus});
 };
 const activate=async signed=>{
  nextReceipt=signed;
  const response=await api('/api/license/verify',{licenseKey:'disposable-fixture-license'});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.ok(!Object.hasOwn(result,'signature')&&!Object.hasOwn(result,'payload'));
  return result;
 };
 const assertOptions=async (edition,support,enterprise,features)=>{
  const response=await api('/api/license');
  assert.equal(response.status,200);
  const status=await response.json();
  assert.equal(status.edition,edition);
  assert.equal(status.enterpriseUseAllowed,enterprise);
  assert.deepEqual(status.features,features);
  assert.equal(status.premium.support,support);
  assert.equal(status.premium.features.branding,enterprise&&features.branding===true);
  assert.equal(status.premium.features.distributed_lds,enterprise&&features.distributed_lds===true);
  const compliance=await api('/api/admin/compliance?profile=baseline');
  assert.equal(compliance.status,enterprise&&features.compliance_assessments===true?200:403);
  if(compliance.status===403)assert.equal((await compliance.json()).code,'FEATURE_LOCKED');
  const lds=await api('/api/lds/cluster',{});
  assert.equal(lds.status,enterprise&&features.distributed_lds===true?400:403);
  if(lds.status===403)assert.equal((await lds.json()).code,'FEATURE_LOCKED');
  if (!(enterprise&&features.distributed_lds===true)) {
   for(const operation of ['mount','unmount']) {
    const action=await api('/api/lds/mount',{operation,confirm:true});
    assert.equal(action.status,403,operation);
    assert.equal((await action.json()).feature,'distributed_lds');
   }
  }

  if (!(enterprise&&features.advanced_kubernetes===true)) {
   for(const result of [
    await api('/api/storage/agent/kubernetes'),
    await api('/api/storage/agent/preview',{type:'kubernetes.install'})
   ]) {
    assert.equal(result.status,403);
    assert.equal((await result.json()).feature,'advanced_kubernetes');
   }
  }

  const supportStatus=await api('/api/support/status');
  assert.equal(supportStatus.status,200);
  assert.equal((await supportStatus.json()).available,support);
  const overview=await (await api('/api/overview')).json();
  for(const permission of ['vms.manage','containers.manage']){
   assert.ok(overview.appliance.permissions.includes(permission),permission);
  }
 };

 await activate(receipt('community',{support:true,branding:true,distributed_lds:true,compliance_assessments:true}));
 await assertOptions('community',true,false,{support:true});
 const all={support:true,branding:true,distributed_lds:true,compliance_assessments:true};
 await activate(receipt('enterprise',all));
 await assertOptions('enterprise',true,true,all);
 await activate(receipt('enterprise',{support:true,branding:true}));
 await assertOptions('enterprise',true,true,{support:true,branding:true});

 // Simulate expiration with a correctly signed but expired fixture, not a
 // remote revocation. This never edits a real appliance or existing license.
 await writeFile(receiptPath,JSON.stringify(receipt('enterprise',{support:true,branding:true},-60_000)));
 await assertOptions('community',false,false,{});
 assert.equal((await api('/api/support/tickets')).status,403);

 await activate(receipt('enterprise',{support:true,branding:true},120_000));
 await assertOptions('enterprise',true,true,{support:true,branding:true});

 // An unsigned HTTP error is not an authenticated downgrade. Preserve the
 // still-valid receipt during an outage or a rejected verification.
 const activeReceipt=await readFile(receiptPath);
 for(const status of [503,410]){
  verificationStatus=status;
  assert.equal((await api('/api/license/verify',{licenseKey:'disposable-fixture-license'})).status,409);
  assert.deepEqual(await readFile(receiptPath),activeReceipt);
  await assertOptions('enterprise',true,true,{support:true,branding:true});
 }
 verificationStatus=200;

 // Only a valid signed replacement changes entitlements immediately.
 await activate(receipt('community',{}));
 await assertOptions('community',false,false,{});
 assert.equal((await api('/api/support/tickets')).status,403);
 await activate(receipt('enterprise',{support:true,branding:true},180_000));
 await assertOptions('enterprise',true,true,{support:true,branding:true});

 // Exercise the same polling function used by the appliance startup timer,
 // then check the real API routes without restarting the signed-in session.
 const enabled={...all,advanced_kubernetes:true};
 await activate(receipt('enterprise',enabled,120_000,{licenseId:'revoked-fixture'}));
 await assertOptions('enterprise',true,true,enabled);
 const {pollLicenseRevocation}=await import('../src/license.mjs');
 revocation=true;
 assert.equal(await pollLicenseRevocation({instanceId,version:'fixture'}),true);
 await assertOptions('community',false,false,{});
 await activate(receipt('community',{support:true},120_000,{licenseId:'independent-support'}));
 await assertOptions('community',true,false,{support:true});

 // Same server and browser-session cookie: a new signed key must immediately
 // unlock entitled features and must not require a restart or second verify.
 const restored=await activate(receipt('enterprise',enabled,120_000,{licenseId:'replacement-enterprise'}));
 assert.equal(restored.edition,'enterprise');
 await assertOptions('enterprise',true,true,enabled);
 const featureResponse=await api('/api/features');
 assert.equal(featureResponse.status,200);
 assert.match(featureResponse.headers.get('cache-control'),/no-store/);
 const features=(await featureResponse.json()).premium.features;
 for(const feature of ['branding','distributed_lds','advanced_kubernetes','compliance_assessments']){
  assert.equal(features[feature],true,feature);
 }
 assert.equal((await api('/api/lds/cluster')).status,200);
 assert.equal((await (await api('/api/lds/cluster')).json()).locked,false);
});
