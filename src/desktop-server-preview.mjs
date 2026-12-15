import {createDesktopGrantStore} from './desktop-grant-store.mjs';
import {createDesktopPairing} from './desktop-pairing.mjs';
import {createDesktopPairingRoute, desktopPairApprovePath, desktopPairRedeemPath} from './desktop-pairing-route.mjs';
import {createDesktopInventoryRoute, desktopInventoryPath} from './desktop-inventory-route.mjs';
import {createDesktopDownloadRoute, desktopDownloadPath} from './desktop-download-route.mjs';

export const desktopPreviewPaths=new Set([desktopPairApprovePath,desktopPairRedeemPath,desktopInventoryPath,desktopDownloadPath]);

// Explicit main-process configuration only. The appliance operator still needs
// a share policy and a management surface before this can be enabled normally.
export async function createDesktopServerPreview({approvalOrigin,stateDirectory,lookupScope},authorizeApproval) {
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
  return async (req,res)=>await pair(req,res) || await inventory(req,res) || await download(req,res);
}
