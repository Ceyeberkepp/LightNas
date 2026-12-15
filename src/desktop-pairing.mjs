import { randomUUID,timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { desktopProofDigest } from '../desktop/pairing-proof.mjs';
import { issueDesktopReadGrant } from './desktop-read-grant.mjs';
import { issueDesktopCreateGrant } from './desktop-create-grant.mjs';

const ttl=300_000;
const identifier=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
const fail=(status,message)=>Object.assign(new Error(message),{status});

// Internal API only. Approve/cancel must use an authenticated account
// selected by the NAS adapter, never an account supplied by the desktop.
// persistGrants must commit the full set atomically and return true only on
// success. Pending approvals intentionally disappear on process restart.
export function createDesktopPairing({lookupScope,persistGrants,now=Date.now}) {
  if (typeof lookupScope!=='function' || typeof persistGrants!=='function') throw new Error('Desktop pairing requires scope and storage adapters.');
  const pending=new Map(), changing=new Set();
  async function exclusive(accountId,deviceId,run) {
    const key=accountId+'\0'+deviceId;
    if (changing.has(key)) throw fail(409,'Another operation is already changing this device.');
    changing.add(key);
    try { return await run(); } finally {changing.delete(key);}
  }
  function cancelDeviceApprovals(accountId,deviceId) {
    for (const [id,entry] of pending) {
      if (entry.accountId===accountId && entry.deviceId===deviceId) pending.delete(id);
    }
  }
  const prune=()=>{for (const [id,entry] of pending) if (entry.expiresAt<=now()) pending.delete(id);};
  const canPair=(scope,uploads)=>scope?.canRead===true && (!uploads || scope.canCreate===true) &&
    identifier(scope.identity) && typeof scope.root==='string' && isAbsolute(scope.root);
  return {
    async approve(accountId,{shareId,deviceId,challenge,allowUploads=false}={}) {
      if (!identifier(accountId)) throw fail(403,'Authenticated account approval is required.');
      if (!identifier(shareId) || !identifier(deviceId) || typeof challenge!=='string' ||
          !/^[a-f0-9]{64}$/.test(challenge) || typeof allowUploads!=='boolean') {
        throw fail(400,'Invalid desktop pairing request.');
      }
      return exclusive(accountId,deviceId,async()=>{
        const scope=await lookupScope(accountId,shareId,deviceId);
        if (!canPair(scope,allowUploads)) throw fail(403,'Desktop share approval is not available.');
        prune();
        cancelDeviceApprovals(accountId,deviceId);
        if (pending.size>=128 || [...pending.values()].filter(entry=>entry.accountId===accountId).length>=8) {
          throw fail(429,'Too many pending desktop pairing approvals.');
        }
        const id=randomUUID(),expiresAt=now()+ttl;
        pending.set(id,{accountId,shareId,deviceId,challenge,allowUploads,expiresAt,identity:scope.identity,root:scope.root});
        return {id,expiresAt};
      });
    },
    async revokeDevice(accountId,deviceId,revokeCredentials) {
      if (!identifier(accountId) || !identifier(deviceId) || typeof revokeCredentials!=='function') {
        throw fail(400,'Invalid device revocation.');
      }
      return exclusive(accountId,deviceId,async()=>{
        cancelDeviceApprovals(accountId,deviceId);
        return await revokeCredentials(accountId,deviceId);
      });
    },
    cancel(accountId,id) {
      prune();
      return pending.get(id)?.accountId===accountId && pending.has(id) ? pending.delete(id) : false;
    },
    async redeem(id,verifier) {
      prune();
      const entry=pending.get(id), proof=desktopProofDigest(verifier);
      if (!entry || !proof || !timingSafeEqual(proof,Buffer.from(entry.challenge,'hex'))) {
        throw fail(401,'Desktop pairing proof is invalid or expired.');
      }
      return exclusive(entry.accountId,entry.deviceId,async()=>{
        // Consume synchronously before contacting adapters, including on failure.
        pending.delete(id);
        const lookupApprovedScope=async (accountId,shareId,deviceId)=>{
          const scope=await lookupScope(accountId,shareId,deviceId);
          return canPair(scope,entry.allowUploads) && scope.identity===entry.identity && scope.root===entry.root ? scope : null;
        };
        const scope=await lookupApprovedScope(entry.accountId,entry.shareId,entry.deviceId);
        if (!scope) throw fail(403,'Desktop share approval changed.');
        const args={approvedAccountId:entry.accountId,approvedShareId:entry.shareId,
          approvedDeviceId:entry.deviceId,lookupScope:lookupApprovedScope,now};
        const read=await issueDesktopReadGrant(args);
        const create=entry.allowUploads ? await issueDesktopCreateGrant(args) : null;
        if (entry.expiresAt<=now()) throw fail(401,'Desktop pairing approval expired.');
        if (await persistGrants(create?[read.record,create.record]:[read.record])!==true) {
          throw fail(503,'Desktop credentials could not be saved.');
        }
        return {identity:entry.identity,deviceId:entry.deviceId,token:read.secret,
          ...(create?{createToken:create.secret}:{})};
      });
    },
  };
}
