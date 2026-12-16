import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const MAX_ENTRIES = 250_000;
const unchanged = (a, b) => a.dev === b.dev && a.ino === b.ino &&
  a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode;
const stat = path => lstat(path, { bigint:true });
const limit = message => Object.assign(new Error(message),{code:'SYNC_SCAN_LIMIT'});
const changed = () => Object.assign(new Error('Sync folder changed during the scan; retry from a fresh inventory.'), { code:'SYNC_SCAN_CHANGED' });

export async function fingerprintDesktopRoot(path) {
  const invalid=()=>Object.assign(new Error('The selected folder has moved or changed.'),{code:'SYNC_ROOT_CHANGED'});
  try {
    if (typeof path!=='string' || !isAbsolute(path) || await realpath(path)!==path) throw invalid();
    const info=await stat(path);
    if (!info.isDirectory() || info.ino===0n) throw invalid();
    return [info.dev,info.ino,info.birthtimeNs].join(':');
  } catch { throw invalid(); }
}

// No partial inventory is returned. The caller owns selecting and authorizing
// the sync root. A scan doesn't replace checking preconditions at commit time.
export async function scanDesktopFolder(root, { signal, maxEntries = MAX_ENTRIES, maxBytes = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > MAX_ENTRIES ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('Invalid sync inventory limits.');
  signal?.throwIfAborted();
  if (typeof root !== 'string' || !isAbsolute(root)) throw new Error('Select a trusted absolute sync folder.');
  const directory = await realpath(root);
  if (directory !== resolve(root)) throw new Error('Choose a sync folder without symlink ancestors.');
  const files = new Map();
  const sizes = new Map();
  const directories = new Set();
  const observed = new Map();
  let entries = 0, scannedBytes = 0n;

  async function walk(folder, relative, depth) {
    signal?.throwIfAborted();
    if (depth > 64) throw limit('Sync folder nesting exceeds the supported limit.');
    const initial = await stat(folder);
    if (!initial.isDirectory() || await realpath(folder) !== folder) {
      throw new Error('The sync folder contains an unsupported directory link.');
    }
    observed.set(folder, initial);
    for await (const entry of await opendir(folder)) {
      signal?.throwIfAborted();
      if (++entries > maxEntries) throw limit('Sync folder has too many entries for one inventory.');
      const child = join(folder, entry.name);
      const key = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        directories.add(key);
        await walk(child, key, depth + 1);
        continue;
      }
      const before = await stat(child);
      if (!before.isFile() || !entry.isFile() || await realpath(child) !== child) {
        throw new Error('Sync inventory contains a link or special entry; nothing was reconciled.');
      }
      const fd = await open(child, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const opened = await fd.stat({ bigint:true });
        if (!unchanged(before, opened)) throw changed();
        if (scannedBytes + opened.size > BigInt(maxBytes)) throw limit('Sync inventory exceeds its byte budget.');
        const hash = createHash('sha256');
        let streamed = 0n;
        for await (const data of fd.createReadStream({autoClose:false, signal})) {
          streamed += BigInt(data.length);
          if (streamed > opened.size) throw changed();
          hash.update(data);
        }
        if (streamed !== opened.size) throw changed();
        scannedBytes += streamed;
        sizes.set(key, Number(streamed));
        if (!unchanged(before, await fd.stat({ bigint:true }))) throw changed();
        observed.set(child, before);
        files.set(key, hash.digest('hex'));
      } finally { await fd.close(); }
    }
  }

  await walk(directory, '', 0);
  for (const [path, before] of observed) {
    signal?.throwIfAborted();
    if (!unchanged(before, await stat(path))) throw changed();
  }
  return { complete:true, files, sizes, directories };
}
