import {createDesktopGrantStore} from './desktop-grant-store.mjs';
import {createDesktopPairing} from './desktop-pairing.mjs';
import {createDesktopPairingRoute, desktopPairApprovePath, desktopPairRedeemPath} from './desktop-pairing-route.mjs';
import {createDesktopInventoryRoute, desktopInventoryPath} from './desktop-inventory-route.mjs';
import {createDesktopDownloadRoute, desktopDownloadPath} from './desktop-download-route.mjs';

export const desktopShareListPath='/api/desktop-sync/approved-shares';
export const desktopPreviewPaths=new Set([desktopShareListPath,desktopPairApprovePath,desktopPairRedeemPath,desktopInventoryPath,desktopDownloadPath]);

// Explicit main-process configuration only. The appliance operator still needs
// a share policy and a management surface before this can be enabled normally.
export async function createDesktopServerPreview({approvalOrigin,stateDirectory,lookupScope,listScopes},authorizeApproval,authorizeList) {
  if (typeof lookupScope!=='function') throw new Error('Desktop preview requires a host share policy.');
  const grants=await createDesktopGrantStore({stateDirectory});
  const readOnly=async (...args)=>{
    const scope=await lookupScope(...args);
    return scope?.canRead===true ? {root:scope.root,identity:scope.identity,canRead:true,canCreate:false} : null;
  };
  const pairing=createDesktopPairing({lookupScope:readOnly,persistGrants:grants.persistGrants});
  // The standard server applies its normal API budget before dispatch.
  const pair=createDesktopPairingRoute({pairing,approvalOrigin,authorizeApproval,admitRequest:()=>true});
  const policy={lookupRecord:grants.lookupRecord,lookupScope:readOnly};
  const inventory=createDesktopInventoryRoute(policy),download=createDesktopDownloadRoute(policy);
  const id=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
  const send=(res,status,body)=>{
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify(body));
    return true;
  };
  return async (req,res)=>{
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
          shares.push({id:row.id,identity:row.identity,label:row.label});
        }
        return send(res,200,{shares});
      } catch { return send(res,503,{error:'Desktop share catalog is unavailable.'}); }
    }
    return await pair(req,res) || await inventory(req,res) || await download(req,res);
  };
}
