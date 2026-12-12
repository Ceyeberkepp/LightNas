import { readFile } from 'node:fs/promises';
import { licenseStatus } from './license.mjs';

export const FEATURE_GATES_FILE = process.env.LIGHTNAS_FEATURE_GATES_FILE || '/etc/lightnas/feature-gates.json';
export const FEATURE_ENTITLEMENTS = Object.freeze({
  'advanced-backups': ['backup_orchestration','snapshot_policies'],
  'replication': ['vm_replication','multi_site_replication'],
  'multi-node': ['centralized_management','storage_clustering'],
  'enterprise-storage': ['distributed_lds'],
  'sso': ['saml_sso','directory_integration'],
  'audit-export': ['enterprise_file_audit'],
  'advanced-analytics': ['advanced_analytics'],
  'priority-support': ['priority_support','premium_support'],
  'branding': ['branding'],
  'gpu-passthrough': ['gpu_passthrough']
});
export const KNOWN_FEATURES = Object.freeze(Object.keys(FEATURE_ENTITLEMENTS));

// The local feature file may restrict access, but cannot grant paid entitlement.
export function resolveFeatureGates(license, requested = {}) {
  const enterprise = license?.verified === true && license?.enterpriseUseAllowed === true && license.edition === 'enterprise';
  const features = Object.fromEntries(KNOWN_FEATURES.map(key => [
    key,
    enterprise && requested[key] !== false && FEATURE_ENTITLEMENTS[key].some(name => license.features?.[name] === true)
  ]));
  return { edition: enterprise ? 'enterprise' : 'community', enforce: true, features };
}

export async function featureGateState(identity = {}) {
  let parsed = {};
  try { parsed = JSON.parse(await readFile(FEATURE_GATES_FILE, 'utf8')); } catch {}
  const requested = parsed?.features && typeof parsed.features === 'object' && !Array.isArray(parsed.features) ? parsed.features : {};
  return resolveFeatureGates(await licenseStatus(identity), requested);
}
export async function featureAllowed(feature, identity) {
  const state = await featureGateState(identity);
  return KNOWN_FEATURES.includes(feature) && state.features[feature] === true;
}
export async function requireFeature(feature, identity) {
  if (await featureAllowed(feature, identity)) return true;
  throw Object.assign(new Error('A valid LightNAS Enterprise license is required for this feature.'), {status:402,code:'FEATURE_LOCKED',feature});
}
export function enterpriseRouteFeature(method,path) {
  if (['POST','PATCH'].includes(method) && /^\/api\/security\/identity-providers(?:\/[0-9a-f-]{36}(?:\/test)?)?$/.test(path)) return 'sso';
  return null;
}
export function enterpriseStorageFeature(operation) {
  if(operation?.type==='replication.profile.save' || (operation?.type==='protection.task.save' && operation?.kind==='replication')) return 'replication';
  return null;
}
