import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createDesktopGrantStore} from './desktop-grant-store.mjs';
import {createDesktopPairing} from './desktop-pairing.mjs';
import {createDesktopPairingRoute, desktopPairApprovePath, desktopPairRedeemPath,readDesktopPairingBody} from './desktop-pairing-route.mjs';
import {createDesktopInventoryRoute, desktopInventoryPath} from './desktop-inventory-route.mjs';
import {createDesktopCreateRoute, desktopCreatePath} from './desktop-create-route.mjs';
import {createDesktopDownloadRoute, desktopDownloadPath} from './desktop-download-route.mjs';

export const desktopShareListPath='/api/desktop-sync/approved-shares';
export const desktopDevicesPath='/api/desktop-sync/devices';
export const desktopPreviewPaths=new Set([desktopShareListPath,desktopDevicesPath,desktopPairApprovePath,desktopPairRedeemPath,desktopInventoryPath,desktopDownloadPath,desktopCreatePath]);

// Explicit main-process configuration only. The appliance operator still needs
// a share policy and a management surface before this can be enabled normally.
export async function createDesktopServerPreview({approvalOrigin,stateDirectory,lookupScope,listScopes,newFileStagingDirectory},authorizeApproval,authorizeList) {
  if (typeof lookupScope!=='function') throw new Error('Desktop preview requires a host share policy.');
  const grants=await createDesktopGrantStore({stateDirectory});
  // A host adapter must explicitly supply private staging. The existing
  // sample configuration does not opt in and remains read-only.
  const uploadsEnabled=newFileStagingDirectory!==undefined;
  if (uploadsEnabled) {
    if (process.platform!=='linux' || typeof newFileStagingDirectory!=='string' || !isAbsolute(newFileStagingDirectory)) {
      throw new Error('Desktop uploads require private Linux staging.');
    }
    const stage=await lstat(newFileStagingDirectory);
    if (!stage.isDirectory() || stage.uid!==process.getuid() || (stage.mode&0o777)!==0o700 ||
        await realpath(newFileStagingDirectory)!==newFileStagingDirectory) {
      throw new Error('Desktop uploads require canonical service-owned private staging.');
    }
  }
  const scoped=async (...args)=>{
    const scope=await lookupScope(...args);
    return scope?.canRead===true ? {root:scope.root,identity:scope.identity,canRead:true,canCreate:uploadsEnabled && scope.canCreate===true} : null;
  };
  const pairing=createDesktopPairing({lookupScope:scoped,persistGrants:grants.persistGrants});
  // The standard server applies its normal API budget before dispatch.
  const pair=createDesktopPairingRoute({pairing,approvalOrigin,authorizeApproval,admitRequest:()=>true});
  const policy={lookupRecord:grants.lookupRecord,lookupScope:scoped};
  const inventory=createDesktopInventoryRoute(policy),download=createDesktopDownloadRoute(policy);
  const create=uploadsEnabled ? createDesktopCreateRoute({...policy,stagingDirectory:newFileStagingDirectory}) : null;
  const id=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
  const send=(res,status,body)=>{
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify(body));
    return true;
  };
  return async (req,res)=>{
    if (req.url?.split('?')[0]===desktopDevicesPath) {
      if (typeof listScopes!=='function') return send(res,404,{error:'No desktop preview is configured.'});
      if (req.url!==desktopDevicesPath) return send(res,400,{error:'Invalid device request.'});
      if (!['GET','POST'].includes(req.method)) return send(res,405,{error:'Method not allowed.'});
      const owner=req.socket.encrypted===true
        ? (req.method==='GET'?authorizeList(req,approvalOrigin):req.headers.origin===approvalOrigin?authorizeApproval(req):null) : null;
      if (!owner) return send(res,403,{error:'An owner session is required.'});
      if (req.method==='GET') {
        try { return send(res,200,{devices:await grants.listActiveDevices(owner)}); }
        catch { return send(res,503,{error:'Could not list paired devices.'}); }
      }
      try {
        const input=await readDesktopPairingBody(req);
        if (Object.keys(input).length!==2 || input.confirm!==true || !id(input.deviceId)) {
          return send(res,400,{error:'Confirm revoking a specific device.'});
        }
        const revoked=await pairing.revokeDevice(owner,input.deviceId,grants.revokeDeviceGrants);
        return send(res,200,{revoked});
      } catch (error) {
        if (error.status===409) return send(res,409,{error:'The device is busy. Try removing it again.'});
        if ([400,413].includes(error.status)) return send(res,error.status,{error:'Invalid device request.'});
        return send(res,503,{error:'Device revocation could not be confirmed.'});
      }
    }
    if (req.url?.split('?')[0]===desktopShareListPath) {
      if (typeof listScopes!=='function') return send(res,404,{error:'No desktop share catalog is configured.'});
      if (req.url!==desktopShareListPath || req.method!=='GET') return send(res,400,{error:'Invalid catalog request.'});
      const owner=req.socket.encrypted===true ? authorizeList(req,approvalOrigin) : null;
      if (!owner) return send(res,403,{error:'An owner session is required.'});
      try {
        const rows=await listScopes(owner);
        if (!Array.isArray(rows) || rows.length>128) throw new Error('Invalid catalog.');
        const shares=[],seen=new Set();
        for (const row of rows) {
          if (!id(row?.id) || !id(row?.identity) || typeof row.label!=='string' || !row.label.trim() ||
              row.label.length>120 || seen.has(row.id)) throw new Error('Invalid catalog entry.');
          seen.add(row.id);
          shares.push({id:row.id,identity:row.identity,label:row.label,
            ...(uploadsEnabled && row.canCreate===true?{newFileUploads:true}:{})});
        }
        return send(res,200,{shares});
      } catch { return send(res,503,{error:'Desktop share catalog is unavailable.'}); }
    }
    return await pair(req,res) || await inventory(req,res) || await download(req,res) || (create ? await create(req,res) : false);
  };
}
