import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BoundedPipeline, QueueFullError, RateLimiter, NOVA_ENGINE_VERSION} from '../vendor/nova-engine/dist/index.js';
import {RuntimeCreateJobs} from '../src/runtime-create-jobs.mjs';
const tick=()=>new Promise(r=>setImmediate(r));
const hex=n=>n.toString(16).padStart(32,'0');

test('vendored Nova Engine is pinned at 0.2.2 with its proprietary license',async()=>{
  assert.equal(NOVA_ENGINE_VERSION,'0.2.2');
  const pkg=JSON.parse(await readFile(new URL('../vendor/nova-engine/package.json',import.meta.url),'utf8'));
  assert.equal(pkg.name,'@cyverax/nova-engine');
  assert.equal(pkg.version,'0.2.2');
  const vendor=await readFile(new URL('../vendor/nova-engine/VENDOR.md',import.meta.url),'utf8');
  assert.match(vendor,/7744e91/);
  assert.match(vendor,/25f5a3f3f3483a00490fc494b61e9c858ac52c3848e25155c1dc3637cbe6d059/);
  const license=await readFile(new URL('../vendor/nova-engine/LICENSE',import.meta.url),'utf8');
  assert.match(license,/Proprietary/);
});

test('create-jobs run through BoundedPipeline: 5th concurrent creation is 429, slot frees after finish',async()=>{
  const releases=[];
  const jobs=new RuntimeCreateJobs({create:(_k,input)=>new Promise(r=>releases.push(()=>r({name:input.name,status:'running',verified:true})))});
  for(let i=0;i<4;i++)assert.equal(jobs.start(hex(i+1),'gus','container',{name:`box${i}`}).status,'running');
  await tick();
  assert.throws(()=>jobs.start(hex(99),'gus','vm',{name:'overflow'}),e=>e.status===429&&/capacity reached/.test(e.message));
  let stats=jobs.stats();
  assert.equal(stats.engine,'@cyverax/nova-engine');
  assert.equal(stats.engineVersion,'0.2.2');
  assert.equal(stats.running,4);
  assert.equal(stats.active,4);
  assert.equal(stats.submitted,4);
  releases[0]();await tick();await tick();
  stats=jobs.stats();
  assert.equal(stats.completed,1);
  assert.equal(stats.running,3);
  assert.equal(jobs.start(hex(99),'gus','vm',{name:'overflow'}).status,'running');
  await tick();releases.slice(1).forEach(r=>r());await tick();await tick();
  assert.equal(jobs.stats().completed,5);
  assert.equal(jobs.stats().active,0);
});

test('pipeline failures are recorded on the job and counted in real stats',async()=>{
  const jobs=new RuntimeCreateJobs({create:async()=>{throw Error('Invalid image');}});
  jobs.start(hex(7),'gus','container',{name:'badbox'});
  await tick();await tick();
  assert.equal(jobs.get(hex(7),'gus','container').status,'failed');
  const stats=jobs.stats();
  assert.equal(stats.submitted,1);
  assert.equal(stats.completed,1); // handler records outcome; engine job itself completes
  assert.equal(stats.retained,1);
});

test('BoundedPipeline itself rejects beyond capacity with QueueFullError',async()=>{
  const pipeline=new BoundedPipeline({name:'test',concurrency:1,capacity:1,backpressure:'reject',handler:()=>new Promise(()=>{})});
  void pipeline.submit('a');void pipeline.submit('b');
  await assert.rejects(pipeline.submit('c'),QueueFullError);
  assert.equal(pipeline.snapshot().rejected,1);
});

test('v0.2.2 pipeline waiters are bounded under a wait-policy submit flood',async()=>{
  const releases=[];
  // maxWaiters defaults to capacity (2): 1 running + 2 queued + 2 waiting max.
  const pipeline=new BoundedPipeline({name:'flood',concurrency:1,capacity:2,backpressure:'wait',handler:()=>new Promise(r=>releases.push(r))});
  const pending=Array.from({length:10},(_,i)=>pipeline.submit(i).then(()=>({ok:true}),e=>({ok:false,e})));
  await tick();await tick();
  const stats=pipeline.snapshot();
  assert.ok(stats.queued<=2,`queued ${stats.queued} exceeds capacity 2`);
  assert.ok(stats.peakQueued<=2,`peakQueued ${stats.peakQueued} exceeds capacity 2`);
  assert.ok(stats.waiting<=2,`waiting ${stats.waiting} exceeds maxWaiters 2`);
  assert.ok(stats.peakWaiting<=2,`peakWaiting ${stats.peakWaiting} exceeds maxWaiters 2`);
  assert.equal(stats.running,1);
  assert.ok(stats.rejected>0,'submits beyond bounded waiters are rejected, not parked');
  for(let i=0;i<10;i++){await tick();releases.shift()?.();}
  const results=await Promise.all(pending);
  assert.ok(results.filter(r=>!r.ok).every(r=>r.e instanceof QueueFullError));
  assert.equal(pipeline.snapshot().completed,results.filter(r=>r.ok).length);
});

test('v0.2.2 rate limiter eviction is fail-closed and never resets quota',()=>{
  const rl=new RateLimiter({capacity:1,refillPerSecond:0,maxKeys:2});
  assert.equal(rl.allow('victim'),true);
  assert.equal(rl.allow('victim'),false);
  assert.equal(rl.allow('other'),true);
  for(let i=0;i<100;i++)assert.equal(rl.allow(`flood${i}`),false);
  assert.equal(rl.size,2);
  assert.equal(rl.allow('victim'),false,'flood must not evict/reset victim quota');
});

test('/api/system exposes the real engine version via runtimeCreateJobs.stats()',async()=>{
  const server=await readFile(new URL('../src/server.mjs',import.meta.url),'utf8');
  assert.match(server,/url\.pathname === '\/api\/system'/);
  assert.match(server,/novaEngine: runtimeCreateJobs\.stats\(\)/);
  const jobs=new RuntimeCreateJobs({create:async()=>({name:'x',status:'running',verified:true})});
  assert.equal(jobs.stats().engineVersion,'0.2.2');
});
