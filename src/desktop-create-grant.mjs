import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';

const purpose = 'desktop-sync-create';
const lifetimeMs = 30 * 24 * 60 * 60 * 1000;
const tokenPattern = /^lncreate1\.([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.[A-Za-z0-9_-]{43}$/;
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
const hash = text => createHash('sha256').update(text).digest();
const rootHash = root => hash(root).toString('hex');
const writable = scope => scope?.canRead === true && scope.canCreate === true &&
  identifier(scope.identity) && typeof scope.root === 'string' &&
  isAbsolute(scope.root) && resolve(scope.root) === scope.root;

// Internal capability, not an enrollment route. The caller must verify the
// account, the device pairing and explicit create permission before issuance.
export async function issueDesktopCreateGrant({
  approvedAccountId, approvedShareId, approvedDeviceId, lookupScope, now = Date.now,
}) {
  if (![approvedAccountId,approvedShareId,approvedDeviceId].every(identifier)) {
    throw new Error('Approved account, share and device are required.');
  }
  const scope = await lookupScope(approvedAccountId,approvedShareId,approvedDeviceId);
  if (!writable(scope)) throw new Error('The approved device cannot create files in that share.');
  const id = randomUUID();
  const secret = 'lncreate1.' + id + '.' + randomBytes(32).toString('base64url');
  return {secret,record:{
    id,purpose,accountId:approvedAccountId,shareId:approvedShareId,deviceId:approvedDeviceId,
    shareIdentity:scope.identity,shareRootHash:rootHash(scope.root),secretHash:hash(secret).toString('hex'),
    expiresAt:now()+lifetimeMs,revoked:false,
  }};
}

// This token is not accepted in read routes or as a general API key. Check
// the live device/share scope on each call, and again before publishing.
export async function authorizeDesktopCreate({
  secret, operation, lookupRecord, lookupScope, now = Date.now,
}) {
  if (operation !== 'create-file' || typeof secret !== 'string' || secret.length !== 90) return null;
  const match = tokenPattern.exec(secret);
  if (!match) return null;
  const entry = await lookupRecord(match[1]);
  if (entry?.id !== match[1] || entry.purpose !== purpose || entry.revoked !== false ||
      !Number.isSafeInteger(entry.expiresAt) || entry.expiresAt <= now() ||
      ![entry.accountId,entry.shareId,entry.deviceId].every(identifier) ||
      typeof entry.secretHash !== 'string' || !/^[a-f0-9]{64}$/.test(entry.secretHash) ||
      !timingSafeEqual(hash(secret),Buffer.from(entry.secretHash,'hex'))) return null;
  const scope = await lookupScope(entry.accountId,entry.shareId,entry.deviceId);
  if (!writable(scope) || scope.identity !== entry.shareIdentity || rootHash(scope.root) !== entry.shareRootHash) return null;
  return {identity:scope.identity,root:scope.root};
}
