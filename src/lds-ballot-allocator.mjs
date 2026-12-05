// Dedicated, exclusively owned durable WAL per proposer identity.
// Prevents reuse of a ballot after a crash. Not a leadership lease.
export function createBallotAllocator(wal,id){
 if(typeof id!=='string'||!id)throw Error('invalid proposer');
 let counter=0,tail=Promise.resolve(),failed=false;
 for(const {value:r} of wal.replay()){
  if(!r||r.kind!=='ballot'||r.id!==id||!Number.isSafeInteger(r.counter)||r.counter<=counter)
   throw Error('invalid ballot history');
  counter=r.counter;
 }
 return {
  next(after=0){
   const p=tail.then(async()=>{
    if(failed)throw Error('ballot allocator requires recovery');
    if(!Number.isSafeInteger(after)||after<0)throw Error('invalid observed ballot');
    const next=Math.max(counter,after)+1;
    if(!Number.isSafeInteger(next))throw Error('ballot exhausted');
    try{await wal.append({kind:'ballot',id,counter:next});}
    catch(e){failed=true;throw e;}
    counter=next;
    return [counter,id];
   });
   tail=p.catch(()=>{});
   return p;
  }
 };
}
