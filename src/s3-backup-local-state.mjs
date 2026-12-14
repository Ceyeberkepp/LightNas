import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open, unlink } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';

export function assertPrivateBackupRoot(root) {
  if (process.platform !== 'linux' || typeof root !== 'string' || !isAbsolute(root) ||
      root === '/' || normalize(root) !== root || root.endsWith('/')) {
    throw new TypeError('A configured private Linux backup directory is required.');
  }
}

export function assertBackupOutputName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(name) ||
      name.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new TypeError('A safe single backup output name is required.');
  }
}

export async function withPrivateBackupDirectory(root, task) {
  assertPrivateBackupRoot(root);
  const directory = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const stat = await directory.stat();
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
      throw new Error('The backup directory must be private and owned by the service.');
    }
    return await task('/proc/self/fd/' + directory.fd, directory);
  } finally {
    await directory.close();
  }
}

export function publishNewBackupFile(dir, directory, name, bytes) {
  return publishNewBackupStream(dir, directory, name, handle => handle.writeFile(bytes));
}

// Do not publish until the producer finishes all integrity checks.
export async function publishNewBackupStream(dir, directory, name, write, beforePublish) {
  assertBackupOutputName(name);
  const temporary = join(dir, '.' + randomUUID() + '.tmp');
  const handle = await open(temporary, 'wx', 0o600);
  let result;
  try {
    try {
      result = await write(handle);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (beforePublish) beforePublish();
    // Same-directory link is atomic and cannot replace a file or symlink.
    await link(temporary, join(dir, name));
  } finally {
    await unlink(temporary);
  }
  await directory.sync();
  return result;
}
