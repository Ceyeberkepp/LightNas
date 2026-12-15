import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {supportEndpoint,supportTickets,supportGuide,SUPPORT_GUIDES} from '../src/control-center-support.mjs';

test('support uses the exact configured HTTPS manager, never redirects or forwards arbitrary fields',async()=>{
 const endpoint=supportEndpoint('https://manager.example:8443/api/v1/license/verify');
 assert.equal(endpoint,'https://manager.example:8443/api/v1/support/tickets');
 for(const bad of ['http://manager.example/api/v1/license/verify','https://user:pass@manager.example/api/v1/license/verify','https://manager.example/verify','https://manager.example/api/v1/license/verify?x=1'])
  assert.equal(supportEndpoint(bad),null);
 const id='f867c844-0730-4baf-bf0c-5baf2c82dd2e';
 const options={instanceId:'test',endpoint,authorize:async ({instanceId})=>{assert.equal(instanceId,'test');return 'signed.payload';},
  fetchImpl:async (url,init)=>{
   assert.equal(url,endpoint);assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer signed.payload');
   assert.deepEqual(JSON.parse(init.body),{subject:'Storage',description:'Drive not visible',severity:5,allowAi:false});
   return Response.json({id});
  }};
 assert.deepEqual(await supportTickets({...options,input:{subject:' Storage ',description:'Drive not visible',severity:5,extra:'secret'}}),{id});
 await assert.rejects(supportTickets({...options,input:{subject:'x',description:'y',severity:11}}),{status:400});
 await assert.rejects(supportTickets({...options,authorize:async()=>{throw Object.assign(Error('expired'),{status:403});}}),{status:403});
 await assert.rejects(supportTickets({...options,fetchImpl:async()=>Response.json({error:'private detail'},{status:403})}),{status:403});
 const result=await supportTickets({...options,fetchImpl:async()=>Response.json([{id,subject:'Storage',description:'private description',reported_severity:5,status:'pending_review',created_at:'2026-01-01'}])});
 assert.deepEqual(result,{tickets:[{id,subject:'Storage',description:'private description',severity:5,status:'pending_review',createdAt:'2026-01-01'}]});
});
test('all common issue links point to bundled guides and path traversal is rejected',async()=>{
 for(const guide of SUPPORT_GUIDES)assert.match((await supportGuide(guide.id)).content,/^# KB-/);
 await assert.rejects(supportGuide('../../etc/passwd'),{status:404});
});
test('only verified unexpired receipts with explicit support grant a server-side credential',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'support-receipt-'));
 const receiptFile=join(dir,'receipt.json');
 const keys=generateKeyPairSync('ed25519');
 const env={LIGHTNAS_LICENSE_RECEIPT:receiptFile,LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:keys.publicKey.export({type:'spki',format:'pem'}),LIGHTNAS_LICENSE_SERVER_URL:'https://manager.example/api/v1/license/verify'};
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 Object.assign(process.env,env);
 try{
  const module=await import('../src/license.mjs?support-test');
  const set=async(overrides={})=>{
   const bytes=Buffer.from(JSON.stringify({instanceId:'a',edition:'enterprise',expiresAt:new Date(Date.now()+60000).toISOString(),features:{support:true},...overrides}));
   const receipt={payload:bytes.toString('base64url'),signature:sign(null,bytes,keys.privateKey).toString('base64url')};
   await writeFile(receiptFile,JSON.stringify(receipt));return receipt;
  };
  const valid=await set();
  assert.equal(await module.supportAuthorization({instanceId:'a'}),valid.payload+'.'+valid.signature);
  const status=await module.licenseStatus({instanceId:'a',version:'0.12.0'});
  assert.equal(status.supportAvailable,true);assert.equal('signature' in status,false);
  const community=await set({edition:'community',features:{support:true,priority_support:true,premium_support:true,distributed_lds:true,live_migration:true,compliance_assessments:true,remote_assistance:true}});
  assert.equal(await module.supportAuthorization({instanceId:'a'}),community.payload+'.'+community.signature);
  const communityStatus=await module.licenseStatus({instanceId:'a'});
  assert.equal(communityStatus.edition,'community');
  assert.equal(communityStatus.communityUse,true);
  assert.equal(communityStatus.enterpriseUseAllowed,false);
  assert.equal(communityStatus.productionAllowed,false);
  assert.equal(communityStatus.supportAvailable,true);
  assert.deepEqual(communityStatus.features,{support:true,priority_support:true,premium_support:true});
  await set({edition:'enterprise',features:{support:true,distributed_lds:true}});
  const enterpriseStatus=await module.licenseStatus({instanceId:'a'});
  assert.equal(enterpriseStatus.enterpriseUseAllowed,true);
  assert.equal(enterpriseStatus.features.distributed_lds,true);
  await set({edition:'community',features:{support:false,premium_support:true,live_migration:true}});
  const unpaidStatus=await module.licenseStatus({instanceId:'a'});
  assert.equal(unpaidStatus.supportAvailable,false);
  assert.deepEqual(unpaidStatus.features,{});
  for(const overrides of [{edition:'community',features:{}},{features:{support:false}},{expiresAt:new Date(0).toISOString()},{instanceId:'b'},{expiresAt:null}]){
   await set(overrides);await assert.rejects(module.supportAuthorization({instanceId:'a'}),{status:403});
   assert.equal((await module.licenseStatus({instanceId:'a'})).supportAvailable,false);
  }
  await set();const receipt=JSON.parse(await readFile(receiptFile));receipt.signature='A'.repeat(86);await writeFile(receiptFile,JSON.stringify(receipt));
  await assert.rejects(module.supportAuthorization({instanceId:'a'}),{status:403});
 }finally{
  for(const [k,v] of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;
  await rm(dir,{recursive:true,force:true});
 }
});

