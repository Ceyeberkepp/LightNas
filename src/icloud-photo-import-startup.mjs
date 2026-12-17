import {isAbsolute,resolve} from 'node:path';
import {createICloudPhotoImporter} from './icloud-photo-import.mjs';

// Startup-only factory. The installer supplies env and its verified broker;
// neither may be sourced from an HTTP payload. This never starts the provider.
export async function configureICloudPhotoImporter({env=process.env,launchConfined}={}) {
  if (env.LIGHTNAS_ICLOUD_IMPORT_ENABLE!=='1') return {state:'disabled'};
  if (typeof launchConfined!=='function') return {state:'broker-unavailable'};
  const paths={
    executable:env.LIGHTNAS_ICLOUD_PROVIDER,
    poolRoot:env.LIGHTNAS_ICLOUD_POOL,
    destination:env.LIGHTNAS_ICLOUD_DESTINATION,
    privateSession:env.LIGHTNAS_ICLOUD_SESSION,
  };
  if (Object.values(paths).some(path=>typeof path!=='string' || !isAbsolute(path) ||
    path.includes('\0') || path.length>4096 || resolve(path)!==path)) return {state:'invalid-configuration'};
  const adp=env.LIGHTNAS_ICLOUD_ADVANCED_DATA_PROTECTION;
  if(adp!==undefined && adp!=='0' && adp!=='1') return {state:'invalid-configuration'};
  try {
    const importer=await createICloudPhotoImporter({...paths,account:env.LIGHTNAS_ICLOUD_ACCOUNT,
      advancedDataProtection:adp==='1',launchConfined});
    return {state:'ready-for-trial',importer};
  } catch {
    // Don't propagate paths, account details or operating-system errors.
    return {state:'invalid-configuration'};
  }
}
