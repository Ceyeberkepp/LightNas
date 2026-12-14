import assert from 'node:assert/strict';
import test from 'node:test';
import { ProtectionAdapter } from '../src/storage-agent/protection.js';
import { storageAgentRoute } from '../src/storage-agent-client.mjs';

const source = 'tank/live';
const target = 'peer/backups';
const parent = 'tank/recovery';
const task = { id: 'BackupTask', kind: 'replication', source, target };
const snapshot = 'peer/backups/lightnas-BackupTask-100@lightnas-BackupTask-100';
const evidence = { state: 'snapshot-verified', recoveryBinding: 'a'.repeat(64), checkedAt: '2026-12-13T03:00:00.000Z', evidence: { remoteSnapshot: snapshot, guid: '2468' } };
const parentRow = (guid = 1234) => parent + '\t' + guid + '\tfilesystem\n';

function fixture({ reports = [parentRow()], restoreRoot = parent, remote = evidence, afterLocalRead } = {}) {
  const calls = [];
  let reads = 0;
  let tasks = [{ ...task }];
  const adapter = new ProtectionAdapter({ restoreRoot, run: async (bin, args) => {
    calls.push([bin, args]);
    assert.equal(bin, '/usr/sbin/zfs');
    assert.deepEqual(args, ['list', '-H', '-p', '-d', '1', '-t', 'filesystem,volume', '-o', 'name,guid,type', restoreRoot]);
    const report = reports[Math.min(reads++, reports.length - 1)];
    if (reads === 2) await afterLocalRead?.({ removeTask: () => { tasks = []; }, adapter });
    return { ok: true, stdout: report };
  } });
  adapter.registry = async () => ({ tasks, replicationProfiles: [] });
  adapter.checkOffsiteRecovery = async id => {
    calls.push(['remote-read-only', id]);
    return typeof remote === 'function' ? remote(() => { tasks = []; }) : remote;
  };
  adapter.offsiteRecoveryIdentity = async () => tasks[0] ? ({ task: tasks[0], binding: evidence.recoveryBinding }) : null;
  return { adapter, calls };
}

test('plans only a new unmounted restore under the configured parent and sends no restore command', async () => {
  const { adapter, calls } = fixture();
  const preview = await adapter.previewOffsiteRestore(task.id, 'archive-copy');
  assert.deepEqual(preview, { state: 'preview-only', source: { snapshot, guid: '2468', checkedAt: evidence.checkedAt, recoveryBinding: evidence.recoveryBinding },
    destination: { name: 'tank/recovery/archive-copy', parent, parentGuid: '1234', existing: false, mode: 'new-unmounted-dataset' }, restoreExecuted: false });
  assert.deepEqual(calls.map(([name]) => name), ['/usr/sbin/zfs', 'remote-read-only', '/usr/sbin/zfs']);
  assert.equal(storageAgentRoute('/api/storage/agent/protection/offsite-restore-preview', 'POST'), true);
  assert.equal(storageAgentRoute('/api/storage/agent/protection/offsite-restore-preview', 'GET'), false);
});

test('rejects existing, invalid and overlapping targets before contacting the offsite appliance', async () => {
  const existing = fixture({ reports: [parentRow() + parent + '/archive-copy\t2345\tvolume\n'] });
  assert.deepEqual(await existing.adapter.previewOffsiteRestore(task.id, 'archive-copy'), { state: 'destination-exists' });
  assert.equal(existing.calls.length, 1);
  await assert.rejects(existing.adapter.previewOffsiteRestore(task.id, '../escape'), /new name/);
  const overlap = fixture({ restoreRoot: source + '/restore' });
  assert.deepEqual(await overlap.adapter.previewOffsiteRestore(task.id, 'archive-copy'), { state: 'overlap' });
  assert.equal(overlap.calls.length, 0);
  const disabled = fixture({ restoreRoot: '' });
  assert.deepEqual(await disabled.adapter.previewOffsiteRestore(task.id, 'archive-copy'), { state: 'not-configured' });
});

test('fails closed if the remote cannot be verified, local data changed, or the inventory is inconsistent', async () => {
  const remote = fixture({ remote: { state: 'snapshot-mismatch' } });
  assert.deepEqual(await remote.adapter.previewOffsiteRestore(task.id, 'new'), { state: 'remote-not-verified', remoteState: 'snapshot-mismatch' });
  const replaced = fixture({ reports: [parentRow(1), parentRow(2)] });
  assert.deepEqual(await replaced.adapter.previewOffsiteRestore(task.id, 'new'), { state: 'changed' });
  const concurrent = fixture({ reports: [parentRow(), parentRow() + parent + '/new\t2345\tfilesystem\n'] });
  assert.deepEqual(await concurrent.adapter.previewOffsiteRestore(task.id, 'new'), { state: 'destination-exists' });
  const changedTask = fixture({ remote: remove => { remove(); return evidence; } });
  assert.deepEqual(await changedTask.adapter.previewOffsiteRestore(task.id, 'new'), { state: 'changed' });
  const malformed = fixture({ reports: [parentRow() + 'unexpected/dataset\t100\tfilesystem\n'] });
  assert.deepEqual(await malformed.adapter.previewOffsiteRestore(task.id, 'new'), { state: 'local-unavailable' });
});

test('a recovery receipt rotation or task change during final local inventory invalidates preview', async () => {
  const rotation = fixture({ afterLocalRead: ({ adapter }) => {
    adapter.offsiteRecoveryIdentity = async () => ({ task, binding: 'b'.repeat(64) });
  } });
  assert.deepEqual(await rotation.adapter.previewOffsiteRestore(task.id, 'fresh'), { state: 'changed' });
  const removed = fixture({ afterLocalRead: ({ removeTask }) => removeTask() });
  assert.deepEqual(await removed.adapter.previewOffsiteRestore(task.id, 'fresh'), { state: 'changed' });
});
