import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const MAX_ENTRIES = 250_000;
const MAX_BYTES = 128 * 1024 * 1024;
const digest = /^[a-f0-9]{64}$/;
const revisionId = /^[a-f0-9-]{36}$/;
const inside = (a,b) => {
  const p = relative(a,b);
  return !isAbsolute(p) && p !== '..' && !p.startsWith('..' + sep);
};

function validateFiles(entries) {
  if (entries.length > MAX_ENTRIES) throw new Error('Sync state exceeds the file limit.');
  const files = new Map();
  for (const item of entries) {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' ||
        !item[0] || item[0].length > 4096 || typeof item[1] !== 'string' || !digest.test(item[1]) ||
        files.has(item[0])) throw new Error('Sync state contains invalid file identities.');
    files.set(...item);
  }
  return files;
}

function inventory(snapshot) {
  if (snapshot?.complete !== true || !(snapshot.files instanceof Map)) {
    throw new Error('Both post-sync inventories must be complete.');
  }
  return validateFiles([...snapshot.files]);
}

// The app supplies an owner-only local state directory and a stable,
// authenticated NAS/share identity (never credentials or a display name).
// A leftover lock after a crash fails closed and must be investigated by the
// app before it is cleared; it never silently resets the baseline.
export async function createDesktopSyncState({ stateDirectory, syncRoot, remoteIdentity }) {
  if (typeof remoteIdentity !== 'string' || !remoteIdentity || remoteIdentity.length > 512 ||
      typeof stateDirectory !== 'string' || typeof syncRoot !== 'string' || !isAbsolute(stateDirectory) || !isAbsolute(syncRoot)) throw new Error('Configure an absolute sync root and a trusted remote identity.');
  const dir = await realpath(stateDirectory), root = await realpath(syncRoot);
  if (dir !== resolve(stateDirectory) || !(await lstat(dir)).isDirectory() ||
      !(await lstat(root)).isDirectory() || inside(root,dir) || inside(dir,root)) {
    throw new Error('Keep private sync state outside the selected sync folder.');
  }
  const statePath = join(dir,'baseline.json'), lockPath = join(dir,'baseline.lock');

  async function load() {
    let fd, existed = false;
    try {
      const before = await lstat(statePath);
      existed = true;
      if (!before.isFile()) throw new Error('Sync state must be a regular local file.');
      fd = await open(statePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const info = await fd.stat();
      if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino || info.size > MAX_BYTES) {
        throw new Error('Sync state changed or exceeded the size limit.');
      }
      const record = JSON.parse(await fd.readFile('utf8'));
      if (record.version !== 1 || record.root !== root || record.remoteIdentity !== remoteIdentity) {
        throw new Error('The saved baseline belongs to a different folder or NAS share, or uses a different version.');
      }
      if (typeof record.revision !== 'string' || !revisionId.test(record.revision) || !Array.isArray(record.files)) {
        throw new Error('Invalid saved sync state.');
      }
      return { revision:record.revision, snapshot:{complete:true,files:validateFiles(record.files)} };
    } catch (error) {
      if (!existed && error.code === 'ENOENT' && await realpath(dir) === dir) {
        return { revision:null, snapshot:{complete:true,files:new Map()} };
      }
      throw error;
    } finally { await fd?.close(); }
  }

  return {
    load,
    // Only matched files advance; pending transfers and conflicts keep their
    // old baseline. Call this after re-reading both sides following transfers.
    async commitVerified({ expectedRevision, local, remote }) {
      const left = inventory(local), right = inventory(remote);
      const lock = await open(lockPath,'wx',0o600).catch(error => {
        if (error.code === 'EEXIST') throw new Error('Sync state is locked by another run or an interrupted write.');
        throw error;
      });
      let temporary;
      try {
        const current = await load();
        if (expectedRevision !== current.revision) throw new Error('Sync baseline changed; rescan before saving.');
        const files = current.snapshot.files;
        for (const name of files.keys()) if (!left.has(name) && !right.has(name)) files.delete(name);
        for (const [name, hash] of left) if (right.get(name) === hash) files.set(name,hash);
        const revision = randomUUID();
        const entries = [...files];
        validateFiles(entries);
        const contents = JSON.stringify({version:1,root,remoteIdentity,revision,files:entries});
        if (Buffer.byteLength(contents) > MAX_BYTES) throw new Error('Sync state exceeds the size limit.');
        temporary = join(dir,'.baseline-' + revision + '.tmp');
        const output = await open(temporary,'wx',0o600);
        try {
          await output.writeFile(contents,'utf8');
          await output.sync();
        } finally { await output.close(); }
        await rename(temporary,statePath);
        temporary = null;
        return { revision, snapshot:{complete:true,files} };
      } finally {
        try { if (temporary) await unlink(temporary).catch(()=>{}); }
        finally { await lock.close(); await unlink(lockPath); }
      }
    },
  };
}
