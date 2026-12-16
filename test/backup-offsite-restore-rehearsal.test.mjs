import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rehearseOffsiteRestore } from '../src/storage-agent/offsite-restore-rehearsal.js';
import { replicate } from '../src/storage-agent/protection.js';

const plan = () => ({
  state: 'preview-only', restoreExecuted: false,
  source: { snapshot: 'peer/backup/copy@point', guid: '2134', recoveryBinding: 'a'.repeat(64) },
  destination: { name: 'tank/recovery/new-copy', parent: 'tank/recovery', parentGuid: '1029', existing: false, mode: 'new-unmounted-dataset' },
});
const expected = { dataset: 'tank/recovery/new-copy', parentGuid: '1029', snapshot: 'tank/recovery/new-copy@point',
  snapshotGuid: '2134', mounted: false, receiveResumeToken: null };
const node = script => ({ bin: process.execPath, args: ['-e', script] });

test('rehearses the existing full transport pipe with disposable bytes and verifies received identity afterward', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lightnas-offsite-rehearsal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, 'received.fixture');
  const result = await rehearseOffsiteRestore(plan(), {
    confirmed: true,
    refreshPreview: async () => ({ ...plan(), source: { ...plan().source, checkedAt: new Date().toISOString() } }),
    transferFixture: async point => {
      assert.ok(Object.isFrozen(point));
      assert.equal(point.dataset, expected.dataset);
      await replicate([
        node("process.stdout.write('disposable offsite test payload')"),
        node(`const f=require('node:fs');process.stdin.pipe(f.createWriteStream(${JSON.stringify(output)},{flags:'wx'}))`),
      ], 5000);
    },
    inspectFixture: async () => {
      assert.equal(await readFile(output, 'utf8'), 'disposable offsite test payload');
      return expected;
    },
  });
  assert.deepEqual(result, { state: 'rehearsal-passed', expectedSnapshot: expected.snapshot, snapshotGuid: '2134', restoreExecuted: false });
});

test('confirmation and unchanged profile, snapshot and empty destination are required before any transfer', async () => {
  const transferFixture = () => assert.fail('No transfer before exact recheck');
  const inspectFixture = () => assert.fail('No received fixture to inspect');
  const opts = { confirmed: true, refreshPreview: async () => plan(), transferFixture, inspectFixture };
  assert.equal((await rehearseOffsiteRestore(plan(), { ...opts, confirmed: false })).reason, 'confirmation-required');
  const unsafeName = plan();unsafeName.destination.name = 'tank/recovery/subdir/escape';
  assert.equal((await rehearseOffsiteRestore(unsafeName, opts)).reason, 'invalid-preview');
  for (const update of [
    p => { p.source.recoveryBinding = 'b'.repeat(64); },
    p => { p.source.guid = '2135'; },
    p => { p.destination.parentGuid = '9999'; },
    p => { p.destination.existing = true; },
  ]) {
    const changed = plan();update(changed);
    assert.equal((await rehearseOffsiteRestore(plan(), { ...opts, refreshPreview: async () => changed })).reason, 'recovery-point-or-destination-changed');
  }
});

test('a failed process, unfinished receive, changed snapshot, or mounted dataset is never reported recovered', async () => {
  const opts = { confirmed: true, refreshPreview: async () => plan(), transferFixture: async () => {} };
  const failed = await rehearseOffsiteRestore(plan(), { ...opts,
    transferFixture: () => replicate([node('process.exit(5)'),node("process.stdin.resume()")], 5000),
    inspectFixture: () => assert.fail('A failed transfer cannot become verified'),
  });
  assert.equal(failed.state, 'rehearsal-failed');
  for (const received of [
    { ...expected, receiveResumeToken: 'unfinished' },
    { ...expected, snapshotGuid: '99999' },
    { ...expected, parentGuid: '99999' },
    { ...expected, mounted: true },
    { ...expected, snapshot: 'tank/recovery/new-copy@different' },
  ]) {
    assert.equal((await rehearseOffsiteRestore(plan(), { ...opts, inspectFixture: async () => received })).reason, 'fixture-receive-not-verified');
  }
});
