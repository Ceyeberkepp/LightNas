import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDesktopPairingProof } from '../desktop/pairing-proof.mjs';
import { redeemDesktopPairing } from '../desktop/pairing-client.mjs';
import { runDesktopSyncPass } from '../desktop/sync-pull-pass.mjs';
import { desktopPairApprovePath } from '../src/desktop-pairing-route.mjs';
import { setup, pairCall } from '../test-support/desktop-nas-fixture.mjs';

// Exercise the Windows/macOS fixture on Linux too, so a fixture-only
// write failure cannot slip through the real Linux route lane.
for (const portable of (process.platform === 'linux' ? [false, true] : [true]))
test('two paired desktops catch up and revoke independently (' + (portable ? 'portable fixture' : 'Linux NAS') + ')', async t => {
  const nas = await setup(t, { portable });
  const session = { Origin: 'https://fixture.nas', Cookie: 'session=fixture',
    'X-CSRF-Token': 'fixture-session-proof' };
  async function pair(deviceId) {
    const proof = createDesktopPairingProof();
    const approval = await pairCall(nas, desktopPairApprovePath, {
      shareId: 'share', deviceId, challenge: proof.challenge, allowUploads: true,
    }, session);
    assert.equal(approval.status, 201);
    const client = await redeemDesktopPairing({
      origin: nas.client.origin, ca: nas.client.ca, expectedIdentity: nas.client.identity,
      expectedDeviceId: deviceId, approvalId: approval.body.id,
      verifier: proof.verifier, allowUploads: true,
    });
    const [localRoot, stateDirectory, stagingDirectory] = ['files', 'state', 'staging']
      .map(name => join(nas.dir, deviceId + '-' + name));
    await Promise.all([localRoot, stateDirectory, stagingDirectory].map(path => mkdir(path, { mode: 0o700 })));
    return { client, localRoot, stateDirectory, stagingDirectory, uploadEnabled: true };
  }
  const [a, b] = await Promise.all([pair('workstation-a'), pair('workstation-b')]);
  const expectFile = async (dir, name, contents) => assert.equal(await readFile(join(dir, name), 'utf8'), contents);
  await runDesktopSyncPass(a);
  await runDesktopSyncPass(b);
  await expectFile(a.localRoot, 'approved.txt', 'sample');
  await expectFile(b.localRoot, 'approved.txt', 'sample');

  // B is not running sync while both users work in their own folders.
  await writeFile(join(a.localRoot, 'from-a.txt'), 'added by A');
  await writeFile(join(b.localRoot, 'from-b.txt'), 'added offline by B');
  assert.equal((await runDesktopSyncPass(a)).transfers.upload?.status, 'created');
  await expectFile(nas.root, 'from-a.txt', 'added by A');
  await assert.rejects(readFile(join(b.localRoot, 'from-a.txt')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(nas.root, 'from-b.txt')), { code: 'ENOENT' });
  await runDesktopSyncPass(b);
  await expectFile(b.localRoot, 'from-a.txt', 'added by A');
  await expectFile(nas.root, 'from-b.txt', 'added offline by B');
  await runDesktopSyncPass(a);
  await expectFile(a.localRoot, 'from-b.txt', 'added offline by B');

  // Losing access on one computer must not change anyone else's pairing.
  const baseline = join(a.stateDirectory, 'baseline.json');
  const before = await readFile(baseline);
  await nas.desktopStore.revokeDeviceGrants('gus', 'workstation-a');
  await writeFile(join(a.localRoot, 'revoked-local.txt'), 'keep local');
  await writeFile(join(b.localRoot, 'still-paired.txt'), 'B still works');
  await runDesktopSyncPass(b);
  await expectFile(nas.root, 'still-paired.txt', 'B still works');
  await assert.rejects(runDesktopSyncPass(a), { status: 403 });
  await assert.rejects(readFile(join(a.localRoot, 'still-paired.txt')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(nas.root, 'revoked-local.txt')), { code: 'ENOENT' });
  await expectFile(a.localRoot, 'revoked-local.txt', 'keep local');
  assert.deepEqual(await readFile(baseline), before);
});
