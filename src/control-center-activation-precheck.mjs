import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { withPreparedControlCenterRelease } from './control-center-release-preparation.mjs';
import { readControlCenterReleaseSlot } from './control-center-ready-slot.mjs';

const MAX_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 20000;

async function contentIdentity(directory) {
  const hash = createHash('sha256');
  const block = Buffer.alloc(256 * 1024);
  let count = 0, total = 0;
  async function visit(path, relative, depth) {
    if (depth > 64 || ++count > MAX_ENTRIES) throw new Error('Prepared release tree exceeds limits.');
    const stated = await lstat(path,{bigint:true});
    const perms = Number(stated.mode & 0o7777n);
    if (stated.uid !== BigInt(process.getuid()) ||
        !(stated.isDirectory() && perms === 0o700 || stated.isFile() && (perms === 0o600 || perms === 0o700))) {
      throw new Error('Prepared release tree changed.');
    }
    if (stated.isDirectory()) {
      hash.update(JSON.stringify(['dir',relative,perms])+'\n');
      for (const name of (await readdir(path)).sort()) {
        await visit(join(path,name),relative+'/'+name,depth+1);
      }
      return;
    }
    const fd=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const start=await fd.stat({bigint:true});
      if (start.ino!==stated.ino || start.dev!==stated.dev || !start.isFile() || start.mode!==stated.mode ||
          start.size!==stated.size || start.mtimeNs!==stated.mtimeNs || start.ctimeNs!==stated.ctimeNs ||
          start.size > BigInt(MAX_BYTES-total)) throw new Error('Prepared release tree changed or exceeds limits.');
      const content=createHash('sha256');
      let size=0;
      for (;;) {
        const {bytesRead}=await fd.read(block,0,block.length,null);
        if (bytesRead===0) break;
        size+=bytesRead; total+=bytesRead;
        if (total>MAX_BYTES || BigInt(size)>start.size) throw new Error('Prepared release tree changed or exceeds limits.');
        content.update(block.subarray(0,bytesRead));
      }
      const end=await fd.stat({bigint:true});
      if (BigInt(size)!==start.size || end.size!==start.size || end.mtimeNs!==start.mtimeNs || end.ctimeNs!==start.ctimeNs) {
        throw new Error('Prepared release tree changed.');
      }
      hash.update(JSON.stringify(['file',relative,perms,size,content.digest('hex')])+'\n');
    } finally { await fd.close(); }
  }
  await visit(directory,'',0);
  return hash.digest('hex');
}

function authorizeRelease(state, requestedTier) {
  if (state?.tier !== requestedTier || (requestedTier==='enterprise' && !state.receipt) ||
      (requestedTier==='community' && state.receipt!==undefined)) {
    throw new Error('The appliance no longer has access to this staged edition.');
  }
  return state.receipt;
}

/**
 * Internal preflight only, not a service switch or update endpoint.
 * getAuthorization must re-read trusted appliance license state and supply
 * a current signed receipt for Enterprise. The package is reverified against
 * current Control Center metadata; the private fresh tree is the only one
 * a downstream consumer may use. Never run or bless the retained copy.
 */
export async function withRecheckedControlCenterRelease({
  root, tier, digest, version, currentVersion, getAuthorization,
}, consume) {
  if (typeof getAuthorization!=='function' || typeof consume!=='function') throw new Error('Release preflight is unavailable.');
  const receipt = authorizeRelease(await getAuthorization(),tier);
  const staged = await readControlCenterReleaseSlot(root,tier,digest);
  if (!staged || staged.version!==version) throw new Error('No matching ready update is staged.');
  return withPreparedControlCenterRelease({tier,version,currentVersion,receipt},async fresh=>{
    if (fresh.sha256!==digest) throw new Error('Control Center now offers different release bytes.');
    const retained = join(root,tier+'-'+digest,'source');
    const [oldIdentity,newIdentity] = await Promise.all([contentIdentity(retained),contentIdentity(fresh.directory)]);
    if (oldIdentity!==newIdentity) throw new Error('The retained update differs from the newly verified source.');
    if (authorizeRelease(await getAuthorization(),tier)!==receipt) {
      throw new Error('The appliance entitlement changed during release preflight.');
    }
    return consume(fresh);
  });
}
