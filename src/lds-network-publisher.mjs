import {createManifestPublisher} from './lds-manifest-publisher.mjs';
import {createSlotClient} from './lds-slot-transport.mjs';
import {X509Certificate} from 'node:crypto';

// Experimental composition root. Replica stores must independently authenticate
// their peers and acknowledge durable writes. This is not a mutable volume API.
export function createNetworkPublisher({id,peers,tls,ballotWal,replicas,timeoutMs=1000}){
 const members=Object.keys(peers??{});
 if(members.length<3||!Object.hasOwn(peers,id))throw Error('invalid publisher membership');
 const fixed=Object.fromEntries(members.map(member=>[member,Object.freeze({...peers[member]})]));
 if(new X509Certificate(tls.cert).fingerprint256!==fixed[id].fingerprint)
  throw Error('publisher certificate does not match identity');
 // Validate every configured endpoint before any durable operation.
 createSlotClient({tls,peers:fixed,slot:'validation',timeoutMs});
 return createManifestPublisher({id,members,ballotWal,replicas,timeoutMs,
  rpcForSlot:slot=>createSlotClient({tls,peers:fixed,slot,timeoutMs})});
}
