// Benchmark: Nova Engine BoundedPipeline as wired into LightNas create-jobs.
// Measures (1) raw pipeline throughput at LightNas concurrency, and
// (2) end-to-end RuntimeCreateJobs start->success overhead in batches of 4
// (the public 429 contract caps concurrency, so batches respect it).
// Run: node scripts/bench-nova-create-jobs.mjs
import {BoundedPipeline, NOVA_ENGINE_VERSION} from '../vendor/nova-engine/dist/index.js';
import {RuntimeCreateJobs} from '../src/runtime-create-jobs.mjs';

const hex=n=>n.toString(16).padStart(32,'0');

async function benchPipeline(jobs=20000,concurrency=4){
  let done=0;
  const pipeline=new BoundedPipeline({name:'bench',concurrency,capacity:jobs,backpressure:'reject',handler:async()=>{done++;}});
  const started=performance.now();
  await Promise.all(Array.from({length:jobs},(_,i)=>pipeline.submit(i)));
  const ms=performance.now()-started;
  return {jobs,concurrency,done,ms:+ms.toFixed(1),jobsPerSec:Math.round(jobs/(ms/1000)),stats:pipeline.snapshot()};
}

async function benchCreateJobs(total=400){
  const jobs=new RuntimeCreateJobs({create:async(_k,input)=>({name:input.name,status:'running',verified:true})});
  const started=performance.now();
  for(let base=0;base<total;base+=4){
    for(let i=0;i<4;i++)jobs.start(hex(base+i+1),'bench','container',{name:`bench${base+i}`});
    // Wait for the batch to finish before submitting more (429 contract).
    while(jobs.stats().active>0)await new Promise(r=>setImmediate(r));
  }
  const ms=performance.now()-started;
  return {total,ms:+ms.toFixed(1),jobsPerSec:Math.round(total/(ms/1000)),usPerJob:Math.round(ms*1000/total),stats:jobs.stats()};
}

console.log(JSON.stringify({
  engine:'@cyverax/nova-engine',engineVersion:NOVA_ENGINE_VERSION,node:process.version,
  pipeline:await benchPipeline(),
  createJobs:await benchCreateJobs(),
},null,2));
