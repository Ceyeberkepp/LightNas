import {createWriteStream} from 'node:fs';
import {open,rename,rm} from 'node:fs/promises';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

const fail=(message,status=409)=>Object.assign(Error(message),{status});
export const ISO_CHUNK_BYTES=64*1024**2;

// A fixed range layout makes parallel writes non-overlapping; the final name
// is published only after every validated chunk has been fully persisted.
export class ParallelIsoUploads {
  #sessions=new Map();
  constructor({chunkBytes=ISO_CHUNK_BYTES,ttl=15*60_000,maxSessions=64}={}){
    this.chunkBytes=chunkBytes;this.ttl=ttl;this.maxSessions=maxSessions;
  }
  async prune(){
    for(const [key,s] of this.#sessions){
      if(s.inflight.size||s.finalizing||Date.now()-s.touched<this.ttl)continue;
      this.#sessions.delete(key);
      if(!s.complete)await rm(s.temporary,{force:true}).catch(()=>{});
    }
  }
  async receive({temporary,destination,range,request,availableBytes,reserveBytes}){
    const {start,end,total,length}=range;
    if(start%this.chunkBytes!==0||end!==Math.min(start+this.chunkBytes,total)-1||length!==end-start+1)
      throw fail('Invalid parallel ISO chunk boundary.',400);
    await this.prune();
    let s=this.#sessions.get(temporary);
    if(!s){
      if(start!==0)throw fail('Upload session expired; restart the ISO upload.');
      if(this.#sessions.size>=this.maxSessions)throw fail('Too many ISO uploads; retry later.',429);
      if(availableBytes>=0&&total+reserveBytes>availableBytes)throw fail('Not enough free space for the ISO and safety reserve.',507);
      s={temporary,destination,total,received:0,done:new Set(),inflight:new Set(),touched:Date.now(),complete:false};
      this.#sessions.set(temporary,s);
      s.ready=(async()=>{
        const file=await open(temporary,'wx',0o640);
        await file.close();
      })();
      try{await s.ready;}catch(error){this.#sessions.delete(temporary);throw error;}
    }
    await s.ready;
    if(s.total!==total||s.destination!==destination)throw fail('Upload session does not match the ISO.');
    if(s.inflight.has(start)||s.inflight.size>=4)throw fail('ISO chunk is busy; retry shortly.',429);
    s.inflight.add(start);s.touched=Date.now();
    try{
      let received=0;
      const exact=new Transform({transform(chunk,_encoding,callback){
        received+=chunk.length;
        if(received>length)return callback(fail('ISO chunk exceeds its declared size.',400));
        callback(null,chunk);
      }});
      if(s.done.has(start)){
        // A reply may have been lost. Consume exactly the repeated range
        // without modifying bytes already committed to the session.
        for await(const chunk of request){received+=chunk.length;if(received>length)throw fail('ISO chunk exceeds its declared size.',400);}
      }else{
        if(availableBytes>=0&&length+reserveBytes>availableBytes)throw fail('Storage is low on free space.',507);
        await pipeline(request,exact,createWriteStream(temporary,{flags:'r+',start}));
      }
      if(received!==length)throw fail('ISO chunk was incomplete; retry the same range.',400);
      if(!s.done.has(start)){s.done.add(start);s.received+=received;}
      if(s.received===total&&!s.complete){
        if(!s.finalizing)s.finalizing=rename(temporary,destination).then(()=>{s.complete=true;}).finally(()=>{s.finalizing=null;});
        await s.finalizing;
      }
      return {complete:s.complete,receivedBytes:s.received,totalBytes:total,...(s.complete?{sizeBytes:total}:{})};
    }finally{s.inflight.delete(start);s.touched=Date.now();}
  }
}

export const parallelIsoUploads=new ParallelIsoUploads();
const cleanup=setInterval(()=>void parallelIsoUploads.prune(),60_000);
cleanup.unref();
