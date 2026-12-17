import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,randomBytes} from 'node:crypto';
import {previewOfflinePairing as review} from '../src/cluster-offline-pairing-preview.mjs';
import {inventorySigningBytes} from '../src/cluster-signed-inventory.mjs';
function fixture(){
  const now=Date.now(), fingerprint='a'.repeat(64);
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const expected={nodeId:'synthetic-peer',controllerId:'synthetic-controller',verifiedFingerprint:fingerprint};
  const challenge={nodeId:expected.nodeId,audience:expected.controllerId,value:randomBytes(32).toString('base64url'),issuedAt:now-1,expiresAt:now+5000};
  const offer={fingerprint,publicKey:publicKey.export({type:'spki',format:'pem'})};
  const proof=(fields={})=>{
    offer.payload=Buffer.from(JSON.stringify({nodeId:challenge.nodeId,audience:challenge.audience,challenge:challenge.value,
      observedAt:now,vms:[],containers:[],apps:[],...fields}));
    offer.signature=sign(null,inventorySigningBytes(offer.payload),privateKey);
  };
  proof();
  return {data:{expected,challenge,offer,now},proof};
}
test('public scoped proof only prepares review, never approval',()=>{
  assert.deepEqual(review(fixture().data),{readyForReview:true,inventoryKeyProof:true,pinMatchesOperatorInput:true,requiresExplicitApproval:true});
});
for(const [label,alter] of [
  ['mismatched independently acquired pin',({data})=>data.offer.fingerprint='b'.repeat(64)],
  ['unrecognized controller',({data})=>data.expected.controllerId='other'],
  ['unrecognized node',({data})=>data.expected.nodeId='other'],
  ['expired challenge',({data})=>data.now=data.challenge.expiresAt],
  ['excessive challenge lifetime',({data})=>data.challenge.expiresAt+=120000],
  ['wrong challenge in signed bytes',({proof})=>proof({challenge:'other'})],
  ['other signing key',({data})=>data.offer.publicKey=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})],
  ['unexpected inventory in a pairing preview',({proof})=>proof({vms:[{id:'test'}]})],
  ['invalid signature',({data})=>data.offer.signature[0]^=1],
]) test('refuses '+label,()=>{const f=fixture();alter(f);const result=review(f.data);assert.equal(result.readyForReview,false);assert.equal(result.requiresExplicitApproval,true);});
