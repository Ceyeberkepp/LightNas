import test from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeCreateJobs} from '../src/runtime-create-jobs.mjs';
const id='f'.repeat(32);
const tick=()=>new Promise(r=>setImmediate(r));
test('creation survives request completion and can be polled by the same owner after reload',async()=>{
 let finish,calls=0;const jobs=new RuntimeCreateJobs({create:async()=>{calls++;return new Promise(r=>{finish=r;});}});
 const input={name:'cloud',password:'secret'};
 assert.equal(jobs.start(id,'gus','container',input).status,'running');
 await tick();
 assert.equal(jobs.start(id,'gus','container',input).status,'running');
 assert.equal(calls,1);
 assert.throws(()=>jobs.start('e'.repeat(32),'gus','container',input),/already running/);
 assert.throws(()=>jobs.get(id,'other','container'),/not found/);
 finish({name:'cloud',status:'running',verified:true,ipv4:'192.168.0.62',password:'secret'});
 await tick();
 const result=jobs.get(id,'gus','container');
 assert.equal(result.status,'success');assert.equal(result.result.status,'running');
 assert.doesNotMatch(JSON.stringify(result),/secret|password/);
});
test('valid creation with failed first boot is a warning, not a failed build',async()=>{
 const jobs=new RuntimeCreateJobs({create:async()=>({name:'cloud',status:'stopped',verified:true,warning:'Use Start to retry.'})});
 jobs.start(id,'gus','container',{name:'cloud'});await tick();
 assert.equal(jobs.get(id,'gus','container').status,'warning');
});
test('agent timeout means unknown outcome; genuine validation failure remains failed',async()=>{
 const jobs=new RuntimeCreateJobs({create:async()=>{throw Error('Local LightNAS host agent timed out. secret');}});
 jobs.start(id,'gus','container',{name:'cloud',password:'secret'});await tick();
 const result=jobs.get(id,'gus','container');assert.equal(result.status,'unknown');assert.doesNotMatch(result.error,/secret/);
 const invalid=new RuntimeCreateJobs({create:async()=>{throw Error('Invalid image');}});
 invalid.start(id,'gus','container',{name:'cloud'});await tick();
 assert.equal(invalid.get(id,'gus','container').status,'failed');
});

test('wizard submits once and reconnects to the same server task after reload',async()=>{
 const {readFile}=await import('node:fs/promises');
 const source=await readFile(new URL('../public/dialog-controls.js',import.meta.url),'utf8');
 assert.match(source,/item\?\.status === 'running' && !item.serverManaged/);
 assert.match(source,/monitorRuntimeCreation\(item.serverManaged.kind,item.id/);
 assert.match(source,/await dialogApi\('\/api\/runtime-create\/'\+kind\+'\/'\+id/);
 assert.match(source,/Waiting to reconnect to the host task; this is not a creation failure/);
});

test('host milestones survive polling, reject regressions and preserve last progress on failure',async()=>{
 let report, fail;
 const jobs=new RuntimeCreateJobs({create:async(_kind,_input,progress)=>{
   report=progress;return new Promise((_,reject)=>{fail=reject;});
 }});
 const job=jobs.start(id,'gus','container',{name:'test',password:'secret'});
 assert.equal(job.progress,null);
 await tick();
 report(15,'Extracting');report(55,'Checking image');report(10,'old');report(100,'premature');report(65,'Setting password secret');
 assert.equal(jobs.get(id,'gus','container').progress,65);
 assert.equal(jobs.get(id,'gus','container').stage,'Setting password [redacted]');
 fail(Error('Wrong architecture'));await tick();
 const failed=jobs.get(id,'gus','container');
 assert.equal(failed.status,'failed');assert.equal(failed.progress,65);
});

test('success reaches 100 only after host resolves',async()=>{
 const jobs=new RuntimeCreateJobs({create:async(_kind,_input,report)=>{report(92,'Readiness');return {name:'test',verified:true,status:'running'};}});
 jobs.start(id,'gus','container',{name:'test'});await tick();
 assert.equal(jobs.get(id,'gus','container').progress,100);
});
