import { randomUUID } from 'node:crypto';
import { exportDesktopNasReviewCopy } from './sync-review-copy.mjs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { createDesktopPairingProof } from './pairing-proof.mjs';
import { redeemDesktopPairing } from './pairing-client.mjs';
import { createDesktopSyncWorker } from './sync-worker.mjs';

const id=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
const contains=(parent,child)=>{
  const rel=relative(parent,child);
  return rel==='' || (!isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep));
};
async function existingFolder(path) {
  if (typeof path!=='string' || !isAbsolute(path) || !(await lstat(path)).isDirectory()) {
    throw new Error('Choose an existing local folder.');
  }
  return realpath(path);
}

// Main process only. The connection and native picker come from trusted setup,
// not renderer IPC. Remembering a pairing is a separate explicit action.
export function createDesktopAppController({
  origin,ca,expectedIdentity,deviceId,stateDirectory,stagingDirectory,pickDirectory,revealDirectory,pickReviewDirectory,pairingVault,
}={}) {
  const url=new URL(origin);
  if (url.protocol!=='https:' || url.origin+'/'!==url.href || !id(expectedIdentity) ||
      !id(deviceId) || typeof pickDirectory!=='function') throw new Error('Invalid desktop app setup.');
  let proof,client,folder,worker,completion,busy;
  let uploads=false,reviewAbort,remembered=false;
  let review=new Map();
  let sync={status:'stopped'};
  const status=()=>({paired:!!client,folderSelected:!!folder,uploads:!!client && uploads,
    busy:busy??null,sync:{...sync},
    ...(pairingVault?{remembered}:{}),
    ...(!completion && review.size?{review:[...review].map(([id,row])=>({id,path:row.path}))}:{}),
  });
  const idle=()=>{
    if (busy || completion) throw new Error('Finish the current desktop operation first.');
  };

  return {
    status,
    beginPairing(allowUploads=false) {
      idle();
      if (client || typeof allowUploads!=='boolean') throw new Error('Cannot begin desktop pairing.');
      uploads=allowUploads;
      proof=createDesktopPairingProof();
      return {deviceId,challenge:proof.challenge,allowUploads:uploads};
    },
    async completePairing(approvalId) {
      idle();
      if (!proof || client) throw new Error('Start desktop pairing first.');
      const {verifier}=proof;
      proof=undefined;
      busy='pairing';
      try {
        client=await redeemDesktopPairing({origin:url.origin,ca,expectedIdentity,
          expectedDeviceId:deviceId,allowUploads:uploads,approvalId,verifier});
      } catch {
        throw new Error('Pairing did not complete. Start a new pairing request.');
      } finally {
        busy=undefined;
      }
      return status();
    },
    async restorePairing() {
      idle();
      if (!pairingVault || client || proof) throw new Error('Cannot restore a pairing now.');
      busy='restoring-pairing';
      try {
        const saved=await pairingVault.load();
        if (saved) {
          client=saved;
          uploads=!!saved.createToken;
          remembered=true;
        }
      } finally { busy=undefined; }
      return status();
    },
    async rememberPairing(confirmRemember) {
      idle();
      if (!pairingVault || !client || remembered || typeof confirmRemember!=='function') {
        throw new Error('Cannot remember this pairing.');
      }
      busy='remembering-pairing';
      try {
        if (await confirmRemember()===true) {
          await pairingVault.save(client);
          remembered=true;
        }
      } finally { busy=undefined; }
      return status();
    },
    async forgetPairing(confirmForget) {
      idle();
      if (!pairingVault || typeof confirmForget!=='function') throw new Error('Cannot forget this pairing.');
      busy='forgetting-pairing';
      try {
        if (await confirmForget()===true) {
          await pairingVault.forget();
          client=proof=folder=undefined;
          uploads=remembered=false;
          review.clear();
          sync={status:'stopped'};
        }
      } finally { busy=undefined; }
      return status();
    },
    async chooseFolder() {
      idle();
      if (!client) throw new Error('Pair with LightNAS first.');
      busy='choosing-folder';
      try {
        const choice=await pickDirectory();
        if (choice==null) {
          busy=undefined;
          return status();
        }
        const candidate=await existingFolder(choice);
        for (const path of [stateDirectory,stagingDirectory]) {
          const internal=await existingFolder(path);
          if (contains(candidate,internal) || contains(internal,candidate)) {
            throw new Error('The sync folder cannot overlap private app storage.');
          }
        }
        if (candidate!==folder) review.clear();
        folder=candidate;
      } catch {
        throw new Error('Choose an existing local folder outside private app storage.');
      } finally {
        busy=undefined;
      }
      return status();
    },
    async openFolder() {
      if (busy || !client || !folder || typeof revealDirectory!=='function') {
        throw new Error('Choose a LightNAS folder first.');
      }
      const selected=folder;
      busy='opening-folder';
      try {
        if (await existingFolder(selected)!==selected) throw new Error('Folder location changed.');
        await revealDirectory(selected);
      } finally {
        busy=undefined;
      }
      return status();
    },
    async saveReviewCopy(id) {
      idle();
      const row=review.get(id);
      if (!client || !folder || !row || typeof pickReviewDirectory!=='function') {
        throw new Error('Choose a held NAS version before saving a review copy.');
      }
      busy='saving-review-copy';
      reviewAbort=new AbortController();
      try {
        const choice=await pickReviewDirectory(row.path);
        if (choice==null) return {status:'cancelled'};
        const reviewDirectory=await existingFolder(choice);
        const result=await exportDesktopNasReviewCopy({
          client,localRoot:folder,stateDirectory,stagingDirectory,reviewDirectory,
          name:row.path.split('/').at(-1),file:row.path,expectedRemote:row.remote,signal:reviewAbort.signal,
        });
        if (['version-changed','not-a-review-copy'].includes(result.status)) review.delete(id);
        return {status:result.status};
      } finally { busy=undefined; reviewAbort=undefined; }
    },
    start() {
      idle();
      if (!client || !folder) throw new Error('Pair and choose a local folder before starting sync.');
      review.clear();
      sync={status:'starting'};
      worker=createDesktopSyncWorker({
        config:{client,localRoot:folder,stateDirectory,stagingDirectory,uploadEnabled:uploads},
        onUpdate:event=>{ sync=event; },
        onReview:rows=>{ review=new Map(rows.map(row=>[randomUUID(),row])); },
      });
      completion=worker.start().then(result=>{
        if (result.status==='stopped') sync={status:'stopped'};
      },()=>{
        sync={status:'paused',reason:'sync-stopped-unexpectedly'};
      }).finally(()=>{ worker=undefined; completion=undefined; });
      return status();
    },
    async stop() {
      reviewAbort?.abort();
      worker?.stop();
      await completion;
      return status();
    },
  };
}
