import {createHash} from 'node:crypto';
import {validLdsReplicaCount} from './lds-replica-set.mjs';
// Experimental missing-replica repair only. No overwrite, deletion or metadata changes.
// Caller supplies an already authorized fixed placement; this is not a placement authority.
export async function repairMissingChunk(id,nodes){
 if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)||!Array.isArray(nodes)||!validLdsReplicaCount(nodes.length))throw Error('invalid repair scope');
 if(nodes.some(n=>!n||typeof n.id!=='string'||!n.id||typeof n.domain!=='string'||!n.domain||typeof n.store?.get!=='function'||typeof n.store?.put!=='function')||new Set(nodes.map(n=>n.id)).size!==nodes.length||new Set(nodes.map(n=>n.domain)).size!==nodes.length)throw Error('invalid repair placement');
 const hash=b=>createHash('sha256').update(b).digest('hex');
 const observations=await Promise.all(nodes.map(async n=>{
  try{const b=Buffer.from(await n.store.get(id));return hash(b)===id?{n,b,status:'healthy'}:{n,status:'corrupt'}}
  catch(e){return {n,status:e?.code==='ENOENT'?'missing':e?.code==='LDS_CHECKSUM_MISMATCH'?'corrupt':'unreadable'}}
 }));
 const source=observations.find(r=>r.status==='healthy');
 if(!source)throw Error('no verified repair source');
 const results=[];
 for(const r of observations){
  let status=r.status;
  if(status==='missing'){
   try{
    if(await r.n.store.put(Buffer.from(source.b))!==id||hash(await r.n.store.get(id))!==id)throw Error('repair verification failed');
    status='repaired';
   }catch{status='repair-failed'}
  }
  results.push({node:r.n.id,status});
 }
 return {id,results,healthy:results.filter(r=>r.status==='healthy'||r.status==='repaired').length};
}
