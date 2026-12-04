import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {stat} from 'node:fs/promises';
import {openMetadataWal} from './lds-metadata-wal.mjs';
import {openNamespace} from './lds-namespace.mjs';
import {LdsErasureStripeStore} from './lds-erasure-stripe.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const validId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
const maxChunk=8*1024*1024;

// Local exclusive manifest owner. Each file chunk is split into an immutable
// erasure stripe; the original content digest is its namespace key. A durable
// mapping is published only after every shard write succeeds. This is not
// multi-writer or distributed metadata, nor an on-disk RAID device.
export async function openErasureChunkStore(path,stripe) {
  if(!(stripe instanceof LdsErasureStripeStore))throw TypeError('stripe store required');
  const wal=await openMetadataWal(path),mappings=new Map();
  let tail=Promise.resolve(),closed=false,uncertain=false;
  function validate(r) {
    const m=r?.manifest;
    if(r?.kind!=='stripe'||!validId(r.id)||!Number.isSafeInteger(r.length)||r.length<1||r.length>maxChunk||
       m?.version!==1||m.data!==stripe.data||m.parity!==stripe.parity||
       m.size!==Math.ceil(r.length/stripe.data)||m.size>1048576||
       !Array.isArray(m.ids)||m.ids.length!==stripe.nodes.length||Array.from(m.ids).some(id=>!validId(id))||
       !Array.isArray(m.placement)||m.placement.length!==stripe.nodes.length||
       stripe.nodes.some((n,i)=>m.placement[i]!==n.id))throw Error('invalid erasure chunk mapping');
    if(mappings.has(r.id))throw Error('duplicate erasure chunk mapping');
  }
  try {
    for(const {value:r} of wal.replay()){validate(r);mappings.set(r.id,r);}
  }catch(e){await wal.close();throw e;}
  function serial(fn){
    if(closed)return Promise.reject(Error('erasure chunk store closed'));
    const next=tail.then(()=>{if(uncertain)throw Error('erasure chunk store requires recovery');return fn();});
    tail=next.catch(()=>{});return next;
  }
  function find(id){
    if(!validId(id))throw TypeError('invalid chunk ID');
    const mapping=mappings.get(id);
    if(!mapping)throw Object.assign(Error('chunk not found'),{code:'ENOENT'});
    return mapping;
  }
  return {
    put(input){
      if(!(input instanceof Uint8Array)||input.byteLength<1||input.byteLength>Math.min(maxChunk,stripe.data*1048576))
        return Promise.reject(TypeError('invalid chunk size'));
      const bytes=Buffer.from(input);
      return serial(async()=>{
        const id=hash(bytes),size=Math.ceil(bytes.length/stripe.data);
        const data=Array.from({length:stripe.data},(_,i)=>{
          const shard=Buffer.alloc(size);
          if(i*size<bytes.length)bytes.copy(shard,0,i*size,Math.min(bytes.length,(i+1)*size));
          return shard;
        });
        const manifest=await stripe.putStripe(data);
        const prior=mappings.get(id);
        if(prior){
          if(prior.length!==bytes.length||prior.manifest.ids.some((value,i)=>value!==manifest.ids[i]))
            throw Error('inconsistent stripe mapping');
          return id;
        }
        const record={kind:'stripe',id,length:bytes.length,manifest};
        validate(record);
        try{await wal.append(record);mappings.set(id,record);}
        catch(e){uncertain=true;throw e;}
        return id;
      });
    },
    get:id=>serial(async()=>{
      const r=find(id),parts=await stripe.readStripe(r.manifest);
      const result=Buffer.concat(parts).subarray(0,r.length);
      if(hash(result)!==id)throw Object.assign(Error('erasure chunk checksum mismatch'),{code:'LDS_CHECKSUM_MISMATCH'});
      return result;
    }),
    repair:id=>serial(()=>stripe.repairMissing(find(id).manifest)),
    async close(){if(closed)return;closed=true;await tail;await wal.close();}
  };
}

export async function openErasureNamespace(namespacePath,manifestPath,nodes,options) {
  if(resolve(namespacePath)===resolve(manifestPath))throw Error('namespace and manifest WALs must be distinct');
  // Refuse existing aliases (hardlinks/symlinks to the same inode). The
  // caller still owns both paths exclusively throughout the namespace life.
  const identity=async path=>{try{return await stat(path,{bigint:true});}catch(e){if(e.code!=='ENOENT')throw e;return null;}};
  const [a,b]=await Promise.all([identity(namespacePath),identity(manifestPath)]);
  if(a&&b&&a.ino===b.ino&&a.dev===b.dev)throw Error('namespace and manifest WALs must be distinct');
  const stripe=new LdsErasureStripeStore(nodes,options);
  const chunks=await openErasureChunkStore(manifestPath,stripe);
  let namespace;
  try{namespace=await openNamespace(namespacePath,chunks);}
  catch(e){await chunks.close();throw e;}
  const namespaceClose=namespace.close.bind(namespace);
  return Object.assign(namespace,{
    async close(){
      try{await namespaceClose();}finally{await chunks.close();}
    },
    repairChunk:id=>chunks.repair(id)
  });
}
