import {createBallotAllocator} from './lds-ballot-allocator.mjs';
import {publishManifest} from './lds-manifest-publication.mjs';

// Experimental fixed-membership publisher. The dedicated WAL must have one
// exclusive owner per proposer identity; transport must authenticate that same
// identity and bind each RPC to its slot. No leadership lease is implied.
export function createManifestPublisher({id,members,ballotWal,replicas,rpcForSlot,timeoutMs=1000}){
 if(!Array.isArray(members)||new Set(members).size!==members.length||members.length<3||
    members.some(x=>typeof x!=='string'||!x)||!members.includes(id)||
    typeof rpcForSlot!=='function'||typeof replicas?.put!=='function'||typeof replicas?.get!=='function'||
    !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw Error('invalid publisher configuration');
 const fixedMembers=[...members];
 const allocator=createBallotAllocator(ballotWal,id);
 return {
  async publish(slot,data){
   if(typeof slot!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(slot))throw Error('invalid manifest slot');
   if(!Buffer.isBuffer(data)&&!(data instanceof Uint8Array))throw Error('invalid manifest bytes');
   const bytes=Buffer.from(data);
   const ballot=await allocator.next();
   return publishManifest({slot,ballot,members:fixedMembers,replicas,data:bytes,rpcForSlot,timeoutMs});
  }
 };
}
