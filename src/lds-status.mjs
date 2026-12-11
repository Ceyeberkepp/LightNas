import {readFile, stat} from 'node:fs/promises';

// Report observations only. Merely seeing a volume or FUSE device never
// authorizes initialization or proves that the LDS engine is operational.
export function observedLdsMounts(mountInfo) {
  return String(mountInfo).split('\n').flatMap(line => {
    const [local, remote] = line.split(' - ');
    if (!remote) return [];
    const fields = local.split(' ');
    const [type, source] = remote.split(' ');
    if (!(type === 'fuse' || type?.startsWith('fuse.')) || fields.length < 6) return [];
    const mode = source === 'lds-snapshot' ? 'snapshot' : source === 'lds-live' ? 'live' : null;
    if (!mode) return [];
    return [{mountPoint:fields[4].replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))),
      mode, readOnly:fields[5].split(',').includes('ro')}];
  });
}

export async function ldsStatus({readMountInfo = () => readFile('/proc/self/mountinfo','utf8'),
  probeFuse = () => stat('/dev/fuse')} = {}) {
  const [mountInfo, fuse] = await Promise.allSettled([readMountInfo(), probeFuse()]);
  const mounts = mountInfo.status === 'fulfilled' ? observedLdsMounts(mountInfo.value) : [];
  return {
    fuseDevice: fuse.status === 'fulfilled' ? (fuse.value.isCharacterDevice() ? 'present' : 'not-device')
      : fuse.reason?.code === 'ENOENT' ? 'absent' : 'unknown',
    mountInventoryAvailable:mountInfo.status === 'fulfilled',
    mounts,
    management:'not-configurable',
    nativeWriteMount:mounts.some(mount => mount.mode === 'live' && !mount.readOnly) ? 'observed' : 'not-observed',
    replicationManagement:'not-integrated'
  };
}
