import {spawn} from 'node:child_process';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const validId = id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const geometry = (data, parity, size) => {
  if (!Number.isInteger(data) || data < 2 || data > 16 ||
      ![1,2].includes(parity) || !Number.isInteger(size) || size < 1 || size > 1048576)
    throw RangeError('invalid stripe dimensions');
};

// Optional native stripe computation. This does not create pools or commit
// placement; callers must keep authenticated content IDs for every shard.
export class LdsNativeParity {
  constructor(binary,{timeoutMs=10000}={}) {
    if (typeof binary !== 'string' || !isAbsolute(binary)) throw TypeError('absolute parity executable required');
    if (!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000) throw RangeError('invalid parity timeout');
    this.binary=binary;this.timeoutMs=timeoutMs;
  }
  #inFlight=0;
  async #run(op,data,parity,size,shards,missing=0) {
    if(this.#inFlight>=2)throw Error('native parity workers busy');
    this.#inFlight++;
    try {
    const header=Buffer.alloc(16);
    header.write('LDP1'); header[4]=op;header[5]=data;header[6]=parity;
    header.writeUInt32BE(size,8);header.writeUInt32BE(missing,12);
    const expected=(op===1?parity:shards.filter(s=>s===null).length)*size;
    return await new Promise((resolve,reject)=>{
      const child=spawn(this.binary,[],{stdio:['pipe','pipe','ignore'],shell:false});
      let output=[],length=0,finished=false;
      const finish=(error,value)=>{
        if(finished)return;
        finished=true;clearTimeout(timer);
        if(error){child.kill('SIGKILL');reject(error);}else resolve(value);
      };
      const timer=setTimeout(()=>finish(Error('native parity deadline exceeded')),this.timeoutMs);
      child.on('error',error=>finish(error));
      child.stdin.on('error',error=>finish(error));
      child.stdout.on('error',error=>finish(error));
      child.stdout.on('data',chunk=>{
        if(finished)return;
        length+=chunk.length;
        if(length>expected)return finish(Error('native parity output exceeds expected size'));
        output.push(chunk);
      });
      child.on('close',code=>{
        if(code!==0||length!==expected)return finish(Error('native parity failed or returned a truncated result'));
        const bytes=Buffer.concat(output,length);
        finish(null,Array.from({length:expected/size},(_,i)=>bytes.subarray(i*size,(i+1)*size)));
      });
      child.stdin.end(Buffer.concat([header,...shards.filter(s=>s!==null)]));
    });
    } finally { this.#inFlight--; }
  }
  async encode(shards,parity=2) {
    if(!Array.isArray(shards))throw TypeError('invalid shards');
    const size=shards[0]?.byteLength;
    geometry(shards.length,parity,size);
    if(Array.from(shards).some(s=>!(s instanceof Uint8Array)||s.byteLength!==size))throw TypeError('shard size mismatch');
    return this.#run(1,shards.length,parity,size,shards.map(s=>Buffer.from(s)));
  }
  async recover(shards,{data,parity=2,size,ids}={}) {
    geometry(data,parity,size);
    if(!Array.isArray(shards)||shards.length!==data+parity||!Array.isArray(ids)||ids.length!==shards.length||Array.from(ids).some(id=>!validId(id)))
      throw TypeError('invalid stripe or expected digests');
    // Treat unverified/corrupt content as an erasure, never as a valid equation.
    let missing=0;const indices=[];
    const verified=Array.from(shards).map((s,i)=>{
      if(s instanceof Uint8Array&&s.byteLength===size){
        const bytes=Buffer.from(s);
        if(hash(bytes)===ids[i])return bytes;
      }
      missing|=1<<i;indices.push(i);return null;
    });
    if(indices.length>parity)throw Error('insufficient verified shards');
    const repaired=await this.#run(2,data,parity,size,verified,missing);
    return repaired.map((bytes,i)=>{
      const index=indices[i];
      if(hash(bytes)!==ids[index])throw Error('reconstructed shard checksum mismatch');
      return {index,bytes};
    });
  }
}
