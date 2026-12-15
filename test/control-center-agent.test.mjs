import test from 'node:test';
import assert from 'node:assert/strict';
import {agentEndpoint, sendAgentReport} from '../src/control-center-agent.mjs';
test('agent endpoint only derives from configured HTTPS license endpoint',()=>{
 assert.equal(agentEndpoint('https://manager.example/api/v1/license/verify'),'https://manager.example/api/v1/agent/report');
 for(const url of ['http://manager.example/api/v1/license/verify','https://user@manager.example/api/v1/license/verify','https://manager.example/other']) assert.equal(agentEndpoint(url),null);
});
test('report transport uses bounded outbound POST and rejects redirects',async()=>{
 const result=await sendAgentReport({snapshot:{agent_version:'0.1.0'},credential:'test',endpoint:agentEndpoint('https://manager.example/api/v1/license/verify'),fetchImpl:async(url,options)=>{
 assert.equal(options.redirect,'error');assert.equal(options.method,'POST');
 assert.equal(options.headers.Authorization,'Bearer test');
 return new Response(null,{status:204});
 }});
 assert.equal(result.sent,true);
 await assert.rejects(sendAgentReport({snapshot:{data:'x'.repeat(65537)},credential:'test',endpoint:'https://manager.example/api/v1/agent/report'}),/size limit/);
});
