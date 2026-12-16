import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, normalize, relative, sep } from 'node:path';

const keys = ['version', 'root', 'storeRoot', 'rehearsalRoot', 'sourceId', 'producerPublicKey'];
const pathOkay = path => typeof path === 'string' && isAbsolute(path) && path !== '/' &&
  normalize(path) === path && !path.endsWith('/') && !path.includes('\0');
const includes = (root, path) => {
  const suffix = relative(root, path);
  return suffix === '' || (suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix));
};
const trusted = info => info.isFile() && info.uid === process.getuid() &&
  (info.mode & 0o077) === 0 && info.nlink === 1 && info.size > 0 && info.size <= 4096;
const same = (a, b) => ['ino', 'dev', 'size', 'mtimeNs', 'ctimeNs', 'nlink', 'mode', 'uid'].every(k => a[k] === b[k]);

export async function readExternalBackupOperatorConfig(path) {
  let pin, file;
  try {
    if (process.platform !== 'linux' || !pathOkay(path)) throw new Error();
    pin = await open(path, (constants.O_PATH ?? 0o10000000) | constants.O_NOFOLLOW);
    if (!trusted(await pin.stat())) throw new Error();
    file = await open(`/proc/self/fd/${pin.fd}`, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await pin.stat({ bigint: true });
    if (!same(info, await file.stat({ bigint: true })) || !trusted(await file.stat())) throw new Error();
    const data = Buffer.alloc(4097);
    let size = 0;
    while (size < data.length) {
      const { bytesRead } = await file.read(data, size, data.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (BigInt(size) !== info.size || !same(info, await file.stat({ bigint: true }))) throw new Error();
    const conf = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, size)));
    if (!conf || !keys.every(key => Object.hasOwn(conf,key)) ||
        Object.keys(conf).some(key=>!keys.includes(key) && key!=='exportRoot') || conf.version!==1) throw new Error();
    const paths = [conf.root,conf.storeRoot,conf.rehearsalRoot,
      ...(Object.hasOwn(conf,'exportRoot')?[conf.exportRoot]:[])];
    if (!paths.every(pathOkay)) throw new Error();
    if (paths.some((a, i) => paths.some((b, j) => i !== j && includes(a, b)))) throw new Error();
    // The service user and operator must also control the configuration path's ancestors.
    const { version, ...config } = conf;
    return config;
  } catch {
    throw new Error('Use a private version-1 operator config with separate roots.');
  } finally {
    await Promise.allSettled([file, pin].filter(Boolean).map(fd => fd.close()));
  }
}

