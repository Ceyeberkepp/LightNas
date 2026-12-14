import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createMobilePhotoPairing } from '../src/mobile-photo-pairing.mjs';
import {
  mintPhotoBackupDevice, identifyPhotoBackupUploader, revokePhotoBackupDevice, photoBackupDeviceInfo,
} from '../src/mobile-photo-device.mjs';

function pair(owner, name = 'Phone') {
  const pairing = createMobilePhotoPairing();
  const proof = randomBytes(32);
  const approved = pairing.approve(owner, { name, challenge: createHash('sha256').update(proof).digest('hex') });
  return mintPhotoBackupDevice(pairing.redeem(approved.id, proof.toString('base64url')));
}

test('an approved phone receives a one-time secret; records keep only its digest', () => {
  const { record, secret } = pair('gus');
  const persisted = JSON.stringify([record]);
  assert.ok(!persisted.includes(secret));
  assert.deepEqual(identifyPhotoBackupUploader(JSON.parse(persisted), secret), { deviceId: record.id, owner: 'gus' });
  assert.deepEqual(Object.keys(photoBackupDeviceInfo(record)).sort(), ['createdAt', 'id', 'name', 'revokedAt']);
  assert.throws(() => mintPhotoBackupDevice({ owner: 'gus', name: 'Phone', purpose: 'general-api' }), TypeError);
});

test('wrong token, digest, scope or device cannot authenticate for photo ingest', () => {
  const a = pair('gus', 'Android'), b = pair('gus', 'iPhone');
  assert.equal(identifyPhotoBackupUploader([a.record], b.secret), null);
  assert.equal(identifyPhotoBackupUploader([a.record], a.secret.slice(0,-1) + (a.secret.endsWith('A') ? 'B' : 'A')), null);
  assert.equal(identifyPhotoBackupUploader([a.record], a.record.secretHash), null);
  assert.equal(identifyPhotoBackupUploader([{...a.record, purpose:'general-api'}], a.secret), null);
  assert.equal(identifyPhotoBackupUploader([{...a.record, secretHash:'invalid'}], a.secret), null);
});

test('only the owner can revoke a phone and revoking one does not unpair another', () => {
  const a = pair('gus', 'Android'), b = pair('gus', 'iPhone');
  assert.equal(revokePhotoBackupDevice([a.record], 'someone else', a.record.id), null);
  const revoked = revokePhotoBackupDevice([a.record, b.record], 'gus', a.record.id);
  assert.ok(revoked.revokedAt);
  assert.equal(identifyPhotoBackupUploader([revoked, b.record], a.secret), null);
  assert.ok(identifyPhotoBackupUploader([revoked, b.record], b.secret));
  assert.equal(revokePhotoBackupDevice([revoked], 'gus', a.record.id), null);
});
