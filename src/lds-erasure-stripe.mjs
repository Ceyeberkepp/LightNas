import {createHash} from 'node:crypto';
import {LdsNativeParity} from './lds-native-parity.mjs';

const digest=b=>createHash('sha256').update(b).digest('hex');
const idValid=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);

// Experimental fixed placement: one shard per independent failure domain.
// A caller must durably publish the returned manifest using its own metadata
// authority. No placement changes or mutable metadata commits happen here.
export class LdsErasureStripeStore {
  constructor(nodes,{data,parity=2,binary,codec}={}) {
    if(!Number.isInteger(data)||data<2||data>16||![1,2].includes(parity)||
       !Array.isArray(nodes)||nodes.length!==data+parity||
       Array.from(nodes).some(n=>!n||typeof n.id!=='string'||!n.id||typeof n.domain!=='string'||!n.domain||
         typeof n.store?.put!=='function'||typeof n.store?.get!=='function')||
       new Set(nodes.map(n=>n.id)).size!==nodes.length||new Set(nodes.map(n=>n.domain)).size!==nodes.length)
      throw TypeError('independent stripe stores required');
    this.nodes=Object.freeze(nodes.map(n=>Object.freeze({...n})));
    this.data=data;this.parity=parity;this.codec=codec??new LdsNativeParity(binary);
  }
  async putStripe(input) {
    if(!Array.isArray(input)||input.length!==this.data)throw TypeError('invalid data shard count');
    const size=input[0]?.byteLength;
    if(!Number.isInteger(size)||size<1||size>1048576||Array.from(input).some(b=>!(b instanceof Uint8Array)||b.byteLength!==size))
      throw TypeError('invalid shard size');
    const data=input.map(b=>Buffer.from(b));
    const parity=await this.codec.encode(data,this.parity);
    if(!Array.isArray(parity)||parity.length!==this.parity||Array.from(parity).some(b=>!(b instanceof Uint8Array)||b.byteLength!==size))
      throw Error('invalid native parity response');
    const shards=[...data,...parity.map(b=>Buffer.from(b))];
    const ids=shards.map(digest);
    // Require every shard durable before returning a publishable manifest.
    // Partial writes leave immutable orphan chunks, never a committed stripe.
    const receipts=await Promise.allSettled(shards.map(async (bytes,i)=>{
      if(await this.nodes[i].store.put(bytes)!==ids[i])throw Error('invalid shard receipt');
    }));
    if(receipts.some(r=>r.status!=='fulfilled'))throw Error('durable stripe publication unavailable');
    return {version:1,data:this.data,parity:this.parity,size,ids,placement:this.nodes.map(n=>n.id)};
  }
  #manifest(m) {
    if(m?.version!==1||m.data!==this.data||m.parity!==this.parity||
       !Number.isInteger(m.size)||m.size<1||m.size>1048576||
       !Array.isArray(m.ids)||m.ids.length!==this.nodes.length||Array.from(m.ids).some(id=>!idValid(id))||
       !Array.isArray(m.placement)||m.placement.length!==this.nodes.length||
       this.nodes.some((n,i)=>m.placement[i]!==n.id))throw TypeError('invalid stripe manifest or placement');
    return {data:m.data,parity:m.parity,size:m.size,ids:[...m.ids]};
  }
  async #observe(m,start=0,end=this.nodes.length) {
    return Promise.all(this.nodes.slice(start,end).map(async(n,offset)=>{
      const i=start+offset;
      try{
        const raw=await n.store.get(m.ids[i]);
        if(!(raw instanceof Uint8Array)||raw.byteLength!==m.size)return {status:'corrupt'};
        const bytes=Buffer.from(raw);
        return digest(bytes)===m.ids[i]?{status:'healthy',bytes}:{status:'corrupt'};
      }catch(e){return {status:e?.code==='ENOENT'?'missing':e?.code==='LDS_CHECKSUM_MISMATCH'?'corrupt':'unreadable'};}
    }));
  }
  async #recover(m,observed) {
    const missing=observed.flatMap((r,i)=>r.status==='healthy'?[]:[i]);
    if(missing.length>m.parity)throw Error('insufficient verified stripe shards');
    if(!missing.length)return new Map();
    const repaired=await this.codec.recover(observed.map(r=>r.bytes??null),m);
    if(!Array.isArray(repaired)||repaired.length!==missing.length)throw Error('invalid stripe recovery');
    const result=new Map();
    for(const r of repaired){
      if(!missing.includes(r.index)||result.has(r.index)||!(r.bytes instanceof Uint8Array)||
         r.bytes.byteLength!==m.size||digest(r.bytes)!==m.ids[r.index])throw Error('recovered stripe checksum mismatch');
      result.set(r.index,Buffer.from(r.bytes));
    }
    return result;
  }
  async readStripe(manifest) {
    const m=this.#manifest(manifest),observed=await this.#observe(m,0,m.data);
    // Normal reads touch data stores only, avoiding parity I/O and processes.
    if(observed.every(r=>r.status==='healthy'))return observed.map(r=>r.bytes);
    observed.push(...await this.#observe(m,m.data));
    const repaired=await this.#recover(m,observed);
    return observed.slice(0,m.data).map((r,i)=>r.bytes??repaired.get(i));
  }
  async repairMissing(manifest) {
    const m=this.#manifest(manifest),observed=await this.#observe(m);
    const repaired=await this.#recover(m,observed);
    // Never overwrite corrupt or unreadable content. Repair only ENOENT on
    // stores which provide immutable, no-clobber put semantics.
    return Promise.all(observed.map(async(r,i)=>{
      let status=r.status;
      if(status==='missing'){
        try {
          if(await this.nodes[i].store.put(repaired.get(i))!==m.ids[i])throw Error('invalid receipt');
          const bytes=await this.nodes[i].store.get(m.ids[i]);
          if(bytes.byteLength!==m.size||digest(bytes)!==m.ids[i])throw Error('verification failed');
          status='repaired';
        }catch{status='repair-failed';}
      }
      return {node:this.nodes[i].id,status};
    }));
  }
}
