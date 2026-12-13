import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeS3BackupFlow, nativeS3BackupVisible } from '../public/s3-backup-ui.js';

const approvalId = '67ace829-28f2-48a7-ac3d-efc57e5f2229';
const pointId = 'ab1d34d0-de47-4b40-9d70-161901be9c6f';
const path = 'files/test.txt';
const destination = { endpoint: 'https://s3.fixture.invalid', bucket: 'test-bucket', prefix: 'appliance/backup', region: 'fixture-1' };
const preview = { approvalId, operation: 'native-s3.backup-file', path, destination, size: 12, expiresAt: '2026-12-13T03:30:00Z' };

function fixture({ selected = path, accept = true, response = preview, active = () => true, run = { recoveryPointId: pointId } } = {}) {
  const calls = [], reviews = [], completed = [];
  const open = createNativeS3BackupFlow({
    active, selectSource: async () => selected,
    request: async (url, data) => {
      calls.push([url, data]);
      return url.endsWith('/preview') ? response : run;
    },
    reviewBackup: async review => { reviews.push(review); return typeof accept === 'function' ? accept() : accept; },
    showComplete: async result => completed.push(result),
  });
  return { open, calls, reviews, completed };
}

test('the Backups button is shown only to administrators when enabled by the host', () => {
  assert.equal(nativeS3BackupVisible({ role: 'administrator', nativeS3FileJobs: true }), true);
  assert.equal(nativeS3BackupVisible({ role: 'administrator' }), false);
  assert.equal(nativeS3BackupVisible({ role: 'user', nativeS3FileJobs: true }), false);
  assert.equal(nativeS3BackupVisible(null), false);
});

test('shows the exact source and destination and sends only the selected path and confirmed approval', async () => {
  const f = fixture({ response: { ...preview, unrelated: 'not a form value', destination: { ...destination, secret: 'never copy' } } });
  await f.open();
  assert.deepEqual(f.reviews, [{ path, size: 12, expiresAt: preview.expiresAt, destination }]);
  assert.deepEqual(f.calls, [['/api/backups/s3/preview', { path }], ['/api/backups/s3/run', { approvalId, confirmed: true }]]);
  assert.deepEqual(f.completed, [{ recoveryPointId: pointId }]);
});

test('cancel, window changes, and malformed previews never issue a run', async () => {
  const chooseCancel = fixture({ selected: '' });
  const reviewCancel = fixture({ accept: false });
  let active = true;
  const switched = fixture({ active: () => active, accept: () => { active = false; return true; } });
  const misbound = fixture({ response: { ...preview, path: 'different' } });
  await chooseCancel.open();
  await reviewCancel.open();
  await switched.open();
  await assert.rejects(misbound.open(), /preview could not be verified/);
  assert.equal(chooseCancel.calls.length, 0);
  for (const f of [reviewCancel, switched, misbound]) {
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.completed, []);
  }
});

test('a second click during review does not rerun the flow, and failure is not shown as success', async () => {
  let finish;
  const f = fixture({ accept: () => new Promise(resolve => { finish = resolve; }), run: {} });
  const first = f.open();
  await new Promise(resolve => setImmediate(resolve));
  await f.open();
  assert.equal(f.reviews.length, 1);
  finish(true);
  await assert.rejects(first, /no verified recovery point/);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.completed, []);
});
