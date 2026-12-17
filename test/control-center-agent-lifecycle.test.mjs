import test from 'node:test';
import assert from 'node:assert/strict';
import {createControlCenterReporter, enterpriseHealthSnapshot} from '../src/control-center-agent-lifecycle.mjs';

function fixture() {
  let active = {
    reportingEnabled: true, verified: true, edition:'enterprise', enterpriseUseAllowed:true,
    instanceId:'fixture-device', credential:'signed-fixture', expiresAt:new Date(Date.now()+60000).toISOString(),
    trustedLicenseUrl:'https://manager.example.invalid/api/v1/license/verify',
  };
  let collects = 0, result = {sent:true,status:200};
  const sent = [], handlers = new Set();
  const timers = {
    setInterval(callback) { handlers.add(callback);return callback; },
    clearInterval(callback) { handlers.delete(callback); },
  };
  const options = {
    agentVersion:'0.12.0', getEnrollment:async()=>active, timers,
    collect:async()=>{collects++;return {hardware:{environment:'virtualized',physicalSockets:2}};},
    send:async value=>{sent.push(value);return result;},
  };
  return {options,sent,handlers,get count(){return collects;},set result(v){result=v;},
    update:fields=>{active={...active,...fields};}};
}

test('disabled, Community, expired and unconfigured enrollment collects and sends nothing',async()=>{
  const f=fixture(), reporter=createControlCenterReporter(f.options);
  for (const fields of [
    {reportingEnabled:false}, {reportingEnabled:true,edition:'community'},
    {edition:'enterprise',expiresAt:'2000-01-01'}, {expiresAt:new Date(Date.now()+60000).toISOString(),trustedLicenseUrl:''},
  ]) {
    f.update(fields);
    assert.deepEqual(await reporter.tick(),{state:'dormant'});
  }
  assert.equal(f.count,0);
  assert.deepEqual(f.sent,[]);
});

test('allowed report contains only fixed health categories and confirmed bare-metal socket count',()=>{
  const sample = {hardware:{environment:'bare-metal-reported',physicalSockets:3,mac:'private'},
    health:{checks:[{id:'management',status:'healthy',detail:'/private'},
      {id:'internal-name',status:'healthy'},{id:'storage',status:'needs-attention'}]},password:'private'};
  assert.deepEqual(enterpriseHealthSnapshot('0.12.0',sample),
    {agent_version:'0.12.0',physical_sockets:3,services:[{name:'management',status:'healthy'},{name:'storage',status:'warning'}]});
  sample.hardware.environment='virtualized';
  assert.equal(enterpriseHealthSnapshot('0.12.0',sample).physical_sockets,undefined);
});

test('overlapping timer ticks coalesce; stop during collection prevents a send',async()=>{
  const f=fixture();
  let unblock, started;
  const inProgress = new Promise(resolve=>{started=resolve;});
  const collecting = new Promise(resolve=>{unblock=resolve;});
  const report=createControlCenterReporter({...f.options,collect:async()=>{started();return collecting;}});
  report.start(); report.start();
  assert.equal(f.handlers.size,1);
  const pending=report.tick();
  assert.equal(pending,report.tick());
  await inProgress;
  report.stop();
  unblock({});
  assert.deepEqual(await pending,{state:'dormant'});
  assert.equal(f.handlers.size,0);
  assert.equal(f.sent.length,0);
});

test('entitlement, instance or endpoint change during collection discards the sample',async()=>{
  for (const fields of [{reportingEnabled:false},{instanceId:'different'},{
    trustedLicenseUrl:'https://new.example.invalid/api/v1/license/verify',
  }]) {
    const f=fixture();
    const report=createControlCenterReporter({...f.options,collect:async()=>{f.update(fields);return {};}});
    assert.deepEqual(await report.tick(),{state:'dormant'});
    assert.deepEqual(f.sent,[]);
  }
});

