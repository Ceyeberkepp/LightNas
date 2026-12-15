import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, opendir, realpath, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { portableParts } from './sync-plan.mjs';

const inside = (a,b) => {
  const p = relative(a,b);
  return !isAbsolute(p) && p !== '..' && !p.startsWith('..' + sep);
};
async function directory(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== await realpath(path) ||
      !(await lstat(path)).isDirectory()) throw new Error('Use an approved directory without symlinks.');
  return resolve(path);
}

// Local directory transport for a trusted pair, driven by a read-only plan.
// This first transport only creates missing files. Existing files require
// a future version-checked replacement API; no deletion/overwrite fallback.
export async function transferMissingDesktopFile({ localRoot, remoteRoot, row, signal }) {
  signal?.throwIfAborted();
  if (row?.action !== 'upload' && row?.action !== 'download') return { status:'not-scheduled' };
  const [expected, destinationHash] = row.action === 'upload' ? [row.local,row.remote] : [row.remote,row.local];
  if (destinationHash !== null) return { status:'replacement-not-supported' };
  const parts = portableParts(row.path);
  if (!parts || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('Invalid planned path or file identity.');
  const local = await directory(localRoot), remote = await directory(remoteRoot);
  if (inside(local,remote) || inside(remote,local)) throw new Error('Sync roots must not overlap.');
  const [source, destination] = row.action === 'upload' ? [local,remote] : [remote,local];
  const from = join(source,...parts);
  return publishMissingFile({ from, destination, parts, expected, signal });
}

async function hasAlias(parent, name, signal) {
  const key = name.normalize('NFC').toUpperCase();
  for await (const child of await opendir(parent)) {
    signal?.throwIfAborted();
    if (child.name !== name && child.name.normalize('NFC').toUpperCase() === key) return true;
  }
  return false;
}

// Shared by the local transport and the verified HTTPS transport. Never
// substitutes an overwrite for an unsupported or failed exclusive link.
export async function publishMissingFile({ from, destination, parts, expected, signal }) {
  signal?.throwIfAborted();
  if (!Array.isArray(parts) || parts.some(part => typeof part !== 'string' || part.includes('/')) ||
      !portableParts(parts.join('/')) || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error('Invalid planned path or file identity.');
  }
  destination = await directory(destination);
  if (await realpath(from) !== from || !(await lstat(from)).isFile()) throw new Error('Planned source is no longer a regular file.');
  const staging = await mkdtemp(join(destination,'.lightnas-transfer-'));
  try {
    const tempPath = join(staging,'data');
    const fd = await open(from,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await fd.stat({bigint:true});
      if (!info.isFile()) throw new Error('Planned source is no longer a regular file.');
      const hash = createHash('sha256');
      await pipeline(fd.createReadStream({autoClose:false}), new Transform({
        transform(data, _, done) { hash.update(data); done(null,data); },
      }), createWriteStream(tempPath,{flags:'wx',mode:0o600}), {signal});
      const after = await fd.stat({bigint:true});
      if (after.size !== info.size || after.mtimeNs !== info.mtimeNs || after.ctimeNs !== info.ctimeNs ||
          hash.digest('hex') !== expected) return { status:'source-changed' };
    } finally { await fd.close(); }

    const stagedHash = createHash("sha256");
    for await (const data of createReadStream(tempPath,{signal})) stagedHash.update(data);
    if (stagedHash.digest("hex") !== expected) throw new Error("Staged copy did not match the planned bytes.");

    let parent = destination;
    for (const part of parts.slice(0,-1)) {
      signal?.throwIfAborted();
      if (await hasAlias(parent,part,signal)) return { status:'destination-name-conflict' };
      const candidate = join(parent,part);
      await mkdir(candidate,{mode:0o700}).catch(error => { if (error.code !== 'EEXIST') throw error; });
      parent = await directory(candidate);
    }
    if (await hasAlias(parent,parts.at(-1),signal)) return { status:'destination-name-conflict' };
    signal?.throwIfAborted();
    try { await link(tempPath,join(parent,parts.at(-1))); }
    catch (error) {
      if (error.code === 'EEXIST') return { status:'destination-exists' };
      throw error;
    }
    return { status:'copied', sha256:expected };
  } finally { await rm(staging,{recursive:true,force:true}); }
}
