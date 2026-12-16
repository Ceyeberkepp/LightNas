import { lstat,realpath } from 'node:fs/promises';
import { isAbsolute,join,relative,sep } from 'node:path';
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

async function validateReviewFolders({localRoot,stateDirectory,stagingDirectory,reviewDirectory}) {
  await Promise.all([localRoot,stateDirectory,stagingDirectory,reviewDirectory].map(canonical));
  if (contains(localRoot,stagingDirectory) || contains(stagingDirectory,localRoot)) {
    throw new Error("Keep private staging separate from the sync folder.");
  }
  for (const path of [localRoot,stateDirectory,stagingDirectory]) {
    if (contains(path,reviewDirectory) || contains(reviewDirectory,path)) {
      throw new Error('Choose a review folder separate from sync and app folders.');
    }
  }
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
  await validateReviewFolders({localRoot,stateDirectory,stagingDirectory,reviewDirectory});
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

// Explicit offline-safe copy of the local version already observed by sync.
// No NAS request, baseline update, overwrite or automatic conflict resolution.
export async function exportDesktopLocalReviewCopy({
  localRoot,stateDirectory,stagingDirectory,reviewDirectory,file,expectedLocal,signal,
}) {
  signal?.throwIfAborted();
  const parts=portableParts(file);
  if (!parts || (typeof expectedLocal!=='string' || !/^[a-f0-9]{64}$/.test(expectedLocal))) {
    throw new Error('Choose a verified local file version.');
  }
  await validateReviewFolders({localRoot,stateDirectory,stagingDirectory,reviewDirectory});
  const from=join(localRoot,...parts);
  const marked='Computer copy - '+parts.at(-1);
  const extension=/\.[A-Za-z0-9]{1,12}$/.exec(parts.at(-1))?.[0] || '';
  const output=portableParts(marked) ? marked : 'Computer copy '+expectedLocal.slice(0,16)+extension;
  try {
    const result=await publishMissingFile({from,destination:reviewDirectory,parts:[output],expected:expectedLocal,signal});
    return result.status==='source-changed'?{status:'version-changed'}:result;
  } catch(error) {
    if (error.code==='ENOENT') return {status:'version-changed'};
    throw error;
  }
}
