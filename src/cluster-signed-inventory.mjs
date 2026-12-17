import {createPublicKey,verify} from 'node:crypto';
const domain = Buffer.from('lightnas:node-inventory:v1\0');
const MAX_BYTES = 1024 * 1024;
const token = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const nonce = value => typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value);

// Use the exact received bytes. The issuer must use a locally enrolled Ed25519
// key and the server must supply its own pending, one-time challenge record.
export function inventorySigningBytes(payload) {
  if (!Buffer.isBuffer(payload) || payload.length < 1 || payload.length > MAX_BYTES) {
    throw new TypeError('Invalid node inventory size.');
  }
  return Buffer.concat([domain,payload]);
}

export async function verifyNodeInventory({payload, signature, challenge, enrollment, now,
  maxAgeMs=120_000, consumeChallenge} = {}) {
  if (!Buffer.isBuffer(signature) || signature.length !== 64 || typeof consumeChallenge !== 'function' ||
    !token(enrollment?.nodeId) || !token(challenge?.nodeId) || enrollment.nodeId !== challenge.nodeId ||
    !token(challenge?.audience) || !nonce(challenge?.value) ||
    !Number.isSafeInteger(now) || now <= 0 || !Number.isSafeInteger(challenge.expiresAt) ||
    challenge.expiresAt <= now || !Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0 || maxAgeMs > 300_000) return null;
  let info;
  try {
    const key = createPublicKey(enrollment.publicKey);
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null,inventorySigningBytes(payload),key,signature)) return null;
    info = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload));
  } catch { return null; }
  if (info?.nodeId !== enrollment.nodeId || info.audience !== challenge.audience ||
      info.challenge !== challenge.value || !Number.isSafeInteger(info.observedAt) ||
      info.observedAt <= 0 || info.observedAt > now || now-info.observedAt > maxAgeMs ||
      !['vms','containers','apps'].every(kind=>Array.isArray(info[kind]) && info[kind].length <= 4096)) return null;
  // True must mean a persistent atomic first-use decision (not a peek or
  // read-then-delete). A failure is closed; no fallback to unverified data.
  try {
    if (await consumeChallenge(challenge) !== true) return null;
  } catch { return null; }
  return {nodeId:info.nodeId,observedAt:info.observedAt,vms:info.vms,containers:info.containers,apps:info.apps};
}
