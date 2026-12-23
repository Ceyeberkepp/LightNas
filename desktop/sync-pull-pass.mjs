import { fetchDesktopNasInventory } from './nas-inventory.mjs';
import { downloadMissingDesktopFile } from './sync-download-create.mjs';
import { desktopUploadMaxBytes,uploadMissingDesktopFile } from './nas-create.mjs';
import { planDesktopSync,portableParts } from './sync-plan.mjs';
import { fingerprintDesktopRoot, scanDesktopFolder } from './sync-scan.mjs';
import { createDesktopSyncState } from './sync-state.mjs';

function holdUpload(row,local,remote,uploadEnabled) {
  if (row.action!=='upload') return null;
  if (row.remote!==null) return 'replacement-not-supported';
  const parts=portableParts(row.path);
  if (!parts || parts.length>64) return 'subfolder-upload-not-supported';
  if (parts.length>1 && !remote.uploadableDirectories?.has(parts.slice(0,-1).join('/'))) {
    return 'destination-folder-not-verified';
  }
  if (remote.directoryNames?.has(row.path.normalize('NFC').toUpperCase())) return 'destination-name-conflict';
  if (local.sizes.get(row.path)>desktopUploadMaxBytes) return 'upload-too-large';
  if (!uploadEnabled) return 'upload-not-enabled';
  return null;
}

// One explicit pass, at most one new file in each direction. No timer or
// destructive edits. A missing or incomplete inventory is not an empty share.
export async function runDesktopSyncPass({
  client,localRoot,stateDirectory,stagingDirectory,expectedLocalFingerprint,uploadEnabled=false,signal,
}) {
  signal?.throwIfAborted();
  uploadEnabled=uploadEnabled===true;
  if (uploadEnabled && (typeof client.createToken!=='string' || !client.createToken)) {
    throw new Error('Enrolled creation credentials are required to enable uploads.');
  }
  const checkRoot=async()=>{
    if (expectedLocalFingerprint && await fingerprintDesktopRoot(localRoot)!==expectedLocalFingerprint) {
      throw Object.assign(new Error('The selected folder was replaced.'),{code:'SYNC_ROOT_CHANGED'});
    }
  };
  await checkRoot();
  const state=await createDesktopSyncState({stateDirectory,syncRoot:localRoot,remoteIdentity:client.identity});
  const start=await state.load();
  const readBoth=()=>Promise.all([
    scanDesktopFolder(localRoot,{signal}),fetchDesktopNasInventory({...client,signal}),
  ]);
  let [local,remote]=await readBoth();
  const plan=planDesktopSync({baseline:start.snapshot,local,remote});
  const down=plan.find(row=>row.action==='download' && row.local===null);
  const up=plan.find(row=>row.action==='upload' && !holdUpload(row,local,remote,uploadEnabled));
  const transfers={download:null,upload:null};
  if (down) {
    await checkRoot();
    const result=await downloadMissingDesktopFile({
      client,localRoot,stagingDirectory,row:down,size:remote.sizes.get(down.path),signal,
    });
    transfers.download={path:down.path,...result};
  }
  if (up) {
    await checkRoot();
    const result=await uploadMissingDesktopFile({
      client,localRoot,stagingDirectory,row:up,size:local.sizes.get(up.path),signal,
    }).catch(error=>{
      if (error.status===409) return {status:'destination-conflict'};
      if (error.status===404) return {status:'destination-folder-not-verified'};
      throw error;
    });
    transfers.upload={path:up.path,...result};
  }
  if (up || down) {
    // Never advance a baseline from a receipt or an old planned digest.
    [local,remote]=await readBoth();
  }
  signal?.throwIfAborted();
  await checkRoot();
  const {revision,snapshot}=await state.commitVerified({expectedRevision:start.revision,local,remote});
  const remaining=planDesktopSync({baseline:snapshot,local,remote}).filter(row=>row.action!=='in-sync').map(row=>{
    const held=holdUpload(row,local,remote,uploadEnabled);
    return held ? {...row,held} : row;
  });
  return {revision,transfers,remaining};
}

export async function runDesktopPullPass(options) {
  const {revision,transfers,remaining}=await runDesktopSyncPass({...options,uploadEnabled:false});
  return {revision,transfer:transfers.download,remaining};
}
