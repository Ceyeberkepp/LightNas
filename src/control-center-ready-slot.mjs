import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { prepareVerifiedSourceTree } from './control-center-release-preparation.mjs';
import { withStagedControlCenterPackage } from './control-center-package-stage.mjs';

const expectedHash = /^[a-f0-9]{64}$/;
const isPrivate = stat => stat.uid === process.getuid() && (stat.mode & 0o777) === 0o700;

async function releaseRoot(root) {
  if (typeof root !== 'string' || !isAbsolute(root) || root !== await realpath(root)) {
    throw new Error('Use the configured private update staging directory.');
  }
  const info = await lstat(root);
  if (!info.isDirectory() || !isPrivate(info)) throw new Error('The update staging directory must be private.');
  return root;
}

async function syncDirectory(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function syncTree(path) {
  const entries = await readdir(path,{withFileTypes:true});
  for (const entry of entries) {
    const fullPath = join(path, entry.name);
    if (entry.isDirectory()) await syncTree(fullPath);
    else {
      if (!entry.isFile()) throw new Error('Unexpected object in prepared source tree.');
      const handle = await open(fullPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try { await handle.sync(); } finally { await handle.close(); }
    }
  }
  await syncDirectory(path);
}

// Persist a verified candidate, not an active release. Only call with a fixed,
// installer-managed private root and the exact authorized release coordinates.
export async function stageControlCenterReleaseSlot(options, configuredRoot) {
  const root = await releaseRoot(configuredRoot);
  return withStagedControlCenterPackage(options, async artifact => {
    const slot = join(root, artifact.tier + "-" + artifact.sha256);
    try { await mkdir(slot,{mode:0o700}); }
    catch (error) {
      if (error?.code === 'EEXIST') throw new Error('This release already has a staged or incomplete slot.');
      throw error;
    }
    let ready = false;
    try {
      await syncDirectory(root);
      const source = join(slot,'source');
      await mkdir(source,{mode:0o700});
      await prepareVerifiedSourceTree(artifact, source);
      await syncTree(source);
      const record = {
        format:1, version:artifact.version, tier:artifact.tier,
        sha256:artifact.sha256, size:artifact.size,
      };
      const pending = join(slot,'.ready');
      const file = await open(pending,'wx',0o600);
      try { await file.writeFile(JSON.stringify(record)+'\n'); await file.sync(); }
      finally { await file.close(); }
      await rename(pending,join(slot,'ready.json'));
      await syncDirectory(slot);
      ready = true;
      return record;
    } finally {
      // Clean only the unique incomplete slot created by this invocation.
      // A process crash may leave it behind, but never makes it selectable.
      if (!ready) { await rm(slot,{recursive:true,force:true}); await syncDirectory(root); }
    }
  });
}

// Read a status record, not authorization to run it. Production activation
// must independently recheck the current entitlement and release identity.
export async function readControlCenterReleaseSlot(configuredRoot, tier, digest) {
  if (tier !== 'community' && tier !== 'enterprise') throw new Error('Expected an update edition.');
  if (typeof digest !== 'string' || !expectedHash.test(digest)) throw new Error('Expected a signed release digest.');
  const root = await releaseRoot(configuredRoot);
  const slot = join(root,tier + '-' + digest);
  try {
    const info = await lstat(slot);
    if (!info.isDirectory() || !isPrivate(info)) return null;
    const path = join(slot,'ready.json');
    const handle = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const state = await handle.stat();
      if (!state.isFile() || state.size > 1024 || state.uid !== process.getuid() || (state.mode & 0o777) !== 0o600) return null;
      const data = Buffer.alloc(1025);
      const {bytesRead} = await handle.read(data,0,data.length,0);
      if (bytesRead !== state.size) return null;
      const record = JSON.parse(data.subarray(0,bytesRead).toString('utf8'));
      const source = await lstat(join(slot,'source'));
      if (!source.isDirectory() || !isPrivate(source) ||
          !record || typeof record !== 'object' || record.format !== 1 || record.sha256 !== digest ||
          record.tier !== tier || typeof record.version !== 'string' || !/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(record.version) ||
          !Number.isSafeInteger(record.size) || record.size <= 0) return null;
      return {format:1,version:record.version,tier:record.tier,sha256:digest,size:record.size};
    } finally { await handle.close(); }
  } catch (error) {
    if (['ENOENT','ENOTDIR','ELOOP'].includes(error.code) || error instanceof SyntaxError) return null;
    throw error;
  }
}
