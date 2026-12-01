import {createHash} from 'node:crypto';
// Explicit bounded scrub of known immutable chunk IDs. Never delete or overwrite
// corrupt content: stores must provide an independently authorized repair path.
export async function scrubChunks({ids,nodes,limit=1000}){
 if(!Array.isArray(ids)||!Array.isArray(nodes)||!nodes.length||!Number.isSafeInteger(limit)||limit<1||limit>10000||ids.length>limit)throw Error('invalid scrub scope');
 if(ids.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))throw Error('invalid chunk ID');
 if(new Set(nodes.map(n=>n.id)).size!==nodes.length||nodes.some(n=>typeof n.id!=='string'||typeof n.store?.get!=='function'))throw Error('invalid scrub nodes');
 const results=[];
 for(const id of new Set(ids)){
  const replicas=await Promise.all(nodes.map(async n=>{
   try{const b=await n.store.get(id);return {node:n.id,status:createHash('sha256').update(b).digest('hex')===id?'healthy':'corrupt'}}
   catch(e){return {node:n.id,status:e?.code==='ENOENT'?'missing':e?.code==='LDS_CHECKSUM_MISMATCH'?'corrupt':'unreadable'}}
  }));
  results.push({id,replicas,healthy:replicas.filter(r=>r.status==='healthy').length});
 }
 return results;
}
