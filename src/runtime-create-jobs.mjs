// Host work outlives the browser's HTTP request. Only public job metadata is retained.
// Execution runs through Nova Engine's BoundedPipeline (@cyverax/nova-engine,
// vendored in vendor/nova-engine): at most `concurrency` creations run at
// once and submissions beyond that are rejected immediately with 429 —
// the same contract this module had before the engine integration. Jobs are
// never queued silently behind host work the operator cannot see.
import {BoundedPipeline, QueueFullError, NOVA_ENGINE_VERSION} from '../vendor/nova-engine/dist/index.js';

export class RuntimeCreateJobs {
  #jobs = new Map();
  #pipeline;
  constructor({create, onComplete=async()=>{}, limit=128, ttl=86400000, concurrency=4}={}){
    this.create=create;this.onComplete=onComplete;this.limit=limit;this.ttl=ttl;
    this.concurrency=Math.max(1,concurrency);
    this.#pipeline=new BoundedPipeline({
      name:'lightnas-runtime-create',
      concurrency:this.concurrency,
      capacity:this.concurrency,
      backpressure:'reject',
      handler:({job,kind,input})=>this.#run(job,kind,input),
    });
  }
  #prune(){
    for(const [id,job] of this.#jobs)if(job.finishedAt&&Date.now()-job.finishedAt>this.ttl)this.#jobs.delete(id);
  }
  get(id,owner,kind){
    this.#prune();
    const job=this.#jobs.get(id);
    if(!job||job.owner!==owner||job.kind!==kind)throw Object.assign(Error('Creation task not found. Refresh inventory before retrying.'),{status:404});
    const {owner:_,...safe}=job;
    return structuredClone(safe);
  }
  // Real engine stats: live BoundedPipeline counters plus retained job counts.
  stats(){
    this.#prune();
    const pipeline=this.#pipeline.snapshot();
    return {
      engine:'@cyverax/nova-engine',
      engineVersion:NOVA_ENGINE_VERSION,
      pipeline:'lightnas-runtime-create',
      concurrency:this.concurrency,
      submitted:pipeline.submitted,
      completed:pipeline.completed,
      failed:pipeline.failed,
      rejected:pipeline.rejected,
      running:pipeline.running,
      queued:pipeline.queued,
      peakQueued:pipeline.peakQueued,
      retained:this.#jobs.size,
      active:[...this.#jobs.values()].filter(j=>!j.finishedAt).length,
    };
  }
  async #run(job,kind,input){
    try{
      const result=await this.create(kind,input,(percent,stage)=>{
        if(job.status!=='running'||!Number.isInteger(percent)||percent<0||percent>99||percent<(job.progress??0))return;
        job.progress=percent;
        // Only host stage labels, never request fields or credentials.
        let detail=String(stage||'Working');
        if(input.password)detail=detail.split(String(input.password)).join('[redacted]');
        job.stage=detail.slice(0,200);
      });
      job.result={id:result.id||result.name||input.name,name:result.name||input.name,status:result.status,verified:result.verified,installedImage:result.installedImage,ipv4:result.ipv4,networkMode:result.networkMode,warning:result.warning};
      job.status=result.warning?'warning':'success';
      if(!result.warning)job.progress=100;
      try{await this.onComplete(kind,job.result);}catch{}
    }catch(error){
      let message=String(error?.message||'Creation could not be verified.');
      if(input.password)message=message.split(String(input.password)).join('[redacted]');
      job.error=message.slice(0,1500);
      // A lost host-agent response is not proof that provisioning failed.
      job.status=/timed out|closed before replying|unavailable|ECONNRESET/i.test(message)?'unknown':'failed';
    }finally{job.finishedAt=Date.now();}
  }
  start(id,owner,kind,input){
    if(typeof id!=='string'||!/^[a-f0-9]{32}$/i.test(id)||!['container','vm'].includes(kind)||!input||typeof input!=='object'||input.action||!/^[A-Za-z][A-Za-z0-9-]{1,39}$/.test(input.name||''))
      throw Object.assign(Error('Invalid creation task.'),{status:400});
    this.#prune();
    if(this.#jobs.has(id)){
      const existing=this.get(id,owner,kind);
      if(existing.name!==input.name)throw Object.assign(Error('Creation task ID already in use.'),{status:409});
      return existing;
    }
    if([...this.#jobs.values()].some(j=>!j.finishedAt&&j.kind===kind&&j.name.toLowerCase()===input.name.toLowerCase()))
      throw Object.assign(Error('Creation is already running for this name. Refresh the inventory before retrying.'),{status:409});
    if(this.#jobs.size>=this.limit){const completed=[...this.#jobs.values()].filter(j=>j.finishedAt).sort((a,b)=>a.finishedAt-b.finishedAt)[0];if(completed)this.#jobs.delete(completed.id);}
    const pipeline=this.#pipeline.snapshot();
    if(this.#jobs.size>=this.limit||pipeline.running+pipeline.queued>=this.concurrency)
      throw Object.assign(Error('Creation task capacity reached. Wait for active tasks to finish.'),{status:429});
    const job={id,owner,kind,name:input.name,status:'running',progress:null,stage:'Waiting for host validation',startedAt:Date.now()};
    this.#jobs.set(id,job);
    // Never serialize input or credentials into job state. #run records every
    // outcome on the job itself, so the pipeline promise only needs a guard
    // mapping engine backpressure onto the public 429 contract.
    this.#pipeline.submit({job,kind,input}).catch(error=>{
      if(error instanceof QueueFullError&&!job.finishedAt){
        job.error='Creation task capacity reached. Wait for active tasks to finish.';
        job.status='failed';job.finishedAt=Date.now();
      }
    });
    return this.get(id,owner,kind);
  }
}