test('manager denial stops repeated reporting until the signed receipt changes',async()=>{
  const f=fixture(), report=createControlCenterReporter(f.options);
  assert.deepEqual(await report.tick(),{state:'reported'});
  assert.deepEqual(f.sent[0].snapshot,{agent_version:'0.12.0'});
  f.result={sent:false,status:403};
  assert.deepEqual(await report.tick(),{state:'denied'});
  assert.deepEqual(await report.tick(),{state:'denied'});
  assert.equal(f.sent.length,2);
  assert.equal(f.count,2);
  f.update({credential:'new-signed-fixture'});
  f.result={sent:true,status:200};
  assert.deepEqual(await report.tick(),{state:'reported'});
  assert.equal(f.sent.length,3);
  assert.equal(f.count,3);
});

test('transport errors stay local and do not stop the timer or expose the receipt',async()=>{
  const f=fixture(), report=createControlCenterReporter({...f.options,send:async()=>{throw Error('credential');}});
  assert.deepEqual(await report.tick(),{state:'unavailable'});
  assert.deepEqual(await report.tick(),{state:'unavailable'});
});

test('queued callbacks and manual ticks cannot report after stop; explicit restart resumes',async()=>{
  const f=fixture(), reporter=createControlCenterReporter(f.options);
  reporter.start();
  await reporter.tick();
  const queued=[...f.handlers][0];
  reporter.stop();
  queued();
  assert.deepEqual(await reporter.tick(),{state:'dormant'});
  assert.equal(f.sent.length,1);
  assert.equal(f.count,1);
  reporter.start();
  assert.deepEqual(await reporter.tick(),{state:'reported'});
  assert.equal(f.sent.length,2);
  reporter.stop();
});

test('denial from an old manager does not suppress reporting to a newly trusted manager',async()=>{
  const f=fixture(), reporter=createControlCenterReporter(f.options);
  f.result={sent:false,status:403};
  assert.deepEqual(await reporter.tick(),{state:'denied'});
  assert.deepEqual(await reporter.tick(),{state:'denied'});
  f.update({trustedLicenseUrl:'https://replacement.example.invalid/api/v1/license/verify'});
  f.result={sent:true,status:200};
  assert.deepEqual(await reporter.tick(),{state:'reported'});
  assert.equal(f.sent.length,2);
});

test('denial from an in-flight report before stop does not poison a restarted reporter',async()=>{
  const f=fixture();
  let entered, release;
  const started=new Promise(resolve=>{entered=resolve;});
  const response=new Promise(resolve=>{release=resolve;});
  let calls=0;
  const reporter=createControlCenterReporter({...f.options,send:async()=>{
    if (++calls===1) {entered();return response;}
    return {sent:true,status:200};
  }});
  reporter.start();
  const pending=reporter.tick();
  await started;
  reporter.stop();
  reporter.start();
  release({sent:false,status:403});
  await pending;
  assert.deepEqual(await reporter.tick(),{state:'reported'});
  assert.equal(calls,2);
  reporter.stop();
});

test('confirmed Community downgrade stops collection and replacement Enterprise enrollment resumes',async()=>{
  const f=fixture(), reporter=createControlCenterReporter(f.options);
  assert.equal((await reporter.tick()).state,'reported');
  f.update({edition:'community',enterpriseUseAllowed:false,verified:false,credential:''});
  assert.equal((await reporter.tick()).state,'dormant');
  assert.equal((await reporter.tick()).state,'dormant');
  assert.equal(f.count,1);
  assert.equal(f.sent.length,1);
  f.update({edition:'enterprise',enterpriseUseAllowed:true,verified:true,credential:'replacement',expiresAt:new Date(Date.now()+60000).toISOString()});
  assert.equal((await reporter.tick()).state,'reported');
  assert.equal(f.sent.length,2);
});
test('revocation during collection prevents transmission of the collected snapshot',async()=>{
  const f=fixture();
  const reporter=createControlCenterReporter({...f.options,collect:async()=>{
    f.update({edition:'community',verified:false,enterpriseUseAllowed:false,credential:''});
    return {hardware:{environment:'bare-metal-reported',physicalSockets:2}};
  }});
  assert.equal((await reporter.tick()).state,'dormant');
  assert.equal(f.sent.length,0);
});
