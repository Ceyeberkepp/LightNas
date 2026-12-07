import {readFile, stat} from 'node:fs/promises';

// Report observations only. Merely seeing a volume or FUSE device never
// authorizes initialization or proves that the LDS engine is operational.
export function observedLdsMounts(mountInfo) {
  return String(mountInfo).split('\n').flatMap(line => {
    const [local, remote] = line.split(' - ');
    if (!remote) return [];
    const fields = local.split(' ');
    const [type, source] = remote.split(' ');
    if (!(type === 'fuse' || type.startsWith('fuse.')) || source !== 'lds-snapshot' || fields.length < 6) return [];
    return [{mountPoint:fields[4].replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))),
      readOnly:fields[5].split(',').includes('ro')}];
  });
}

export async function ldsStatus({readMountInfo = () => readFile('/proc/self/mountinfo','utf8'),
  probeFuse = () => stat('/dev/fuse')} = {}) {
  const [mountInfo, fuse] = await Promise.allSettled([readMountInfo(), probeFuse()]);
  return {
    fuseDevice: fuse.status === 'fulfilled' ? (fuse.value.isCharacterDevice() ? 'present' : 'not-device')
      : fuse.reason?.code === 'ENOENT' ? 'absent' : 'unknown',
    mountInventoryAvailable:mountInfo.status === 'fulfilled',
    mounts:mountInfo.status === 'fulfilled' ? observedLdsMounts(mountInfo.value) : [],
    management:'not-configurable',
    nativeWriteMount:'not-integrated',
    replicationManagement:'not-integrated'
  };
}
