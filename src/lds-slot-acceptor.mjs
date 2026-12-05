// Experimental single-slot consensus acceptor. Dedicated exclusively owned WAL.
// RPC callers must authenticate proposer identity; a ballot is [counter, member].
// A quorum prepare must recover the highest accepted value before proposing.
export function createSlotAcceptor(wal, members) {
  const ids = new Set(members);
  if (!Array.isArray(members) || ids.size !== members.length || ids.size < 3 ||
      members.some(x=>typeof x!=='string'||!x)) throw Error('invalid membership');
  const valid = b=>Array.isArray(b)&&b.length===2&&Number.isSafeInteger(b[0])&&b[0]>0&&ids.has(b[1]);
  const cmp = (a,b)=>!b?1:a[0]===b[0]?(a[1]===b[1]?0:a[1]>b[1]?1:-1):a[0]>b[0]?1:-1;
  let promised=null, accepted=null, queue=Promise.resolve(), failed=false;
  function apply(r) {
    if (!r || !valid(r.ballot) || cmp(r.ballot,promised)<0) throw Error('invalid slot history');
    if(r.kind==='accept'){
      if(typeof r.value!=='string'||!r.value.length||Buffer.byteLength(r.value)>65536||
         (accepted&&cmp(r.ballot,accepted.ballot)===0&&r.value!==accepted.value)) throw Error('invalid accepted value');
      accepted={ballot:r.ballot,value:r.value};
    } else if(r.kind!=='promise') throw Error('invalid slot history');
    promised=r.ballot;
  }
  for(const {value} of wal.replay()) apply(value);
  function serial(fn){const p=queue.then(()=>{if(failed)throw Error('slot requires recovery');return fn();});queue=p.catch(()=>{});return p;}
  async function persist(r){try{await wal.append(r);apply(r);}catch(e){failed=true;throw e;}}
  return {
    prepare(ballot,peer){
      const b=structuredClone(ballot);
      return serial(async()=>{
        if(!valid(b)||b[1]!==peer)throw Error('invalid proposer');
        if(cmp(b,promised)<0)return {ok:false,promised:structuredClone(promised)};
        if(cmp(b,promised)>0)await persist({kind:'promise',ballot:b});
        return {ok:true,promised:structuredClone(promised),accepted:structuredClone(accepted)};
      });
    },
    accept(ballot,peer,value){
      const b=structuredClone(ballot);
      return serial(async()=>{
        if(!valid(b)||b[1]!==peer||typeof value!=='string'||!value.length||Buffer.byteLength(value)>65536)throw Error('invalid proposal');
        if(!promised||cmp(b,promised)!==0)return {ok:false,promised:structuredClone(promised)};
        if(accepted&&cmp(b,accepted.ballot)===0){
          if(accepted.value!==value)throw Error('conflicting proposal');
        }else await persist({kind:'accept',ballot:b,value});
        return {ok:true,promised:structuredClone(promised)};
      });
    }
  };
}
