import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';

const format = /^lnsync1\.([a-f0-9-]{36})\.[A-Za-z0-9_-]{43}$/;
const purpose = 'desktop-sync-read';
const lifetime = 30 * 24 * 60 * 60 * 1000;
const digest = token => createHash('sha256').update(token).digest();
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
const readable = scope => scope?.canRead === true && identifier(scope.identity) &&
  typeof scope.root === 'string' && isAbsolute(scope.root);

// This primitive is not a login endpoint. The adapter must obtain approval
// through an authenticated user session and device proof, then persist the
// record separately from general API keys before showing the device its secret.
export async function issueDesktopReadGrant({ approvedAccountId, approvedShareId, approvedDeviceId, lookupScope, now = Date.now }) {
  if (!identifier(approvedAccountId) || !identifier(approvedShareId)) throw new Error('Approved account and share required.');
  if (approvedDeviceId!==undefined && !identifier(approvedDeviceId)) throw new Error('Invalid approved device.');
  const scope = approvedDeviceId===undefined ? await lookupScope(approvedAccountId,approvedShareId)
    : await lookupScope(approvedAccountId,approvedShareId,approvedDeviceId);
  if (!readable(scope)) throw new Error('The approved account cannot read that share.');
  const id = randomUUID(), secret = 'lnsync1.' + id + '.' + randomBytes(32).toString('base64url');
  return { secret, record: {
    ...(approvedDeviceId===undefined ? {} : {deviceId:approvedDeviceId,shareRootHash:digest(scope.root).toString('hex')}),
    id, purpose, accountId:approvedAccountId, shareId:approvedShareId, shareIdentity:scope.identity,
    secretHash:digest(secret).toString('hex'), expiresAt:now() + lifetime, revoked:false,
  } };
}

// Call only from the dedicated desktop read endpoints, never general API
// authentication. Look up the current grant and share ACL for every call.
export async function authorizeDesktopRead({ secret, operation, lookupRecord, lookupScope, now = Date.now }) {
  if (operation !== 'inventory' && operation !== 'download') return null;
  const match = typeof secret === 'string' && secret.length === 88 ? format.exec(secret) : null;
  if (!match) return null;
  const entry = await lookupRecord(match[1]);
  if (entry?.id !== match[1] || entry.purpose !== purpose || entry.revoked !== false ||
      !Number.isSafeInteger(entry.expiresAt) || entry.expiresAt <= now() ||
      !identifier(entry.accountId) || !identifier(entry.shareId) ||
      (entry.deviceId!==undefined && !identifier(entry.deviceId)) ||
      typeof entry.secretHash !== 'string' || !/^[a-f0-9]{64}$/.test(entry.secretHash) ||
      !timingSafeEqual(digest(secret),Buffer.from(entry.secretHash,'hex'))) return null;
  const scope = entry.deviceId===undefined ? await lookupScope(entry.accountId,entry.shareId)
    : await lookupScope(entry.accountId,entry.shareId,entry.deviceId);
  if (!readable(scope) || scope.identity !== entry.shareIdentity ||
      (entry.deviceId!==undefined && digest(scope.root).toString('hex')!==entry.shareRootHash)) return null;
  // Internal scope only; the filesystem path is not part of a client response.
  return {identity:scope.identity,root:scope.root};
}
