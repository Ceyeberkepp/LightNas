import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const PURPOSE = 'photo-backup-upload-only';
const ID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const TOKEN = new RegExp('^lnphoto1\\.(' + ID + ')\\.([A-Za-z0-9_-]{43})$');
const digest = token => createHash('sha256').update(token).digest();
const validOwner = value => typeof value === 'string' && value.length > 0 && value.length <= 128;

// The caller must supply the result of redeeming an owner-approved pairing.
// Store this record apart from normal API tokens. Return the secret once, to
// the paired device only, after successfully persisting the record.
export function mintPhotoBackupDevice(pairing) {
  if (pairing?.purpose !== PURPOSE || !validOwner(pairing.owner) ||
      typeof pairing.name !== 'string' || !pairing.name.trim() ||
      pairing.name.length > 64 || /[\u0000-\u001f\u007f]/.test(pairing.name)) {
    throw new TypeError('A redeemed photo backup pairing is required.');
  }
  const id = randomUUID();
  const secret = 'lnphoto1.' + id + '.' + randomBytes(32).toString('base64url');
  return {
    secret,
    record: {
      id, owner: pairing.owner, name: pairing.name, purpose: PURPOSE,
      createdAt: new Date().toISOString(),
      revokedAt: null,
      secretHash: digest(secret).toString('hex'),
    },
  };
}

export function photoBackupDeviceInfo(record) {
  const { id, name, createdAt, revokedAt } = record;
  return { id, name, createdAt, revokedAt };
}

// Only the photo backup ingest route should call this verifier. This is not
// a filesystem session: it returns neither permissions nor an account.
export function identifyPhotoBackupUploader(records, secret) {
  if (typeof secret !== 'string' || secret.length !== 89) return null;
  const match = TOKEN.exec(secret);
  if (!match) return null;
  const record = records.find(entry => entry.id === match[1]);
  if (record?.purpose !== PURPOSE || record.revokedAt !== null || !validOwner(record.owner) ||
      typeof record.secretHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.secretHash)) return null;
  return timingSafeEqual(digest(secret), Buffer.from(record.secretHash, 'hex'))
    ? { deviceId: record.id, owner: record.owner }
    : null;
}

// The caller must obtain owner from the interactive session and persist the
// returned replacement. Never treat a device credential as owner approval.
export function revokePhotoBackupDevice(records, owner, id) {
  const record = records.find(entry => entry.id === id && entry.owner === owner && entry.purpose === PURPOSE);
  if (!validOwner(owner) || !record || record.revokedAt !== null) return null;
  return { ...record, revokedAt: new Date().toISOString() };
}
