import test from 'node:test';
import assert from 'node:assert/strict';
import {agentEndpoint, sendAgentReport} from '../src/control-center-agent.mjs';
test('agent endpoint only derives from configured HTTPS license endpoint',()=>{
 assert.equal(agentEndpoint('https://manager.example/api/v1/license/verify'),'https://manager.example/api/v1/agent/report');
 for(const url of ['http://manager.example/api/v1/license/verify','https://user@manager.example/api/v1/license/verify','https://manager.example/other']) assert.equal(agentEndpoint(url),null);
});
test('report transport uses bounded outbound POST and rejects redirects',async()=>{
 const result=await sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',snapshot:{agent_version:'0.1.0'},credential:'test',endpoint:agentEndpoint('https://manager.example/api/v1/license/verify'),fetchImpl:async(url,options)=>{
 assert.equal(options.redirect,'error');assert.equal(options.method,'POST');
 assert.equal(options.headers.get('authorization'),'Bearer test');
 return new Response(null,{status:204});
 }});
 assert.equal(result.sent,true);
 await assert.rejects(sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',snapshot:{data:'x'.repeat(65537)},credential:'test',endpoint:'https://manager.example/api/v1/agent/report'}),/size limit/);
});

test('rejects unsafe destinations and credential-overriding proof before network access',async()=>{
 const fetchImpl=async()=>{assert.fail('unexpected network access')};
 const endpoint='https://manager.example/api/v1/agent/report';
 const args={snapshot:{agent_version:'0.1.0'},credential:'test',endpoint,fetchImpl};
 for(const target of ['https://other.example/api/v1/agent/report','http://manager.example/api/v1/agent/report','https://user@manager.example/api/v1/agent/report',endpoint+'?x=1',endpoint+'#fragment','https://manager.example/other'])
  await assert.rejects(sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',...args,endpoint:target}),/Invalid agent report endpoint/);
 await assert.rejects(sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',...args,proofHeaders:{authorization:'Bearer other'}}),/Invalid device proof header/);
 await assert.rejects(sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',...args,snapshot:[]}),/must be an object/);
});
test('passes device proof and reports denied requests without reading response content',async()=>{
 const endpoint='https://manager.example/api/v1/agent/report';
 const result=await sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',snapshot:{agent_version:'0.1.0'},credential:'test',endpoint,proofHeaders:{'X-LightNAS-Device-Nonce':'nonce','x-lightnas-device-time':'123','x-lightnas-device-signature':'signature'},fetchImpl:async(url,options)=>{
  assert.equal(options.headers.get('x-lightnas-device-nonce'),'nonce');
  assert.equal(options.headers.get('authorization'),'Bearer test');
  assert.equal(options.headers.get('content-type'),'application/json');
  return new Response('denied',{status:403});
 }});
 assert.deepEqual(result,{sent:false,status:403});
});

test('rejects ambiguous proof and serialized non-object telemetry before sending',async()=>{
 const args={snapshot:{agent_version:'0.1.0'},credential:'test',endpoint:'https://manager.example/api/v1/agent/report',fetchImpl:async()=>assert.fail('unexpected network access')};
 for(const proofHeaders of [{'X-LightNAS-Device-Nonce':'one','x-lightnas-device-nonce':'two'},{'x-lightnas-device-nonce':''},{'x-lightnas-device-time':123}])
  await assert.rejects(sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',...args,proofHeaders}),/Invalid device proof header/);
 await assert.rejects(sendAgentReport({trustedLicenseUrl:'https://manager.example/api/v1/license/verify',...args,snapshot:{toJSON:()=>[]}}),/must be an object/);
});

test('rejects incomplete device proof without contacting manager', async()=>{
 const args={trustedLicenseUrl:'https://manager.example/api/v1/license/verify',snapshot:{agent_version:'0.1.0'},credential:'test',fetchImpl:async()=>assert.fail('unexpected network access')};
 for(const proofHeaders of [{'x-lightnas-device-nonce':'nonce'},{'x-lightnas-device-time':'123','x-lightnas-device-signature':'signature'}])
  await assert.rejects(sendAgentReport({...args,proofHeaders}),/Incomplete device proof headers/);
});
