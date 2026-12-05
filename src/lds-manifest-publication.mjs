import {proposeSlot} from './lds-slot-proposer.mjs';
// Experimental immutable manifest publication. Each slot is a single immutable
// logical version, not a mutable head pointer. The caller must bind RPC to the
// exact slot and authenticated fixed membership. No election-based write lease.
export async function publishManifest({slot,ballot,members,replicas,data,rpcForSlot,timeoutMs=1000}){
 if(typeof slot!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(slot))throw Error('invalid manifest slot');
 if(typeof rpcForSlot!=='function')throw Error('missing consensus transport');
 const receipt=await replicas.put(data);
 if(!receipt||typeof receipt.id!=='string'||!/^[a-f0-9]{64}$/.test(receipt.id))throw Error('invalid replica receipt');
 const rpc=rpcForSlot(slot);
 const result=await proposeSlot({members,ballot,value:receipt.id,rpc,timeoutMs});
 if(!result.chosen)return {committed:false};
 if(!/^[a-f0-9]{64}$/.test(result.value))throw Error('invalid chosen manifest');
 // A recovered prior value is authoritative; never report our competing
 // upload as committed. Verify the chosen content is currently readable.
 await replicas.get(result.value);
 return {committed:result.value===receipt.id,chosen:result.value,recovered:result.value!==receipt.id};
}
