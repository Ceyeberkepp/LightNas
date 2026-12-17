import {createHash,createPublicKey,verify} from 'node:crypto';

// Match Control Center PR #19. A generic HTTP error is never revocation.
export function verifyRevocationProof({proof,credential,receiptPayload,nonce,publicKey,now=Date.now()}) {
  try {
    if (!/^[a-f0-9]{64}$/.test(nonce) || !receiptPayload?.instanceId || !receiptPayload?.licenseId) return false;
    if (typeof proof?.payload !== 'string' || proof.payload.length>8192 ||
        typeof proof.signature !== 'string' || proof.signature.length>128) return false;
    const bytes=Buffer.from(proof.payload,'base64url'), sig=Buffer.from(proof.signature,'base64url');
    if(bytes.toString('base64url')!==proof.payload || sig.toString('base64url')!==proof.signature || sig.length!==64) return false;
    const key=createPublicKey(publicKey);
    if(key.asymmetricKeyType!=='ed25519' || !verify(null,bytes,key,sig)) return false;
    const p=JSON.parse(bytes.toString('utf8'));
    const expiry=Date.parse(p.expiresAt);
    return p.instanceId===receiptPayload.instanceId && p.licenseId===receiptPayload.licenseId &&
      p.nonce===nonce && p.replaces===createHash('sha256').update(credential).digest('hex') &&
      p.edition==='community' && p.reason==='revoked' &&
      p.features!==null && typeof p.features==='object' && !Array.isArray(p.features) &&
      Object.keys(p.features).length===0 && Number.isFinite(expiry) && expiry>now && expiry<=now+360000;
  } catch {return false;}
}
