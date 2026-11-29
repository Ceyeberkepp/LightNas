// Experimental single-slot Paxos coordinator. Each ballot must be uniquely
// allocated by its proposer, never reused for a different round. RPC must bind
// peer identity and slot externally. A chosen value is not a write lease.
export async function proposeSlot({members,ballot,value,rpc,timeoutMs=1000}) {
 const ids=new Set(members);
 const valid=b=>Array.isArray(b)&&b.length===2&&Number.isSafeInteger(b[0])&&b[0]>0&&ids.has(b[1]);
 const cmp=(a,b)=>a[0]===b[0]?(a[1]===b[1]?0:a[1]>b[1]?1:-1):a[0]>b[0]?1:-1;
 const validValue=v=>typeof v==='string'&&v.length>0&&Buffer.byteLength(v)<=65536;
 if(!Array.isArray(members)||ids.size!==members.length||ids.size<3||members.some(x=>typeof x!=='string'||!x)||
 !valid(ballot)||!validValue(value)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw Error('invalid proposal');
 const b=structuredClone(ballot), peers=[...ids], quorum=Math.floor(peers.length/2)+1;
 const controller=new AbortController();
 let timer;
 const deadline=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},timeoutMs);});
 async function phase(method,targets,v){
  return Promise.all(targets.map(peer=>Promise.race([deadline,Promise.resolve().then(()=>{
   if(controller.signal.aborted)return null;
   return rpc(peer,method,{ballot:[...b],value:v},controller.signal);
  }).then(reply=>({peer,reply}),()=>null)])));
 }
 const matches=r=>r?.reply?.ok===true&&valid(r.reply.promised)&&cmp(r.reply.promised,b)===0;
 try{
  const prepared=(await phase('prepare',peers)).filter(matches);
  if(prepared.length<quorum||controller.signal.aborted)return {chosen:false};
  let highest=null;
  for(const {reply} of prepared){
   const a=reply.accepted;
   if(a===null)continue;
   if(!a||!valid(a.ballot)||cmp(a.ballot,b)>0||!validValue(a.value))throw Error('invalid accepted response');
   if(highest&&cmp(a.ballot,highest.ballot)===0&&a.value!==highest.value)throw Error('conflicting accepted responses');
   if(!highest||cmp(a.ballot,highest.ballot)>0)highest=a;
  }
  const selected=highest?highest.value:value;
  const accepted=(await phase('accept',prepared.map(r=>r.peer),selected)).filter(matches);
  return accepted.length>=quorum?{chosen:true,value:selected,ballot:b,voters:accepted.map(r=>r.peer)}:{chosen:false};
 }finally{clearTimeout(timer);controller.abort();}
}
