import {randomBytes} from 'node:crypto';
import {mkdir, lstat, open, readFile, unlink, link} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';

const token = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const nonce = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const timestamp = value => Number.isSafeInteger(value) && value > 0;

// The service owns this directory and its parent. Use a local filesystem with
// atomic link/unlink and directory fsync, not a shared or UNC filesystem.
export async function openInventoryChallenges(directory, {clock=Date.now}={}) {
  if (!isAbsolute(directory)) throw new TypeError('Challenge storage needs an absolute directory.');
  await mkdir(directory,{mode:0o700});
  return openExistingInventoryChallenges(directory,{clock});
}

export async function openExistingInventoryChallenges(directory, {clock=Date.now}={}) {
  if (!isAbsolute(directory)) throw new TypeError('Challenge storage needs an absolute directory.');
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 ||
      (typeof process.geteuid === 'function' && stat.uid !== process.geteuid())) {
    throw new Error('Challenge storage must be a private service-owned directory.');
  }
  const entry = value => join(directory,`challenge-${value}.json`);
  async function syncDirectory() {
    const handle = await open(directory,'r');
    try { await handle.sync(); } finally { await handle.close(); }
  }
  async function lookup(value) {
    if (!nonce(value)) return null;
    try {
      const record = JSON.parse(await readFile(entry(value),'utf8'));
      const now = clock();
      if (record?.value !== value || !token(record.nodeId) || !token(record.audience) ||
          !timestamp(now) || !timestamp(record.expiresAt) || record.expiresAt <= now) return null;
      return record;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  return {
    async issue({nodeId,audience,ttlMs=60_000}) {
      const now = clock();
      if (!token(nodeId) || !token(audience) || !timestamp(now) || !Number.isSafeInteger(ttlMs) ||
          ttlMs <= 0 || ttlMs > 120_000 || !timestamp(now+ttlMs)) throw new TypeError('Invalid challenge scope or lifetime.');
      const value = randomBytes(32).toString('base64url');
      const record = {nodeId,audience,value,expiresAt:now+ttlMs};
      const staging = join(directory,`.new-${value}`);
      const handle = await open(staging,'wx',0o600);
      try {
        try {
          await handle.writeFile(JSON.stringify(record),'utf8');
          await handle.sync();
        } finally { await handle.close(); }
        await link(staging,entry(value));
      } finally { await unlink(staging); }
      await syncDirectory();
      return record;
    },
    lookup,
    async consume(claim) {
      const current = await lookup(claim?.value);
      if (!current || current.nodeId !== claim.nodeId || current.audience !== claim.audience ||
          current.expiresAt !== claim.expiresAt || current.expiresAt <= clock()) return false;
      try { await unlink(entry(current.value)); }
      catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
      await syncDirectory();
      return true;
    },
  };
}
