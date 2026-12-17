import {createPublicKey,verify} from 'node:crypto';
import {inventorySigningBytes} from './cluster-signed-inventory.mjs';

const id=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const pin=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const shaped=(value,fields)=>value!==null&&typeof value==='object'&&
  Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===fields.length&&
  fields.every(key=>Object.hasOwn(value,key));

// Offline review only. The expected pin must already be acquired through a
// separately authenticated channel. Equality here does not validate a peer
// certificate, consume the challenge, prove TLS key possession, or grant trust.
export function previewOfflinePairing({expected,challenge,offer,now}={}) {
  const deny=reason=>({readyForReview:false,reason,requiresExplicitApproval:true});
  if(!shaped(expected,['nodeId','controllerId','verifiedFingerprint'])||
      !id(expected.nodeId)||!id(expected.controllerId)||expected.nodeId===expected.controllerId||
      !pin(expected.verifiedFingerprint)) return deny('invalid-trusted-input');
  if(!shaped(challenge,['nodeId','audience','value','issuedAt','expiresAt'])||
      challenge.nodeId!==expected.nodeId||challenge.audience!==expected.controllerId||
      typeof challenge.value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(challenge.value)||
      ![now,challenge.issuedAt,challenge.expiresAt].every(n=>Number.isSafeInteger(n)&&n>0)||
      challenge.issuedAt>now||challenge.expiresAt<=now||challenge.expiresAt-challenge.issuedAt>120000)
    return deny('invalid-or-expired-challenge');
  if(!shaped(offer,['fingerprint','publicKey','payload','signature'])||
      offer.fingerprint!==expected.verifiedFingerprint||typeof offer.publicKey!=='string'||
      offer.publicKey.length>256||!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/.test(offer.publicKey)||
      !Buffer.isBuffer(offer.payload)||offer.payload.length>1024||
      !Buffer.isBuffer(offer.signature)||offer.signature.length!==64) return deny('invalid-public-offer');
  try{
    const key=createPublicKey(offer.publicKey);
    if(key.asymmetricKeyType!=='ed25519'||!verify(null,inventorySigningBytes(offer.payload),key,offer.signature))
      return deny('inventory-key-proof-failed');
    const info=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(offer.payload));
    if(!shaped(info,['nodeId','audience','challenge','observedAt','vms','containers','apps'])||
        info.nodeId!==expected.nodeId||info.audience!==expected.controllerId||info.challenge!==challenge.value||
        !Number.isSafeInteger(info.observedAt)||info.observedAt<challenge.issuedAt||info.observedAt>now||
        !['vms','containers','apps'].every(type=>Array.isArray(info[type])&&info[type].length===0))
      return deny('proof-scope-or-content-mismatch');
  }catch{return deny('inventory-key-proof-failed');}
  return {readyForReview:true,inventoryKeyProof:true,pinMatchesOperatorInput:true,requiresExplicitApproval:true};
}
