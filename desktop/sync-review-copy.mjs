import { lstat,realpath } from 'node:fs/promises';
import { isAbsolute,relative,sep } from 'node:path';
import { withVerifiedNasDownload } from './nas-download.mjs';
import { fetchDesktopNasInventory } from './nas-inventory.mjs';
import { publishMissingFile } from './sync-create.mjs';
import { planDesktopSync,portableParts } from './sync-plan.mjs';
import { scanDesktopFolder } from './sync-scan.mjs';
import { createDesktopSyncState } from './sync-state.mjs';

const contains=(parent,child)=>{
  const rel=relative(parent,child);
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
};
async function canonical(path) {
  if (typeof path!=='string' || !isAbsolute(path) ||
      !(await lstat(path)).isDirectory() || await realpath(path)!==path) {
    throw new Error('Use an existing approved directory without aliases.');
  }
  return path;
}

// Explicit review operation only. Caller must obtain a separate folder and
// name through user consent. It does not resolve a conflict, change either
// original, or advance the baseline.
export async function exportDesktopNasReviewCopy({
  client,localRoot,stateDirectory,stagingDirectory,reviewDirectory,name,
  file,expectedRemote,signal,
}) {
  signal?.throwIfAborted();
  const output=portableParts(name);
  if (output?.length!==1 || !portableParts(file) ||
      typeof expectedRemote!=='string' || !/^[a-f0-9]{64}$/.test(expectedRemote)) {
    throw new Error('Choose a valid file version and a single review filename.');
  }
  await Promise.all([localRoot,stateDirectory,stagingDirectory,reviewDirectory].map(canonical));
  if (contains(localRoot,stagingDirectory) || contains(stagingDirectory,localRoot)) {
    throw new Error("Keep private staging separate from the sync folder.");
  }
  for (const path of [localRoot,stateDirectory,stagingDirectory]) {
    if (contains(path,reviewDirectory) || contains(reviewDirectory,path)) {
      throw new Error('Choose a review folder separate from sync and app folders.');
    }
  }
  const state=await createDesktopSyncState({stateDirectory,syncRoot:localRoot,remoteIdentity:client.identity});
  const [{snapshot:baseline},local,remote]=await Promise.all([
    state.load(),scanDesktopFolder(localRoot,{signal}),fetchDesktopNasInventory({...client,signal}),
  ]);
  const row=planDesktopSync({baseline,local,remote}).find(item=>item.path===file);
  if (!row || row.remote!==expectedRemote) return {status:'version-changed'};
  if (row.local===null || !['download','preserve-conflict'].includes(row.action)) {
    return {status:'not-a-review-copy'};
  }
  return withVerifiedNasDownload({
    ...client,file,sha256:expectedRemote,size:remote.sizes.get(file),stagingDirectory,signal,
  }, ({path})=>publishMissingFile({from:path,destination:reviewDirectory,parts:output,expected:expectedRemote,signal}));
}