test('appliance forwards only scoped customer replies, history, and resolution',async()=>{
 const endpoint=supportEndpoint('https://manager.example/api/v1/license/verify');
 const id='f867c844-0730-4baf-bf0c-5baf2c82dd2e';
 const requests=[];
 const common={instanceId:'test',endpoint,ticketId:id,authorize:async ({instanceId})=>{
  assert.equal(instanceId,'test');return 'only-server-signed.payload';
 },fetchImpl:async(url,init)=>{
  requests.push([url,init.method,init.body ? JSON.parse(init.body):null]);
  assert.equal(init.headers.Authorization,'Bearer only-server-signed.payload');
  assert.equal(init.redirect,'error');
  return Response.json(init.method==='GET'
   ? [{id,body:'A support reply',author:'human',created_at:'2026-12-15',internal:'not returned'}]:{id});
 }};
 assert.deepEqual(await supportTickets({...common,action:'messages'}),{messages:[
  {id,body:'A support reply',author:'human',createdAt:'2026-12-15'}
 ]});
 await supportTickets({...common,action:'reply',input:{body:' Thanks ',role:'admin'}});
 await supportTickets({...common,action:'resolve',input:{force:true}});
 assert.deepEqual(requests,[
  [endpoint+'/'+id+'/messages','GET',null],
  [endpoint+'/'+id+'/messages','POST',{body:'Thanks'}],
  [endpoint+'/'+id+'/resolve','POST',{}]
 ]);
 await assert.rejects(supportTickets({...common,ticketId:'../../admin',action:'messages'}),{status:404});
 await assert.rejects(supportTickets({...common,action:'reply',input:{body:' '}}),{status:400});
 await assert.rejects(supportTickets({...common,action:'messages',fetchImpl:async()=>Response.json({}, {status:404})}),{status:404});
 await assert.rejects(supportTickets({...common,action:'resolve',fetchImpl:async()=>Response.json({}, {status:409})}),{status:409});
});
