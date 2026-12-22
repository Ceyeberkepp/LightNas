import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BoundedPipeline, QueueFullError, NOVA_ENGINE_VERSION} from '../vendor/nova-engine/dist/index.js';
import {RuntimeCreateJobs} from '../src/runtime-create-jobs.mjs';
const tick=()=>new Promise(r=>setImmediate(r));
const hex=n=>n.toString(16).padStart(32,'0');

test('vendored Nova Engine is pinned at 0.1.0 with its proprietary license',async()=>{
  assert.equal(NOVA_ENGINE_VERSION,'0.1.0');
  const pkg=JSON.parse(await readFile(new URL('../vendor/nova-engine/package.json',import.meta.url),'utf8'));
  assert.equal(pkg.name,'@cyverax/nova-engine');
  assert.equal(pkg.version,'0.1.0');
  const vendor=await readFile(new URL('../vendor/nova-engine/VENDOR.md',import.meta.url),'utf8');
  assert.match(vendor,/b20758d/);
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
  assert.equal(stats.engineVersion,'0.1.0');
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
