import { fetchDesktopNasInventory } from './nas-inventory.mjs';
import { downloadMissingDesktopFile } from './sync-download-create.mjs';
import { planDesktopSync } from './sync-plan.mjs';
import { scanDesktopFolder } from './sync-scan.mjs';
import { createDesktopSyncState } from './sync-state.mjs';

// One explicit, bounded pass. An offline or incomplete inventory fails the
// pass, not the share. This never uploads, overwrites, or deletes user files.
export async function runDesktopPullPass({ client, localRoot, stateDirectory, stagingDirectory, signal }) {
  signal?.throwIfAborted();
  const state = await createDesktopSyncState({ stateDirectory, syncRoot:localRoot, remoteIdentity:client.identity });
  const start = await state.load();
  const readBoth = () => Promise.all([
    scanDesktopFolder(localRoot,{signal}), fetchDesktopNasInventory({...client,signal}),
  ]);
  let [local,remote] = await readBoth();
  const plan = planDesktopSync({baseline:start.snapshot,local,remote});
  const next = plan.find(row => row.action === 'download' && row.local === null);
  let transfer = null;
  if (next) {
    const result = await downloadMissingDesktopFile({
      client, localRoot, stagingDirectory, row:next, size:remote.sizes.get(next.path), signal,
    });
    transfer = {path:next.path,...result};
    // Re-observe both sides. A late local edit or NAS version change must
    // not turn the planned digest into the new confirmed baseline.
    [local,remote] = await readBoth();
  }
  signal?.throwIfAborted();
  const {revision,snapshot} = await state.commitVerified({expectedRevision:start.revision,local,remote});
  return {revision,transfer,remaining:planDesktopSync({baseline:snapshot,local,remote})
    .filter(row => row.action !== 'in-sync')};
}
