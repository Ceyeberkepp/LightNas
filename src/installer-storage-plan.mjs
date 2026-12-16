import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { planVolume } from './storage-agent/volumes.js';

const MAX_PLAN_BYTES = 64 * 1024;
const path = '/etc/lightnas/data-pool-plan.json';

// The source path is fixed; the opener is injectable for read-only qualification.
export async function readInstallerStoragePlan(openPlan = open) {
  let fd;
  try {
    fd = await openPlan(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await fd.stat();
    if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o037) !== 0 ||
        stat.size <= 0 || stat.size > MAX_PLAN_BYTES) return null;
    const buffer = Buffer.alloc(MAX_PLAN_BYTES + 1);
    const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size) return null;
    const after = await fd.stat();
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.uid !== stat.uid ||
        after.mode !== stat.mode || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs ||
        after.ctimeMs !== stat.ctimeMs) return null;
    return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
  } catch {
    return null;
  } finally {
    await fd?.close();
  }
}

const stableId = drive => typeof drive.wwn === 'string' && drive.wwn ? 'wwn:' + drive.wwn :
  typeof drive.serial === 'string' && drive.serial ? 'serial:' + drive.serial : '';

export function reviewInstallerStoragePlan(saved, hardware) {
  if (!saved || saved.filesystem !== 'btrfs' ||
      !Array.isArray(saved.drives) || saved.drives.length < 1 || saved.drives.length > 16 ||
      saved.drives.some(drive => !drive || typeof drive !== 'object')) return { status: 'absent' };
  if (hardware.initializationEnabled !== true || hardware.environment?.rawDiskAccess !== true)
    return { status: 'disabled' };
  const ids = [];
  for (const drive of saved.drives) {
    const key = stableId(drive);
    if (!key) return { status: 'changed' };
    // Do not match installer /dev names after reboot: enumeration may change.
    const matches = hardware.disks.filter(candidate => stableId(candidate) === key);
    if (matches.length !== 1 || matches[0].size !== drive.size) return { status: 'changed' };
    ids.push(matches[0].id);
  }
  const type = ids.length === 1 ? 'filesystem.create' : 'pool.create';
  const profile = ids.length === 1 ? 'single' : saved.profile;
  const label = Array.from({length: 100}, (_, i) => i === 0 ? 'DataPool' : 'DataPool' + (i + 1))
    .find(candidate => !hardware.filesystems.some(fs => fs.label === candidate));
  if (!label) return { status: 'changed' };
  try {
    // Re-run the real storage policy; merely returning this suggestion never
    // creates an agent job, authorizes formatting, or applies the operation.
    const impact = planVolume({ type, filesystem: 'btrfs', label, profile, diskIds: ids }, hardware);
    return { status: 'ready', proposal: { type, filesystem: 'btrfs', label, profile, diskIds: ids },
      estimatedBytes: impact.layout.capacityEstimateBytes, redundant: impact.layout.redundant };
  } catch {
    return { status: 'changed' };
  }
}
