import {createHash} from 'node:crypto';
import {lstat,realpath} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';

async function privateDirectory(path) {
  const info=await lstat(path);
  if (!info.isDirectory() || info.uid!==process.getuid() || (info.mode&0o077)!==0 ||
      (info.mode&0o700)!==0o700 || await realpath(path)!==path) {
    throw new Error('Desktop preview requires pre-created private service-owned directories.');
  }
  return info;
}

// Select one fixed, disposable share. Neither environment values nor the
// approval form can designate an existing NAS share or a filesystem root.
export async function configureDesktopSamplePreview({env=process.env,tls,isOwner}={}) {
  if (env.LIGHTNAS_DESKTOP_SAMPLE_PREVIEW!=='1' || !tls || typeof isOwner!=='function') return undefined;
  const approvalOrigin=env.LIGHTNAS_DESKTOP_SAMPLE_ORIGIN;
  if (!approvalOrigin || approvalOrigin.length>512) throw new Error('Set a direct HTTPS origin for the Desktop sample preview.');
  const url=new URL(approvalOrigin);
  if (url.protocol!=='https:' || url.origin!==approvalOrigin) {
    throw new Error('Set a bare HTTPS origin for the Desktop sample preview.');
  }
  const base=join(dirname(resolve(env.NAS_DATA_FILE||'data/state.json')),'desktop-sample-preview');
  const root=join(base,'sample-share'),stateDirectory=join(base,'private-grants');
  const shareId='desktop-sample';
  // Only the fixed disposable folder can opt into create-only transfers.
  // Keeping the flag off never enables uploads on existing appliances.
  const newFileStagingDirectory=env.LIGHTNAS_DESKTOP_SAMPLE_NEW_FILE_UPLOADS==='1'
    ? join(base,'private-upload-staging') : undefined;
  const [baseInfo,rootInfo,grantInfo]=await Promise.all([base,root,stateDirectory].map(privateDirectory));
  if (rootInfo.dev!==baseInfo.dev || grantInfo.dev!==baseInfo.dev) throw new Error('Desktop preview directories must use one filesystem.');
  const rootGeneration=info=>[info.dev,info.ino,info.birthtimeMs].join(':');
  const expected=rootGeneration(rootInfo);
  const stagingInfo=newFileStagingDirectory?await privateDirectory(newFileStagingDirectory):null;
  if (stagingInfo && (process.platform!=='linux' || stagingInfo.dev!==baseInfo.dev)) {
    throw new Error('Desktop sample uploads require private Linux staging on the same filesystem.');
  }
  async function canCreate() {
    if (!stagingInfo) return false;
    try { return rootGeneration(await privateDirectory(newFileStagingDirectory))===rootGeneration(stagingInfo); }
    catch { return false; }
  }
  const identity='desktop-sample/'+createHash('sha256').update(approvalOrigin+'\0'+root+'\0'+expected).digest('hex').slice(0,24);

  async function available(account) {
    if (!isOwner(account)) return false;
    try {
      const [liveBase,liveRoot,liveGrants]=await Promise.all([base,root,stateDirectory].map(privateDirectory));
      return rootGeneration(liveBase)===rootGeneration(baseInfo) && rootGeneration(liveRoot)===expected &&
        rootGeneration(liveGrants)===rootGeneration(grantInfo);
    } catch { return false; }
  }
  return {
    approvalOrigin,stateDirectory,...(stagingInfo?{newFileStagingDirectory}:{}),
    listScopes:async account=>await available(account)?[{id:shareId,identity,label:'Desktop sample folder',canCreate:await canCreate()}]:[],
    lookupScope:async (account,id)=>id===shareId && await available(account)?{root,identity,canRead:true,canCreate:await canCreate()}:null,
  };
}
