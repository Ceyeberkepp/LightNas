import {defaultRegional,validatedRegional} from '../public/regional-preferences.js';
import {createTakeoutJob} from './google-photos-takeout-job.mjs';
import {complianceReadiness} from './compliance-readiness.mjs';
import {createHostS3BackupApproval} from './s3-backup-approval.mjs';
import {createHostS3BackupProbe} from './s3-backup-host.mjs';
import {ldsStatus} from './lds-status.mjs';
import {localLdsLiveMount} from './local-host.mjs';
import {createLdsManagement} from './lds-management.mjs';
import {RuntimeCreateJobs} from './runtime-create-jobs.mjs';
import {executeVerifiedWorkloadRestore} from './migration-restore-pipeline.mjs';
import {preserveVerifiedApplication} from './migration-app-preserve.mjs';
import {verifyWorkloadTransferBundle} from './migration-workload-bundle.mjs';
import {reviewSftpGoMigration} from './migration-sftpgo-preflight.mjs';
import {reviewGuestDependencies} from './migration-guest-dependencies.mjs';
import {previewNetworkMigration} from './migration-network-preflight.mjs';
import {evaluateMigrationAcceptance} from './migration-acceptance.mjs';
import {inspectMigrationCertificate} from './migration-certificate-inspect.mjs';
import {createApiRateLimiter} from './api-rate-limit.mjs';
import {requestUsesHttps} from './trusted-request-transport.mjs';
import { resolveStaticAsset } from './static-asset-boundary.mjs';
import http from 'node:http';
import {normalizeRedHatInventory,buildSourceExportManifest} from './migration-redhat-local.mjs';
import {reviewVerifiedLxcRestore} from './migration-lxc-approval.mjs';
import {preflightDatasetTransfer} from './migration-truenas-datasets.mjs';
import {planVerifiedLxcRestore} from './migration-lxc-restore-plan.mjs';
import {recoverResumableImports,createResumableImport,resumableImportStatus,appendResumableChunk,finalizeResumableImport,cancelResumableImport} from './migration-resumable.mjs';
import { checkShareMigration } from './migration-share-preflight.mjs';
import { checkMigrationDestinations } from './migration-destination.mjs';
import { normalizeMigrationManifest } from './migration-manifest.mjs';
import { verifyOfflineVm } from './migration-verify.mjs';
import { inspectVerifiedLxcArchive } from './migration-lxc-preflight.mjs';
import { convertVerifiedDisk, conversionStatus } from './migration-convert.mjs';
import { importVerifiedVm } from './migration-vm-import.mjs';
import { startMigrationImport, migrationJob, promoteVerifiedResumableImport } from './migration-transfer.mjs';
import { inspectMigrationSource, previewMigrationManifest } from './migration-discovery.mjs';
import { supportedMigrationSources } from './migration-planner.mjs';
import https from 'node:https';
import {storageAgentRoute,forwardStorageAgent,classifyStorageMutation,storageAgentJson} from './storage-agent-client.mjs';
import {reconcileAdvancedInventory,assertRawStorageOperationAllowed} from './storage-inventory-scope.mjs';
import {detectStorageEnvironment} from './storage-environment.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, mkdir, rmdir, writeFile, rm, rename, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { basename, dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { JsonStore } from './store.mjs';
import { getFilesystems, getStorageInventory, getSystemSnapshot } from './system.mjs';
import { hashPassword, Sessions, verifyPassword } from './auth.mjs';
import { listFiles, listAllFiles, listAllFolders, createFolder, uploadFile, uploadFileChunk, downloadFile, downloadEntry, deleteEntry, fileUsage } from './files.mjs';
import { thumbnailFor } from './thumbnails.mjs';
import { catalog, runtimeInventory, vmEditorInventory, vmCreateInventory, installCatalogApp, manageCatalogApp, updateCatalogApp, openContainerShell, createContainer, createVm } from './runtimes-next.mjs';
import { communityCatalog, installCommunityApp } from './community-catalog.mjs';
import {AppIconCache} from './app-icons.mjs';
import { proxmoxConsoleSocket, proxmoxUpdateStorage, proxmoxCleanDisk } from './proxmox.mjs';
import { localContainerSummary, localContainerInventory, localManageContainer, localContainerConsoleSocket, localContainerCommand, localVmConsoleSocket, localNodeConsoleSocket, localNetworkInventory, localNetworkAction, localSetTimezone, localTimeStatus, localApplianceHealth, localApplianceRepair, localSoftwareStatus, localSoftwareUpdate, localRepairNetworkShares, localSyncShareAdministrator } from './local-host.mjs';
import { smsGatewayStatus, sendLightNasSms, smsVerificationEnabled } from './sms-service.mjs';
import { validateSmtp, sendSmtpTest } from './mailer.mjs';
import { mediaAvailable, convertMedia } from './media.mjs';
import { createDataset, updateDataset } from './zfs.mjs';
import { networkInventory, networkAction } from './network.mjs';
import {
  listContainerTemplates, proxmoxTemplateCatalog, uploadContainerTemplate,
  importContainerTemplate, deleteContainerTemplate, proxmoxTemplateSource
} from './templates.mjs';
import { ensureWindowsVirtioDrivers, vmGuestToolsInventory } from './guest-tools.mjs';
import {
  listStoragePools, createStoragePool, updateStoragePool, deleteStoragePool,
  listStorageContent, uploadStorageContent, importStorageContent, deleteStorageContent
} from './storage-pools.mjs';
import { generateTotpSecret, totpUri, verifyTotp } from './totp.mjs';
import { featureGateState } from './feature-gates.mjs';
import { licenseStatus, verifyLicense } from './license.mjs';
import {SUPPORT_GUIDES,supportGuide,supportEndpoint,supportTickets} from './control-center-support.mjs';
import { checkSignedUpdates } from './secure-updates.mjs';
import { createUpdateCheckCache, UPDATE_CHECK_INTERVAL_MS } from './update-check-cache.mjs';
import {
  qrCodeDataUrl, challenge as mfaChallenge, relyingParty,
  verifyRegistration, verifyAssertion,
  smsCode, smsCodeDigest, verifySmsCode
} from './mfa.mjs';
import {
  normalizePermissions, effectivePermissions, groupsForUser,
  createApiTokenRecord, authenticateApiToken,
  createWebhookRecord, deliverWebhook, deliverEvent
} from './access.mjs';
import {
  normalizeIdentityProvider, publicIdentityProvider, testIdentityProvider
} from './identity-providers.mjs';
import { ContainerPublisher } from './container-publish.mjs';
import { discoverContainerApplication, probeContainerWebApplication } from './container-app-access.mjs';
import { provisionNetworkShare, removeNetworkShare, publicShare, publicLibraryShare,publicManagedShare } from './network-shares.mjs';

const ldsManagement = createLdsManagement();
const root = fileURLToPath(new URL('..', import.meta.url));
const publicRoot = join(root, 'public');
const packageInfo = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const SOFTWARE_VERSION = String(packageInfo.version || '0.0.0');
const PRODUCT_MODE = ['nas', 'hypervisor'].includes(String(process.env.LIGHTNAS_PRODUCT_MODE || '').toLowerCase())
  ? String(process.env.LIGHTNAS_PRODUCT_MODE).toLowerCase()
  : 'nas';
const novncRoot = process.env.LIGHTNAS_NOVNC_ROOT || '/usr/share/novnc';
const xtermRoot = join(root, 'node_modules', '@xterm', 'xterm');
const xtermFitRoot = join(root, 'node_modules', '@xterm', 'addon-fit');
const store = new JsonStore();
const sessions = new Sessions();
await store.load();
if (store.state.config && !store.state.config.instanceId) {
  store.state.config.instanceId = randomUUID();
  await store.save();
}
const signedUpdateCache = createUpdateCheckCache({
  check: checkSignedUpdates,
  configured: () => Boolean(process.env.LIGHTNAS_UPDATE_MANIFEST_URL?.trim() && process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE?.trim()),
});
async function updateCheckContext(version = SOFTWARE_VERSION) {
  const entitlement = await licenseStatus({ instanceId: store.state.config.instanceId, version });
  return { currentVersion: version, edition: entitlement.edition, channel: 'stable' };
}
async function refreshSignedUpdates() {
  if (!store.state.config || !process.env.LIGHTNAS_UPDATE_MANIFEST_URL?.trim() || !process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE?.trim()) return;
  await signedUpdateCache.refresh(await updateCheckContext());
}
const runtimeCreateJobs=new RuntimeCreateJobs({
  create:(kind,input,progress)=>kind==='container'?createContainer(input,progress):createVm(input),
  onComplete:async(kind,result)=>{
    invalidateRuntimeInventory();
    if(kind==='container'&&result.status==='running')void automaticContainerApplication(result.id,{attempts:2}).catch(()=>null);
    store.addActivity(kind,`${kind==='container'?'Container':'Virtual machine'} ${result.name} ${result.warning?'created with a warning':'was created'}.`,result.warning?'warning':'success');
    await store.save();
  }
});
const containerPublisher = new ContainerPublisher(store);
await containerPublisher.restore();
queueMicrotask(warmOverviewStorage);
store.state.users ||= [];
store.state.groups ||= [];
store.state.spaces ||= [];
store.state.security ||= { apiTokens: [], webhooks: [], identityProviders: [] };
store.state.security.apiTokens ||= [];
store.state.security.webhooks ||= [];
store.state.security.identityProviders ||= [];

// Backward-compatible permission migration: managing a private library has
// always implied being able to view it. Persist the new explicit view scope so
// older users/groups render consistently in the permissions UI.
let privateFilePermissionMigrated = false;
for (const user of store.state.users) {
  user.permissions ||= [];
  if (user.permissions.includes('files.own') && !user.permissions.includes('files.view.own')) {
    user.permissions.push('files.view.own');
    privateFilePermissionMigrated = true;
  }
}
for (const group of store.state.groups) {
  group.permissions ||= [];
  if (group.permissions.includes('files.own') && !group.permissions.includes('files.view.own')) {
    group.permissions.push('files.view.own');
    privateFilePermissionMigrated = true;
  }
}
if (privateFilePermissionMigrated) await store.save();

queueMicrotask(async () => {
  if (!store.state.shares?.length) return;
  try {
    await localRepairNetworkShares(store.state.shares.map(share => ({
      id:String(share.id || ''),
      name:String(share.name || ''),
      protocol:String(share.protocol || ''),
      username:String(share.username || '')
    })), store.state.config?.username || '');
  } catch (error) {
    console.warn('LightNAS share permission repair deferred:', error.message);
  }
});

const DEFAULT_FEATURES = {
  appStore: true,
  containers: true,
  virtualMachines: true,
  ai: true,
  phoneSync: true,
  monitoringAnalytics: true,
  integrations: true
};
if (store.state.config) {
  store.state.config.features = { ...DEFAULT_FEATURES, ...(store.state.config.features || {}) };
}
const spaceRoot = join(dirname(resolve(process.env.NAS_DATA_FILE || 'data/state.json')), 'files', 'Spaces');
const profileRoot = join(dirname(resolve(process.env.NAS_DATA_FILE || 'data/state.json')), 'profiles');
const brandingRoot = join(dirname(resolve(process.env.NAS_DATA_FILE || 'data/state.json')), 'branding');
const spaceName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,39}$/;
const groupName = /^[A-Za-z0-9][A-Za-z0-9 _.-]{1,63}$/;
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

const pendingSmsLogins = new Map();
const pendingSmsEnrollments = new Map();
const pendingPasskeyLogins = new Map();
const pendingPasskeyRegistrations = new Map();
const appIconCache=new AppIconCache();
const smsSendThrottle = new Map();
const loginFailures = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_BLOCK_MS = 5 * 60 * 1000;

function loginAttemptKey(req, username) {
  // Never trust user-controlled X-Forwarded-For unless the TCP peer has
  // been independently authenticated as a trusted reverse proxy.
  const address = req.socket?.remoteAddress || 'unknown';
  return `${address}|${String(username || '').toLowerCase()}`;
}

function loginBlocked(req, username) {
  const key = loginAttemptKey(req, username);
  const item = loginFailures.get(key);
  if (!item) return false;
  if (item.blockedUntil && item.blockedUntil > Date.now()) return true;
  if (Date.now() - item.firstAt > LOGIN_WINDOW_MS) loginFailures.delete(key);
  return false;
}

function recordLoginFailure(req, username) {
  const key = loginAttemptKey(req, username);
  const now = Date.now();
  let item = loginFailures.get(key);
  if (!item || now - item.firstAt > LOGIN_WINDOW_MS) item = { count:0, firstAt:now, blockedUntil:0 };
  item.count += 1;
  if (item.count >= 5) item.blockedUntil = now + LOGIN_BLOCK_MS;
  loginFailures.set(key, item);
}

function clearLoginFailures(req, username) {
  loginFailures.delete(loginAttemptKey(req, username));
}

const MFA_CODE_TTL_MS = 5 * 60 * 1000;
const PASSKEY_CHALLENGE_TTL_MS = 2 * 60 * 1000;

function pendingValue(map, username) {
  const item = map.get(username);
  if (!item) return null;
  if (Number(item.expiresAt) <= Date.now()) {
    map.delete(username);
    return null;
  }
  return item;
}

function maskPhone(value) {
  const phone = String(value || '');
  return phone.length >= 4 ? `••••${phone.slice(-4)}` : 'configured phone';
}

const mobilePhotoExt = new Set(['jpg','jpeg','png','gif','webp','bmp','avif','heic','heif','dng','cr2','cr3','nef','arw','raf','orf','rw2']);
const mobileVideoExt = new Set(['mp4','m4v','mov','qt','webm','ogv','mkv','avi','wmv','asf','flv','f4v','mpeg','mpg','mpe','m2v','mts','m2ts','m2t','ts','3gp','3g2','vob','mxf','rm','rmvb','divx','mod','tod','dat']);
const mobileAudioExt = new Set(['mp3','m4a','aac','wav','flac','ogg','opus']);

function mobileLibraryDestination(filename, contentType = '') {
  const safeName = basename(String(filename || 'upload').replace(/[\u0000-\u001f]/g, '')).replace(/[^A-Za-z0-9._() -]/g, '_').slice(0, 180) || `upload-${Date.now()}`;
  const extension = safeName.toLowerCase().split('.').pop();
  const type = String(contentType || '').toLowerCase();
  const folder = type.startsWith('image/') || mobilePhotoExt.has(extension) ? 'Photos'
    : type.startsWith('video/') || mobileVideoExt.has(extension) ? 'Videos'
    : type.startsWith('audio/') || mobileAudioExt.has(extension) ? 'Audio'
    : 'Documents';
  return { folder, safeName };
}

function enabledMfaMethods(account) {
  const methods = [];
  if (account?.totpEnabled) methods.push('totp');
  if (smsVerificationEnabled() && account?.smsMfa?.enabled) methods.push('sms');
  if (Array.isArray(account?.passkeys) && account.passkeys.length) methods.push('passkey');
  return methods;
}

async function accountForPassword(username, password, req = null) {
  if (req && loginBlocked(req, username)) throw Object.assign(new Error('Too many sign-in attempts. Try again in a few minutes.'), { status: 429 });
  const account = username === store.state.config?.username
    ? store.state.config
    : store.state.users.find(user => user.username === username);
  if (!account || account.disabled || !(await verifyPassword(password, account.passwordHash))) {
    if (req) recordLoginFailure(req, username);
    return null;
  }
  if (req) clearLoginFailures(req, username);
  return account;
}

function issueSmsChallenge(map, username, settings) {
  const code = smsCode();
  const nonce = mfaChallenge();
  map.set(username, {
    nonce,
    digest: smsCodeDigest(code, nonce),
    expiresAt: Date.now() + MFA_CODE_TTL_MS,
    attempts: 0,
    settings
  });
  return code;
}

function verifyPendingSms(map, username, code) {
  const pending = pendingValue(map, username);
  if (!pending) return false;
  pending.attempts = Number(pending.attempts || 0) + 1;
  if (pending.attempts > 5) {
    map.delete(username);
    return false;
  }
  const valid = verifySmsCode(code, pending.nonce, pending.digest);
  if (valid) map.delete(username);
  return valid;
}

let overviewStorageCache = null;
let overviewStorageCacheAt = 0;
let overviewStorageRefresh = null;
const OVERVIEW_STORAGE_TTL_MS = 15000;

function quickStorageSummary(filesystems = []) {
  const candidates = filesystems
    .filter(item => Number(item.totalBytes) > 0)
    .filter(item => !['/boot', '/boot/efi'].includes(item.mountPoint))
    .sort((a, b) => Number(b.totalBytes || 0) - Number(a.totalBytes || 0));
  const preferred = candidates.find(item => /^\/(?:mnt|media|srv|data|storage)(?:\/|$)/.test(item.mountPoint))
    || candidates.find(item => item.mountPoint === '/')
    || candidates[0]
    || null;
  const usableStorage = preferred ? {
    totalBytes: Number(preferred.totalBytes) || 0,
    availableBytes: Number(preferred.availableBytes) || 0,
    usedBytes: Number(preferred.usedBytes) || 0,
    usedPercent: Number(preferred.usedPercent) || 0,
    count: preferred ? 1 : 0,
    provisional: true
  } : { totalBytes: 0, availableBytes: 0, usedBytes: 0, usedPercent: 0, count: 0, provisional: true };
  return {
    disks: [],
    attachedVolumes: [],
    zfs: { available: false, canManageDatasets: false, pools: [], datasets: [] },
    virtualStorage: usableStorage,
    usableStorage,
    poolSummary: null,
    configuredPools: [],
    availableSources: [],
    detectedDisks: [],
    contentTypes: [],
    provisional: true
  };
}

async function refreshOverviewStorage(force = false) {
  const now = Date.now();
  if (!force && overviewStorageCache && now - overviewStorageCacheAt < OVERVIEW_STORAGE_TTL_MS) return overviewStorageCache;
  if (overviewStorageRefresh) return overviewStorageRefresh;
  overviewStorageRefresh = (async () => {
    try {
      const [storage, storagePools] = await Promise.all([getStorageInventory(), listStoragePools()]);
      storage.usableStorage = storagePools.visibleSummary || storage.usableStorage;
      storage.poolSummary = storagePools.summary;
      storage.configuredPools = storagePools.pools || [];
      storage.availableSources = storagePools.availableSources || [];
      storage.detectedDisks = storagePools.detectedDisks || storage.disks || [];
      storage.contentTypes = storagePools.contentTypes || [];
      storage.provisional = false;
      overviewStorageCache = storage;
      overviewStorageCacheAt = Date.now();
      return storage;
    } finally {
      overviewStorageRefresh = null;
    }
  })();
  return overviewStorageRefresh;
}

function warmOverviewStorage() {
  refreshOverviewStorage().catch(() => null);
}

let runtimeInventoryCache = null;
let runtimeInventoryCacheAt = 0;
let runtimeInventoryRefresh = null;
const RUNTIME_INVENTORY_TTL_MS = 30000;

function invalidateRuntimeInventory() {
  runtimeInventoryCache = null;
  runtimeInventoryCacheAt = 0;
}

async function getRuntimeInventoryCached(force = false) {
  const now = Date.now();
  const fresh = runtimeInventoryCache && now - runtimeInventoryCacheAt < RUNTIME_INVENTORY_TTL_MS;
  if (!force && fresh) return runtimeInventoryCache;

  const refresh = () => {
    if (!runtimeInventoryRefresh) {
      runtimeInventoryRefresh = (async () => {
        try {
          const value = await runtimeInventory();
          runtimeInventoryCache = value;
          runtimeInventoryCacheAt = Date.now();
          return value;
        } finally {
          runtimeInventoryRefresh = null;
        }
      })();
    }
    return runtimeInventoryRefresh;
  };

  // Stale-while-revalidate: once an inventory exists, never make ordinary
  // navigation wait for libvirt/Docker/storage discovery again.
  if (!force && runtimeInventoryCache) {
    refresh().catch(() => null);
    return runtimeInventoryCache;
  }
  return refresh();
}


async function containerReadyForPublication(id) {
  let started = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const inventory = await localContainerInventory();
    const item = (inventory.containers || []).find(entry => String(entry.id || entry.name) === id);
    if (!item) throw Object.assign(new Error('Container was not found.'), { status: 404 });
    const running = String(item.status || '').toLowerCase() === 'running';
    const targetHost = item.ipv4 || (item.addresses || []).find(address => !String(address).includes(':'));
    if (running && targetHost) return { item, targetHost, started };
    if (!running && !started) {
      await localManageContainer(id, 'start');
      started = true;
    }
    await pause(1000);
  }
  throw Object.assign(new Error('The container started but did not receive an IPv4 address. Check its Network settings and try again.'), { status: 409 });
}

function containerUsesPrivateNat(item) {
  const network = String(item?.network || '');
  const ipv4 = String(item?.ipv4 || (item?.addresses || []).find(address => !String(address).includes(':')) || '');
  return /^(?:lightnas0|lxcbr0)$/i.test(network)
    || /^10\.77\.0\.(?:\d{1,3})$/.test(ipv4);
}

async function configureProxyFallback(detected, item, requestedHostPort = 0) {
  const existing = containerPublisher.forContainer(detected.id);
  const preferred = Number(requestedHostPort)
    || (existing?.mode === 'proxy' ? Number(existing.hostPort) : 0)
    || (detected.targetPort >= 1024 && detected.targetPort !== 3080 ? detected.targetPort : (detected.scheme === 'https' ? 8443 : 8080));
  const candidates = [preferred, ...Array.from({ length: 12 }, (_, index) => preferred + index + 1)]
    .filter(port => Number.isInteger(port) && port >= 1024 && port <= 65535 && port !== 3080);

  let lastError;
  for (const hostPort of [...new Set(candidates)]) {
    try {
      const publication = await containerPublisher.configure({ ...detected, mode: 'proxy', hostPort });
      try {
        await localNetworkAction({ action: 'firewall-add', decision: 'allow', protocol: 'tcp', port: publication.hostPort, source: '' });
      } catch (error) {
        await containerPublisher.remove(publication.id);
        throw error;
      }
      return publication;
    } catch (error) {
      lastError = error;
      if (!/already (?:published|in use)/i.test(error.message || '')) throw error;
    }
  }
  throw lastError || Object.assign(new Error('No available LightNAS port could be assigned to this application.'), { status: 409 });
}

async function automaticContainerApplication(id, { preferredPort = 0, requestedHostPort = 0, attempts = 1 } = {}) {
  const ready = await containerReadyForPublication(id);
  let detected = null;
  const totalAttempts = Math.max(1, Math.min(20, Number(attempts) || 1));
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    detected = await discoverContainerApplication({
      id,
      targetHost: ready.targetHost,
      preferredPort,
      runCommand: localContainerCommand
    }).catch(() => null);
    if (detected) break;
    if (attempt + 1 < totalAttempts) await pause(1000);
  }
  if (!detected && containerUsesPrivateNat(ready.item)) {
    detected = await probeContainerWebApplication({
      id,
      targetHost: ready.targetHost,
      preferredPort
    }).catch(error => {
      console.warn(`Host-side web probe failed for ${id}: ${error.message}`);
      return null;
    });
  }
  if (!detected) {
    console.warn(`No HTTP/HTTPS application detected for ${id} at ${ready.targetHost}.`);
    return { ...ready, publication: null };
  }

  const previous = containerPublisher.forContainer(id);
  let publication;
  if (containerUsesPrivateNat(ready.item)) {
    publication = await configureProxyFallback(detected, ready.item, requestedHostPort);
  } else {
    publication = await containerPublisher.configure(detected);
    if (previous?.mode === 'proxy' && previous.hostPort) {
      await localNetworkAction({ action: 'firewall-remove-port', protocol: 'tcp', port: previous.hostPort }).catch(() => null);
    }
  }
  return { ...ready, publication };
}

let publicationReconcileRunning = false;
async function reconcilePrivateNatPublications() {
  if (publicationReconcileRunning) return;
  publicationReconcileRunning = true;
  try {
    const inventory = await localContainerSummary();
    const candidates = (inventory.containers || []).filter(item => {
      const id = String(item.id || item.name || '');
      const running = /running|active/i.test(String(item.status || ''));
      return id && running && containerUsesPrivateNat(item);
    });
    for (const item of candidates) {
      const id = String(item.id || item.name || '');
      const existing = containerPublisher.forContainer(id);
      // A stored publication can outlive its listener or come from an older
      // direct-access configuration. Private-NAT guests must always be
      // reachable through a live host-side proxy, so stale/direct records are
      // removed and re-detected rather than causing reconciliation to skip.
      if (existing?.mode === 'proxy' && containerPublisher.isListening?.(existing.hostPort, id)) continue;
      if (existing) {
        await containerPublisher.remove(id).catch(error => {
          console.warn(`Unable to clear stale application publication for ${id}: ${error.message}`);
        });
      }
      await automaticContainerApplication(id, { attempts: 1 }).catch(error => {
        console.warn(`Automatic application publishing failed for ${id}: ${error.message}`);
      });
    }
  } finally {
    publicationReconcileRunning = false;
  }
}

// Native containers can finish booting their web application long after LXC
// itself reports RUNNING. Re-scan private-NAT guests so applications become
// reachable through the LightNAS LAN address without manual port forwarding.
const publicationReconcileTimer = setInterval(() => {
  reconcilePrivateNatPublications().catch(() => null);
}, 15000);
publicationReconcileTimer.unref?.();
queueMicrotask(() => reconcilePrivateNatPublications().catch(() => null));

export const PERMISSIONS = Object.freeze([
  'nav.home', 'nav.storage', 'nav.pools', 'nav.files', 'nav.shares', 'nav.backups',
  'nav.apps', 'nav.ai', 'nav.containers', 'nav.vms', 'nav.network', 'nav.firewall', 'nav.integrations',
  'nav.users', 'nav.permissions', 'nav.smtp', 'nav.settings', 'nav.analytics', 'nav.capabilities', 'nav.admin',
  'overview.view',
  'files.view.own', 'files.own', 'files.read', 'files.write', 'files.download', 'files.delete', 'media.convert',
  'storage.view', 'storage.manage', 'pools.view', 'shares.view', 'shares.manage',
  'apps.view', 'apps.manage', 'containers.view', 'containers.manage', 'vms.view', 'vms.manage',
  'network.view', 'network.manage', 'firewall.view', 'firewall.manage', 'integrations.view', 'integrations.manage',
  'containers.console', 'vms.console', 'backup.manage', 'audit.view',
  'monitoring.view', 'capabilities.view', 'system.view', 'system.shell',
  'users.manage', 'smtp.manage',
  'settings.general.manage', 'settings.password.manage', 'security.mfa.manage',
  'settings.software.view', 'settings.software.manage',
  'settings.manage', 'admin.view'
]);
const DEFAULT_USER_PERMISSIONS = Object.freeze(['files.view.own', 'files.own']);
const DEFAULT_USER_STORAGE_QUOTA_BYTES = 5 * 1024 * 1024 * 1024;

const videoPreviewCacheRoot = join(dirname(process.env.NAS_DATA_FILE || 'data/state.json'), 'video-previews');
const videoPreviewJobs = new Map();

async function cachedVideoPreview(relative) {
  const source = await downloadFile(relative);
  await mkdir(videoPreviewCacheRoot, { recursive: true, mode: 0o700 });
  const key = createHash('sha256')
    .update(`${relative}:${source.size}:${source.mtimeMs || 0}:h264-aac-mobile-v3`)
    .digest('hex');
  const output = join(videoPreviewCacheRoot, `${key}.mp4`);

  try {
    const info = await stat(output);
    if (info.isFile() && info.size > 1024) return { path: output, size: info.size };
  } catch {}

  if (!videoPreviewJobs.has(key)) {
    const job = (async () => {
      const temp = `${output}.${process.pid}.${Date.now()}.tmp`;
      let stderr = '';
      try {
        await new Promise((resolveJob, rejectJob) => {
          const ffmpeg = spawn('ffmpeg', [
            '-nostdin', '-hide_banner', '-loglevel', 'error',
            '-fflags', '+genpts',
            '-i', source.path,
            '-map', '0:v:0', '-map', '0:a:0?',
            '-sn', '-dn',
            '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p',
            '-c:v', 'libx264',
            '-profile:v', 'main',
            '-level:v', '4.1',
            '-preset', 'ultrafast',
            '-crf', '28',
            '-g', '48',
            '-keyint_min', '48',
            '-sc_threshold', '0',
            '-c:a', 'aac',
            '-profile:a', 'aac_low',
            '-b:a', '128k',
            '-ar', '48000',
            '-ac', '2',
            '-avoid_negative_ts', 'make_zero',
            '-movflags', '+faststart',
            '-f', 'mp4',
            '-y', temp
          ], { stdio: ['ignore', 'ignore', 'pipe'] });
          ffmpeg.stderr.on('data', chunk => {
            if (stderr.length < 16384) stderr += chunk.toString('utf8');
          });
          ffmpeg.on('error', rejectJob);
          ffmpeg.on('close', code => {
            if (code === 0) resolveJob();
            else rejectJob(new Error(stderr.trim() || `FFmpeg could not decode or transcode this video (exit ${code}).`));
          });
        });
        const info = await stat(temp);
        if (!info.isFile() || info.size <= 1024) throw new Error('The compatible video preview was empty.');
        await rename(temp, output);
      } catch (error) {
        await rm(temp, { force: true }).catch(() => {});
        throw Object.assign(error, { status: 409 });
      }
    })().finally(() => videoPreviewJobs.delete(key));
    videoPreviewJobs.set(key, job);
  }

  await videoPreviewJobs.get(key);
  const info = await stat(output);
  return { path: output, size: info.size };
}

const warmImageExtensions = new Set([
  '.jpg','.jpeg','.png','.gif','.webp','.bmp','.svg','.avif',
  '.heic','.heif','.raw','.dng','.cr2','.cr3','.nef','.nrw','.arw','.srf','.sr2','.raf','.orf','.rw2','.pef','.srw','.x3f'
]);
const warmVideoExtensions = new Set([
  '.mp4','.m4v','.mov','.qt','.webm','.ogv','.mkv','.avi','.wmv','.asf','.flv','.f4v',
  '.mpeg','.mpg','.mpe','.m2v','.mts','.m2ts','.m2t','.ts','.3gp','.3g2','.vob','.mxf',
  '.rm','.rmvb','.divx','.mod','.tod','.dat'
]);
const thumbnailWarmQueue = [];
const thumbnailWarmQueued = new Set();
const videoWarmQueue = [];
const videoWarmQueued = new Set();
let thumbnailWarmActive = 0;
let videoWarmActive = 0;

function pumpThumbnailWarmQueue() {
  while (thumbnailWarmActive < 2 && thumbnailWarmQueue.length) {
    const relative = thumbnailWarmQueue.shift();
    thumbnailWarmQueued.delete(relative);
    thumbnailWarmActive += 1;
    (async () => {
      try {
        await thumbnailFor(relative);
        await thumbnailFor(relative, { preview:true });
      } catch {}
      finally {
        thumbnailWarmActive -= 1;
        pumpThumbnailWarmQueue();
      }
    })();
  }
}

function pumpVideoWarmQueue() {
  while (videoWarmActive < 1 && videoWarmQueue.length) {
    const relative = videoWarmQueue.shift();
    videoWarmQueued.delete(relative);
    videoWarmActive += 1;
    cachedVideoPreview(relative).catch(() => {}).finally(() => {
      videoWarmActive -= 1;
      pumpVideoWarmQueue();
    });
  }
}

function enqueueMediaWarm(relative) {
  const extension = extname(relative).toLowerCase();
  if ((warmImageExtensions.has(extension) || warmVideoExtensions.has(extension)) && !thumbnailWarmQueued.has(relative)) {
    thumbnailWarmQueued.add(relative);
    thumbnailWarmQueue.push(relative);
    pumpThumbnailWarmQueue();
  }
  if (warmVideoExtensions.has(extension) && !videoWarmQueued.has(relative)) {
    videoWarmQueued.add(relative);
    videoWarmQueue.push(relative);
    pumpVideoWarmQueue();
  }
}

function streamRangedMedia(req, res, file, mime, cacheControl = 'private, max-age=86400') {
  const range = String(req.headers.range || '');
  const headers = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': csp
  };

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${file.size}` });
      res.end();
      return;
    }
    let start = match[1] ? Number(match[1]) : null;
    let end = match[2] ? Number(match[2]) : null;
    if (start === null && end !== null) {
      const suffix = Math.max(0, Math.min(end, file.size));
      start = Math.max(0, file.size - suffix);
      end = file.size - 1;
    } else {
      start ??= 0;
      end ??= file.size - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= file.size) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${file.size}` });
      res.end();
      return;
    }
    end = Math.min(end, file.size - 1);
    res.writeHead(206, {
      ...headers,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${file.size}`
    });
    createReadStream(file.path, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...headers, 'Content-Length': file.size });
  createReadStream(file.path).pipe(res);
}


store.setActivityListener(async event => {
  await deliverEvent(store.state, event);
  await store.save();
});

const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.avif': 'image/avif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v', '.ogv': 'video/ogg', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv', '.mpeg': 'video/mpeg', '.mpg': 'video/mpeg', '.m2v': 'video/mpeg',
  '.mts': 'video/mp2t', '.m2ts': 'video/mp2t', '.ts': 'video/mp2t', '.3gp': 'video/3gpp', '.3g2': 'video/3gpp2', '.vob': 'video/mpeg',
  '.raw': 'image/x-raw', '.dng': 'image/x-adobe-dng', '.cr2': 'image/x-canon-cr2', '.cr3': 'image/x-canon-cr3',
  '.nef': 'image/x-nikon-nef', '.nrw': 'image/x-nikon-nrw', '.arw': 'image/x-sony-arw', '.raf': 'image/x-fuji-raf',
  '.orf': 'image/x-olympus-orf', '.rw2': 'image/x-panasonic-rw2', '.pef': 'image/x-pentax-pef', '.srw': 'image/x-samsung-srw',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8', '.ini': 'text/plain; charset=utf-8', '.conf': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf'
};
const csp = "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-src 'self' blob:; connect-src 'self' ws: wss:; worker-src 'self' blob:; font-src 'self' data:";
const embeddedConsoleCsp = csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'");

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': csp, ...headers
  });
  res.end(payload);
}

async function bodyJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 128 * 1024) throw Object.assign(new Error('Request is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid JSON object.');
    return input;
  } catch {
    throw Object.assign(new Error('Invalid JSON.'), { status: 400 });
  }
}

async function bodyBuffer(req, maxBytes, tooLargeMessage = 'Uploaded profile image is too large.') {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error(tooLargeMessage), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function avatarPath(username, extension) {
  return join(profileRoot, `${username}.${extension}`);
}

function validProfileImage(data, extension) {
  if (!Buffer.isBuffer(data) || data.length < 12) return false;
  if (extension === 'jpg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (extension === 'png') return data.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if (extension === 'webp') return data.subarray(0,4).toString('ascii') === 'RIFF' && data.subarray(8,12).toString('ascii') === 'WEBP';
  return false;
}

function requestIsSecure(req) {
  return requestUsesHttps(req, process.env.LIGHTNAS_TRUSTED_PROXY_IPS);
}

function sessionCookie(req, token, maxAge = 43200) {
  const value = token ? encodeURIComponent(token) : '';
  return `nas_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${requestIsSecure(req) ? '; Secure' : ''}`;
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map(item => {
    const [key, ...value] = item.trim().split('=');
    return [key, decodeURIComponent(value.join('='))];
  }));
}

function localContext(req) {
  const session = sessions.get(cookies(req).nas_session);
  if (!session || !store.state.config) return null;
  const account = session.username === store.state.config.username ? store.state.config : store.state.users.find(user => user.username === session.username);
  if (!account || account.disabled) return null;
  const isAdmin = session.username === store.state.config.username;
  return {
    session,
    username: session.username,
    account,
    isAdmin,
    apiToken: null,
    permissions: effectivePermissions({ state: store.state, username: session.username, account, isAdmin, allowed: PERMISSIONS, defaults: DEFAULT_USER_PERMISSIONS })
  };
}

function requestContext(req) {
  const local = localContext(req);
  if (local) return local;
  const token = authenticateApiToken(store.state, req.headers.authorization, PERMISSIONS);
  if (!token) return null;
  queueMicrotask(() => store.save().catch(() => {}));
  return { session: null, ...token };
}

function requireSession(req, res) {
  const context = requestContext(req);
  if (!context) {
    send(res, 401, { error: 'Authentication required.' });
    return null;
  }
  return context;
}

const SIDEBAR_PERMISSION_EQUIVALENTS = Object.freeze({
  'overview.view':'nav.home',
  'files.view.own':'nav.files',
  'storage.view':'nav.storage',
  'pools.view':'nav.pools',
  'shares.view':'nav.shares',
  'apps.view':'nav.apps',
  'containers.view':'nav.containers',
  'vms.view':'nav.vms',
  'network.view':'nav.network',
  'firewall.view':'nav.firewall',
  'integrations.view':'nav.integrations',
  'monitoring.view':'nav.analytics',
  'capabilities.view':'nav.capabilities',
  'admin.view':'nav.admin'
});

function hasPermission(permissionSet, permission) {
  return permissionSet.includes(permission) || permissionSet.includes(SIDEBAR_PERMISSION_EQUIVALENTS[permission]);
}

function requirePermission(res, permissionSet, permission) {
  if (hasPermission(permissionSet, permission)) return true;
  send(res, 403, { error: `Permission required: ${permission}.` });
  return false;
}

function requireAnyPermission(res, permissionSet, choices) {
  if (choices.some(permission => hasPermission(permissionSet, permission))) return true;
  send(res, 403, { error: `Permission required: ${choices.join(' or ')}.` });
  return false;
}

function privateFileScope(context, globalPermissions = []) {
  if (context.isAdmin) return '';
  // A signed-in local user with files.own is always confined to their own
  // library, even if another file permission is added later. This prevents
  // accidental cross-user visibility through an overly broad permission set.
  if (!context.apiToken && (context.permissions.includes('files.view.own') || context.permissions.includes('files.own'))) return `Users/${context.username}`;
  if (globalPermissions.some(permission => context.permissions.includes(permission))) return '';
  return null;
}

function scopedFilePath(context, relative, globalPermissions = []) {
  const scope = privateFileScope(context, globalPermissions);
  if (scope === null) return null;
  const clean = String(relative || '').replace(/^\/+|\/+$/g, '');
  return scope ? [scope, clean].filter(Boolean).join('/') : clean;
}

function requireOwner(res, context) {
  if (context.isAdmin && !context.apiToken) return true;
  send(res, 403, { error: 'Appliance owner access required.' });
  return false;
}

function validateSetup(input) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{1,31}$/.test(input.deviceName || '')) return 'Device name must contain 2–32 letters, numbers, or hyphens.';
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(input.username || '')) return 'Administrator username must contain 3–32 valid characters.';
  if (typeof input.password !== 'string' || input.password.length < 4) return 'Password must contain at least 4 characters.';
  return null;
}

function validMembers(value) {
  if (!Array.isArray(value)) return [];
  const known = new Set(store.state.users.map(user => user.username));
  return [...new Set(value.filter(username => known.has(username)))];
}

function groupPublic(group) {
  return {
    id: group.id,
    name: group.name,
    description: group.description || '',
    permissions: normalizePermissions(group.permissions, PERMISSIONS, []),
    members: validMembers(group.members),
    createdAt: group.createdAt
  };
}

function userPublic(user) {
  const groups = groupsForUser(store.state, user.username);
  return {
    username: user.username,
    createdAt: user.createdAt,
    disabled: Boolean(user.disabled),
    totpEnabled: Boolean(user.totpEnabled),
    storageQuotaBytes: Number(user.storageQuotaBytes) > 0 ? Number(user.storageQuotaBytes) : DEFAULT_USER_STORAGE_QUOTA_BYTES,
    showDeviceName: Boolean(user.showDeviceName),
    permissions: normalizePermissions(user.permissions, PERMISSIONS, []),
    effectivePermissions: effectivePermissions({ state: store.state, username: user.username, account: user, isAdmin: false, allowed: PERMISSIONS, defaults: DEFAULT_USER_PERMISSIONS }),
    groups: groups.map(group => ({ id: group.id, name: group.name }))
  };
}

function applyUserGroups(username, groupIds) {
  if (!Array.isArray(groupIds)) return;
  const selected = new Set(groupIds.filter(id => store.state.groups.some(group => group.id === id)));
  for (const group of store.state.groups) {
    group.members ||= [];
    const has = group.members.includes(username);
    const should = selected.has(group.id);
    if (should && !has) group.members.push(username);
    if (!should && has) group.members = group.members.filter(member => member !== username);
  }
}

async function managedSharesForAdmin(host,isAdmin){if(!isAdmin)return [];try{return (await storageAgentJson('/v1/shares',undefined,500)).map(share=>publicManagedShare(share,host));}catch{return [];}}

// Saved colors remain authoritative; installations without overrides follow the logo palette.
function usesDefaultBranding(config = {}) {
  return !['accentColor', 'sidebarColor', 'contentColor', 'sidebarTextColor', 'contentTextColor',
    'primaryButtonColor', 'loginButtonColor', 'topbarColor', 'panelColor', 'inputColor',
    'performanceTabsColor', 'performanceTabsActiveColor', 'performanceTabsTextColor']
    .some(key => /^#[0-9a-f]{6}$/i.test(String(config[key] || '')));
}

async function api(req, res, url, checkS3BackupDestination, s3BackupApproval, takeoutJob, clusterWorkspacePreview = false) {
  if (req.method === 'GET' && url.pathname === '/api/status') return send(res, 200, { version: SOFTWARE_VERSION, setupRequired: !store.state.config });
  if (req.method === 'GET' && url.pathname === '/api/branding') {
    const config = store.state.config || {};
    return send(res, 200, {
      brandName: config.brandName || 'LightNAS',
      logoMode: config.logoMode === 'text' ? 'text' : 'picture',
      logo: true,
      customLogo: Boolean(config.logoExt),
      customFavicon: Boolean(config.faviconExt),
      defaultBranding: usesDefaultBranding(config),
      accentColor: /^#[0-9a-f]{6}$/i.test(String(config.accentColor || '')) ? config.accentColor : '#00b83f',
      sidebarColor: /^#[0-9a-f]{6}$/i.test(String(config.sidebarColor || '')) ? config.sidebarColor : '#ffffff',
      contentColor: /^#[0-9a-f]{6}$/i.test(String(config.contentColor || '')) ? config.contentColor : '#f4f7f4',
      sidebarTextColor: /^#[0-9a-f]{6}$/i.test(String(config.sidebarTextColor || '')) ? config.sidebarTextColor : '#242b32',
      contentTextColor: /^#[0-9a-f]{6}$/i.test(String(config.contentTextColor || '')) ? config.contentTextColor : '#242b32',
      primaryButtonColor: /^#[0-9a-f]{6}$/i.test(String(config.primaryButtonColor || '')) ? config.primaryButtonColor : (config.accentColor || '#00b83f'),
      loginButtonColor: /^#[0-9a-f]{6}$/i.test(String(config.loginButtonColor || '')) ? config.loginButtonColor : (config.primaryButtonColor || config.accentColor || '#00b83f'),
      topbarColor: /^#[0-9a-f]{6}$/i.test(String(config.topbarColor || '')) ? config.topbarColor : (config.contentColor || '#f4f7f4'),
      panelColor: /^#[0-9a-f]{6}$/i.test(String(config.panelColor || '')) ? config.panelColor : (config.contentColor || '#ffffff'),
      inputColor: /^#[0-9a-f]{6}$/i.test(String(config.inputColor || '')) ? config.inputColor : '#f9fbfd',
      performanceTabsColor: /^#[0-9a-f]{6}$/i.test(String(config.performanceTabsColor || '')) ? config.performanceTabsColor : (config.panelColor || '#ffffff'),
      performanceTabsActiveColor: /^#[0-9a-f]{6}$/i.test(String(config.performanceTabsActiveColor || '')) ? config.performanceTabsActiveColor : (config.accentColor || '#00b83f'),
      performanceTabsTextColor: /^#[0-9a-f]{6}$/i.test(String(config.performanceTabsTextColor || '')) ? config.performanceTabsTextColor : (config.contentTextColor || '#242b32')
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/setup') {
    if (store.state.config) return send(res, 409, { error: 'This appliance is already configured.' });
    const input = await bodyJson(req);
    const problem = validateSetup(input);
    if (problem) return send(res, 400, { error: problem });
    const passwordHash = await hashPassword(input.password);
    // Hashing yields: another setup request may have claimed ownership.
    if (store.state.config) return send(res, 409, { error: 'This appliance is already configured.' });
    store.state.config = {
      deviceName: input.deviceName,
      username: input.username,
      passwordHash,
      timezone: input.timezone || 'UTC',
      createdAt: new Date().toISOString(),
      instanceId: randomUUID(),
      totpEnabled: false
    };
    try {
      const timeSync = await localSetTimezone(store.state.config.timezone);
      store.state.config.timezone = timeSync.timezone || store.state.config.timezone;
    } catch (error) {
      store.addActivity('time', `Time-zone synchronization needs attention: ${error.message}`, 'warning');
    }
    store.addActivity('setup', `Appliance ${input.deviceName} was configured.`, 'success');
    await store.save();
    try {
      await localSyncShareAdministrator({
        username: input.username,
        password: input.password,
        shares: []
      });
    } catch (error) {
      store.addActivity('share', `SMB administrator sync needs attention: ${error.message}`, 'warning');
      await store.save();
    }
    let readiness = null;
    try { readiness = await localApplianceRepair(); }
    catch (error) {
      store.addActivity('health', `Initial appliance self-configuration needs attention: ${error.message}`, 'warning');
      await store.save();
    }
    const token = sessions.create(input.username);
    return send(res, 201, { ok: true, readiness }, { 'Set-Cookie': sessionCookie(req, token) });
  }

  if (req.method === 'GET' && url.pathname === '/api/login/options') {
    if (!store.state.config) return send(res, 200, { configured: false, methods: [] });
    const username = String(url.searchParams.get('username') || '').trim();
    const account = username === store.state.config.username ? store.state.config : store.state.users.find(user => user.username === username);
    if (!account || account.disabled) return send(res, 200, { configured: true, methods: [] });
    return send(res, 200, { configured: true, methods: enabledMfaMethods(account), smsDestination: smsVerificationEnabled() && account.smsMfa?.enabled ? maskPhone(account.smsMfa.phone) : null });
  }

  if (req.method === 'POST' && url.pathname === '/api/login/sms/send') {
    if (!smsVerificationEnabled()) return send(res, 404, { error: 'SMS verification is disabled.' });
    if (!store.state.config) return send(res, 409, { error: 'Complete setup first.' });
    const input = await bodyJson(req);
    const username = String(input.username || '');
    const account = await accountForPassword(username, input.password, req);
    if (!account) return send(res, 401, { error: 'Username or password is incorrect.' });
    if (!account.smsMfa?.enabled) return send(res, 409, { error: 'SMS verification is not enabled for this account.' });
    const lastSent = Number(smsSendThrottle.get(username) || 0);
    if (Date.now() - lastSent < 30000) return send(res, 429, { error: 'Wait 30 seconds before requesting another SMS code.' });
    const code = issueSmsChallenge(pendingSmsLogins, username, null);
    try {
      await sendLightNasSms({ phone: account.smsMfa.phone, message: `Your LightNAS verification code is ${code}. It expires in 5 minutes.`, purpose: 'login' });
    } catch (error) {
      pendingSmsLogins.delete(username);
      throw error;
    }
    smsSendThrottle.set(username, Date.now());
    return send(res, 200, { ok: true, sentTo: maskPhone(account.smsMfa.phone), expiresInSeconds: 300 });
  }

  if (req.method === 'POST' && url.pathname === '/api/login/passkey/options') {
    if (!store.state.config) return send(res, 409, { error: 'Complete setup first.' });
    const input = await bodyJson(req);
    const username = String(input.username || '');
    const account = await accountForPassword(username, input.password, req);
    if (!account) return send(res, 401, { error: 'Username or password is incorrect.' });
    if (!Array.isArray(account.passkeys) || !account.passkeys.length) return send(res, 409, { error: 'No passkey is registered for this account.' });
    const rpId = relyingParty(req);
    const challenge = mfaChallenge();
    pendingPasskeyLogins.set(username, { challenge, rpId, expiresAt: Date.now() + PASSKEY_CHALLENGE_TTL_MS });
    return send(res, 200, {
      challenge,
      rpId,
      timeout: 60000,
      allowCredentials: account.passkeys.map(item => ({ type: 'public-key', id: item.id }))
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/login/passkey/verify') {
    if (!store.state.config) return send(res, 409, { error: 'Complete setup first.' });
    const input = await bodyJson(req);
    const username = String(input.username || '');
    const account = username === store.state.config.username ? store.state.config : store.state.users.find(user => user.username === username);
    const pending = pendingValue(pendingPasskeyLogins, username);
    if (!account || account.disabled || !pending) return send(res, 401, { error: 'Passkey sign-in expired. Start again.' });
    const credential = (account.passkeys || []).find(item => item.id === String(input.response?.id || ''));
    if (!credential || !verifyAssertion({ response: input.response, credential, expectedChallenge: pending.challenge, rpId: pending.rpId })) {
      return send(res, 401, { error: 'Passkey verification failed.' });
    }
    pendingPasskeyLogins.delete(username);
    const token = sessions.create(username);
    store.addActivity('login', `${username} signed in with a passkey.`, 'info');
    await store.save();
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token) });
  }

  if (req.method === 'POST' && url.pathname === '/api/login') {
    if (!store.state.config) return send(res, 409, { error: 'Complete setup first.' });
    const input = await bodyJson(req);
    const username = String(input.username || '');
    const account = await accountForPassword(username, input.password, req);
    if (!account) return send(res, 401, { error: 'Username or password is incorrect.' });

    const methods = enabledMfaMethods(account);
    if (methods.length) {
      const method = String(input.mfaMethod || '');
      let verified = false;
      if (method === 'totp' && methods.includes('totp')) {
        verified = Boolean(account.totpSecret && verifyTotp(account.totpSecret, input.totp));
      } else if (method === 'sms' && methods.includes('sms')) {
        verified = verifyPendingSms(pendingSmsLogins, username, input.smsCode);
      } else if (method === 'passkey' && methods.includes('passkey')) {
        return send(res, 401, { error: 'Use the Passkey / security key button to complete verification.', mfaRequired: true, methods });
      }
      if (!verified) {
        return send(res, 401, {
          error: method ? 'Verification code is missing, expired, or invalid.' : 'Additional verification is required.',
          mfaRequired: true,
          methods
        });
      }
    }

    if (username === store.state.config.username) {
      try {
        await localSyncShareAdministrator({
          username,
          password: input.password,
          shares: store.state.shares.map(share => ({
            id:String(share.id || ''),
            name:String(share.name || ''),
            protocol:String(share.protocol || ''),
            username:String(share.username || '')
          }))
        });
      } catch (error) {
        console.warn('SMB administrator synchronization deferred:', error.message);
      }
    }
    const token = sessions.create(username);
    store.addActivity('login', `${username} signed in.`, 'info');
    await store.save();
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token) });
  }

  if (req.method === 'POST' && url.pathname === '/api/logout') {
    sessions.delete(cookies(req).nas_session);
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
  }

  if (req.method === 'GET' && url.pathname === '/api/branding/favicon') {
    const ext = store.state.config?.faviconExt;
    if (!ext) {
      const data = await readFile(join(publicRoot, 'assets/lightnas-logo.png'));
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
      return res.end(data);
    }
    const type = { png: 'image/png', ico: 'image/x-icon' }[ext];
    if (!type) return send(res, 404, { error: 'Invalid favicon configuration.' });
    try {
      const data = await readFile(join(brandingRoot, 'favicon.' + ext));
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp });
      return res.end(data);
    } catch (error) {
      if (error.code === 'ENOENT') return send(res, 404, { error: 'Favicon unavailable.' });
      throw error;
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/branding/logo') {
    if (!store.state.config?.logoExt) {
      const data = await readFile(join(publicRoot, 'assets/lightnas-logo.png'));
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' });
      return res.end(data);
    }
    const extension = store.state.config.logoExt;
    const path = join(brandingRoot, `logo.${extension}`);
    const type = extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg';
    try {
      const data = await readFile(path);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp });
      return res.end(data);
    } catch (error) {
      if (error.code === 'ENOENT') return send(res, 404, { error: 'Custom logo is unavailable.' });
      throw error;
    }
  }

  const context = requireSession(req, res);
  if (!context) return;
  const { username, account, isAdmin, permissions } = context;

  if ((req.method === 'GET' && url.pathname === '/api/photos/import/takeout') ||
      (req.method === 'POST' && ['/api/photos/import/takeout/start','/api/photos/import/takeout/cancel'].includes(url.pathname))) {
    if (!isAdmin || context.apiToken || !context.session) return send(res,403,{error:'Administrator session required.'});
    res.setHeader('Cache-Control','no-store');
    if (req.method === 'GET') return send(res,200,takeoutJob ? {available:true,...takeoutJob.snapshot()} : {available:false,state:'not-configured'});
    if (!takeoutJob) return send(res,409,{error:'Google Photos import is not configured.'});
    const result = takeoutJob[url.pathname.endsWith('/start') ? 'start' : 'cancel'](await bodyJson(req));
    return send(res,result.status,result.body);
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/compliance') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    const report = complianceReadiness(url.searchParams.get('profile') || '', {
      ownerMfa: enabledMfaMethods(account).length > 0,
      directTls: req.socket.encrypted === true,
      negotiatedTls: req.socket.encrypted === true ? req.socket.getProtocol?.() : null,
      updateTrustConfigured: Boolean(process.env.LIGHTNAS_UPDATE_MANIFEST_URL?.trim() && process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE?.trim()),
      activityCount: Array.isArray(store.state.activity) ? store.state.activity.length : null,
      backupCount: Array.isArray(store.state.backupJobs) ? store.state.backupJobs.length : null
    });
    if (!report) return send(res,400,{error:'Choose a supported compliance profile.'});
    res.setHeader('Cache-Control','no-store');
    return send(res,200,report);
  }

  if (url.pathname === '/api/migration/datasets/preflight' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,await preflightDatasetTransfer(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/shares/preflight' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 200, checkShareMigration(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/destination-check' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 200, await checkMigrationDestinations(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/lxc/restore-review' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,await reviewVerifiedLxcRestore(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/lxc/restore-plan' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,await planVerifiedLxcRestore(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/lxc/preflight' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    const input = await bodyJson(req);
    return send(res, 200, await inspectVerifiedLxcArchive(input.jobId));
  }
  if (url.pathname === '/api/migration/convert' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 202, await convertVerifiedDisk(await bodyJson(req)));
  }
  if (url.pathname.startsWith('/api/migration/conversions/') && req.method === 'GET') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    const id=url.pathname.slice('/api/migration/conversions/'.length);
    if (!/^[a-f0-9-]{36}$/i.test(id)) return send(res,400,{error:'Invalid conversion identifier'});
    return send(res,200,conversionStatus(id));
  }
  if (url.pathname === '/api/migration/vm/verify' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 200, await verifyOfflineVm(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/vm/define' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 201, await importVerifiedVm(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/resumable' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,201,await createResumableImport(await bodyJson(req)));
  }
  const resumeMatch=url.pathname.match(/^\/api\/migration\/resumable\/([a-f0-9-]{36})(?:\/(chunk|finalize|cancel))?$/i);
  if(resumeMatch) {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    const [,id,action]=resumeMatch;
    if(!action && req.method==='GET')return send(res,200,resumableImportStatus(id));
    if(action==='chunk' && req.method==='POST') {
      const input=await bodyJson(req);
      if(!Number.isSafeInteger(input.offset) || typeof input.data!=='string' ||
         input.data.length>1024*1024 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.data))
        return send(res,400,{error:'Invalid base64 chunk or offset.'});
      const chunk=Buffer.from(input.data,'base64');
      if(chunk.toString('base64')!==input.data)return send(res,400,{error:'Noncanonical base64 chunk.'});
      return send(res,200,await appendResumableChunk(id,input.offset,chunk));
    }
    if(action==='finalize' && req.method==='POST')return send(res,200,await finalizeResumableImport(id));
    if(action==='cancel' && req.method==='POST')return send(res,200,await cancelResumableImport(id));
    return send(res,405,{error:'Unsupported transfer method.'});
  }
  if (url.pathname === '/api/migration/resumable/promote' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    const input=await bodyJson(req);
    if(typeof input?.id!=='string'||!/^[a-f0-9-]{36}$/i.test(input.id))
      return send(res,400,{error:'Invalid transfer identifier.'});
    return send(res,201,await promoteVerifiedResumableImport(input.id));
  }
  if (url.pathname === '/api/migration/import' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 202, await startMigrationImport(await bodyJson(req)));
  }
  if (url.pathname.startsWith('/api/migration/jobs/') && req.method === 'GET') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    const id = url.pathname.slice('/api/migration/jobs/'.length);
    if (!/^[a-f0-9-]{36}$/i.test(id)) return send(res, 400, { error: 'Invalid job identifier.' });
    return send(res, 200, migrationJob(id));
  }
  if (url.pathname === '/api/migration/redhat/inventory' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,normalizeRedHatInventory(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/redhat/export-manifest' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,buildSourceExportManifest(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/sources' && req.method === 'GET') {
    if (!isAdmin) return send(res, 403, { error: 'Administrator required.' });
    return send(res, 200, { sources: supportedMigrationSources() });
  }
  if (url.pathname === '/api/migration/certificate/inspect' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,await inspectMigrationCertificate(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/inspect' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 200, await inspectMigrationSource(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/manifest' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 200, normalizeMigrationManifest(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/apps/sftpgo/preflight' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,reviewSftpGoMigration(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/app/preserve' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,201,await preserveVerifiedApplication(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/workload/restore-offline' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,201,await executeVerifiedWorkloadRestore(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/workload/verify-staged' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,await verifyWorkloadTransferBundle(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/guest/dependencies' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,reviewGuestDependencies(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/acceptance/review' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,evaluateMigrationAcceptance(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/network/preflight' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    return send(res,200,previewNetworkMigration(await bodyJson(req)));
  }
  if (url.pathname === '/api/migration/plan' && req.method === 'POST') {
    if (!isAdmin || context.apiToken) return send(res, 403, { error: 'Administrator session required.' });
    return send(res, 200, previewMigrationManifest(await bodyJson(req)));
  }

  const storageMutation=classifyStorageMutation(url.pathname,req.method);
  if(storageMutation){
    if(!isAdmin||context.apiToken)return send(res,403,{error:'Storage control mutations require the appliance administrator session.'});
    if(storageMutation.unsupported)return send(res,409,{error:'This legacy mutation is disabled because it cannot provide a verified operation preview. Use Storage operations for supported pool, filesystem and SMB/NFS changes.',code:'storage_operation_unsupported',workflow:'/#storage'});
    const input=req.method==='DELETE'?{}:await bodyJson(req);
    const operation=classifyStorageMutation(url.pathname,req.method,input);
    assertRawStorageOperationAllowed(operation.type,await detectStorageEnvironment());
    let preview;
    try{preview=await storageAgentJson('/v1/preview',operation);}catch(error){if(error.code==='ENOENT')throw Object.assign(new Error('Run the updated installer to enable the storage operation agent.'),{status:503});throw error;}
    store.addActivity('storage-operation',`Administrator ${username} previewed ${operation.type}.`);await store.save();
    return send(res,428,{error:'Impact review and approval required.',code:'storage_preview_required',preview});
  }


  // Root storage jobs expose exact device/configuration details and are owner-only.
  if(url.pathname.startsWith('/api/storage/agent/')) {
    if(!isAdmin || context.apiToken) return send(res,403,{error:'Storage operations require the appliance administrator session.'});
    if(!storageAgentRoute(url.pathname,req.method)) return send(res,404,{error:'Unknown storage operation endpoint.'});
    if(req.method==='GET'&&url.pathname==='/api/storage/agent/inventory'){
      const dashboard=await getStorageInventory();
      let agent;
      try{agent=await storageAgentJson('/v1/inventory');}catch(error){if(error.code==='ENOENT')throw Object.assign(new Error('Run the updated installer to enable the storage operation agent.'),{status:503});throw error;}
      return send(res,200,reconcileAdvancedInventory(agent,dashboard),{'Cache-Control':'no-store'});
    }
    const input=req.method==='POST'?await bodyJson(req):undefined;
    if(req.method==='POST') {
      if(url.pathname.endsWith('/preview'))assertRawStorageOperationAllowed(input?.type,await detectStorageEnvironment());
      const approval=url.pathname.match(/\/jobs\/([0-9a-f-]{36})\/approve$/);
      if(approval){
        const job=await storageAgentJson('/v1/jobs/'+approval[1]);
        assertRawStorageOperationAllowed(job.impact?.type,await detectStorageEnvironment());
      }
      store.addActivity('storage-operation',`Administrator ${username} requested ${url.pathname.split('/').pop()}.`);
      await store.save();
    }
    return await forwardStorageAgent(req,res,url,input);
  }


  if (req.method === 'POST' && url.pathname === '/api/mobile-sync/key') {
    if (!requireOwner(res, context)) return;
    store.state.security.apiTokens = store.state.security.apiTokens.filter(item => item.name !== 'Phone sync');
    const { record, secret } = createApiTokenRecord({ name: 'Phone sync', permissions: ['files.read', 'files.write'], allowed: PERMISSIONS });
    store.state.security.apiTokens.push(record);
    store.addActivity('security', 'A Phone sync upload key was created.', 'success');
    await store.save();
    return send(res, 201, { token: secret, id: record.id, permissions: record.permissions });
  }

  if (req.method === 'PUT' && url.pathname === '/api/mobile-sync/upload') {
    if (!requirePermission(res, permissions, 'files.write')) return;
    const { folder, safeName } = mobileLibraryDestination(url.searchParams.get('filename') || req.headers['x-file-name'] || 'mobile-upload', req.headers['content-type']);
    await createFolder(folder).catch(error => { if (error.code !== 'EEXIST') throw error; });
    let target = `${folder}/${safeName}`;
    try {
      await uploadFile(target, req);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const dot = safeName.lastIndexOf('.');
      const stem = dot > 0 ? safeName.slice(0, dot) : safeName;
      const ext = dot > 0 ? safeName.slice(dot) : '';
      target = `${folder}/${stem}-${Date.now()}${ext}`;
      await uploadFile(target, req);
    }
    store.addActivity('file', `Phone sync uploaded ${target}.`, 'success');
    await store.save();
    return send(res, 201, { ok: true, path: target, library: folder });
  }

  if (url.pathname === '/api/profile/regional' && ['GET','PUT'].includes(req.method)) {
    if (context.apiToken || !context.session) return send(res,403,{error:'Regional preferences require an interactive session.'});
    if (req.method === 'GET') return send(res,200,validatedRegional(account.regional) ?? defaultRegional);
    const preference=validatedRegional(await bodyJson(req));
    if (!preference) return send(res,400,{error:'Choose a supported language, display time zone, and date format.'});
    account.regional=preference;
    await store.save();
    return send(res,200,preference);
  }

  if (req.method === 'GET' && url.pathname === '/api/profile') {
    if (context.apiToken) return send(res, 403, { error: 'Profile settings require an interactive user session.' });
    return send(res, 200, {
      username,
      displayName: String(account.displayName || ''),
      email: String(account.email || ''),
      avatar: Boolean(account.avatarExt),
      createdAt: account.createdAt || null,
      isAdmin: Boolean(context.isAdmin)
    });
  }
  if (req.method === 'PUT' && url.pathname === '/api/profile') {
    if (context.apiToken) return send(res, 403, { error: 'Profile settings require an interactive user session.' });
    const input = await bodyJson(req);
    const displayName = String(input.displayName || '').trim();
    const email = String(input.email || '').trim();
    if (displayName.length > 80) return send(res, 400, { error: 'Display name must be 80 characters or fewer.' });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: 'Enter a valid email address.' });
    account.displayName = displayName;
    account.email = email;
    store.addActivity('profile', `Profile updated for ${username}.`, 'success');
    await store.save();
    return send(res, 200, { ok: true, username, displayName, email, avatar: Boolean(account.avatarExt) });
  }

  if (req.method === 'GET' && url.pathname === '/api/profile/avatar') {
    if (context.apiToken || !account.avatarExt) return send(res, 404, { error: 'No profile picture is configured.' });
    const path = avatarPath(username, account.avatarExt);
    const type = account.avatarExt === 'png' ? 'image/png' : account.avatarExt === 'webp' ? 'image/webp' : 'image/jpeg';
    try {
      const data = await readFile(path);
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp });
      return res.end(data);
    } catch (error) {
      if (error.code === 'ENOENT') return send(res, 404, { error: 'Profile picture is unavailable.' });
      throw error;
    }
  }
  if (req.method === 'PUT' && url.pathname === '/api/profile/avatar') {
    if (context.apiToken) return send(res, 403, { error: 'Profile pictures require an interactive user session.' });
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const extension = ({ 'image/jpeg':'jpg', 'image/png':'png', 'image/webp':'webp' })[type];
    if (!extension) return send(res, 415, { error: 'Use a JPEG, PNG, or WebP profile picture.' });
    const data = await bodyBuffer(req, 8 * 1024 * 1024);
    if (!data.length) return send(res, 400, { error: 'Choose a profile picture.' });
    if (!validProfileImage(data, extension)) return send(res, 415, { error: 'The uploaded file does not match its JPEG, PNG, or WebP image type.' });
    await mkdir(profileRoot, { recursive: true, mode: 0o700 });
    for (const old of ['jpg', 'png', 'webp']) {
      if (old !== extension) await rm(avatarPath(username, old), { force: true }).catch(() => {});
    }
    await writeFile(avatarPath(username, extension), data, { mode: 0o600 });
    account.avatarExt = extension;
    await store.save();
    return send(res, 200, { ok: true, avatar: true });
  }
  if (req.method === 'DELETE' && url.pathname === '/api/profile/avatar') {
    if (context.apiToken) return send(res, 403, { error: 'Profile pictures require an interactive user session.' });
    for (const old of ['jpg', 'png', 'webp']) await rm(avatarPath(username, old), { force: true }).catch(() => {});
    delete account.avatarExt;
    await store.save();
    return send(res, 200, { ok: true, avatar: false });
  }

  if (url.pathname === '/api/branding/favicon' && (req.method === 'PUT' || req.method === 'DELETE')) {
    if (!isAdmin && !hasPermission(permissions, 'settings.general.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'General settings permission is required.' });
    if (context.apiToken) return send(res, 403, { error: 'Interactive session required.' });
    if (req.method === 'DELETE') {
      for (const ext of ['png','ico']) await rm(join(brandingRoot, 'favicon.' + ext), { force: true }).catch(() => {});
      delete store.state.config.faviconExt;
      await store.save();
      return send(res, 200, { ok: true, customFavicon: false });
    }
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const ext = { 'image/png': 'png', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico' }[type];
    if (!ext) return send(res, 415, { error: 'Use PNG or ICO favicon.' });
    const data = await bodyBuffer(req, 1024 * 1024, 'Favicon must be under 1 MiB.');
    const valid = ext === 'png'
      ? data.length >= 24 && validProfileImage(data, 'png')
      : data.length >= 22 && data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0 && data.readUInt16LE(4) > 0;
    if (!valid) return send(res, 415, { error: 'Invalid favicon image data.' });
    await mkdir(brandingRoot, { recursive: true, mode: 0o700 });
    await writeFile(join(brandingRoot, 'favicon.' + ext), data, { mode: 0o600 });
    for (const old of ['png','ico']) if (old !== ext) await rm(join(brandingRoot, 'favicon.' + old), { force: true }).catch(() => {});
    store.state.config.faviconExt = ext;
    await store.save();
    return send(res, 200, { ok: true, customFavicon: true });
  }
  if (req.method === 'PUT' && url.pathname === '/api/branding/logo') {
    if (!isAdmin && !hasPermission(permissions, 'settings.general.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'General settings permission is required.' });
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const extension = ({ 'image/jpeg':'jpg', 'image/png':'png', 'image/webp':'webp' })[type];
    if (!extension) return send(res, 415, { error: 'Use a JPEG, PNG, or WebP logo.' });
    const data = await bodyBuffer(req, 8 * 1024 * 1024);
    if (!data.length) return send(res, 400, { error: 'Choose a logo image.' });
    await mkdir(brandingRoot, { recursive: true, mode: 0o700 });
    for (const old of ['jpg','png','webp']) if (old !== extension) await rm(join(brandingRoot, `logo.${old}`), { force: true }).catch(() => {});
    await writeFile(join(brandingRoot, `logo.${extension}`), data, { mode: 0o600 });
    store.state.config.logoExt = extension;
    store.state.config.logoMode = 'picture';
    await store.save();
    return send(res, 200, { ok: true, logo: true });
  }
  if (req.method === 'DELETE' && url.pathname === '/api/branding/logo') {
    if (!isAdmin && !hasPermission(permissions, 'settings.general.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'General settings permission is required.' });
    for (const old of ['jpg','png','webp']) await rm(join(brandingRoot, `logo.${old}`), { force: true }).catch(() => {});
    delete store.state.config.logoExt;
    store.state.config.logoMode = 'picture';
    await store.save();
    return send(res, 200, { ok: true, logo: true, customLogo: false });
  }

  const selfMfaPath = url.pathname.startsWith('/api/security/totp') ||
    url.pathname.startsWith('/api/security/sms') ||
    url.pathname.startsWith('/api/security/passkeys');
  if (selfMfaPath && !isAdmin && !hasPermission(permissions, 'security.mfa.manage') && !hasPermission(permissions, 'settings.manage')) {
    return send(res, 403, { error: 'MFA settings permission is required.' });
  }

  if (req.method === 'GET' && url.pathname === '/api/security/totp') {
    if (context.apiToken) return send(res, 403, { error: 'TOTP settings require an interactive local account session.' });
    return send(res, 200, { enabled: Boolean(account.totpEnabled), pending: Boolean(account.totpPendingSecret) });
  }
  if (req.method === 'POST' && url.pathname === '/api/security/totp/setup') {
    if (context.apiToken) return send(res, 403, { error: 'TOTP settings require an interactive local account session.' });
    const input = await bodyJson(req);
    if (!(await verifyPassword(input.currentPassword, account.passwordHash))) return send(res, 403, { error: 'Current account password is incorrect.' });
    const secret = generateTotpSecret();
    account.totpPendingSecret = secret;
    await store.save();
    const uri = totpUri({ secret, username, issuer: `LightNAS ${store.state.config.deviceName}` });
    const qrCode = await qrCodeDataUrl(uri);
    return send(res, 200, { secret, uri, qrCode });
  }
  if (req.method === 'POST' && url.pathname === '/api/security/totp/verify') {
    if (context.apiToken) return send(res, 403, { error: 'TOTP settings require an interactive local account session.' });
    const input = await bodyJson(req);
    if (!account.totpPendingSecret || !verifyTotp(account.totpPendingSecret, input.code)) return send(res, 400, { error: 'Authenticator code did not verify.' });
    account.totpSecret = account.totpPendingSecret;
    delete account.totpPendingSecret;
    account.totpEnabled = true;
    store.addActivity('security', `TOTP authenticator enabled for ${username}.`, 'success');
    await store.save();
    return send(res, 200, { enabled: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/security/totp/disable') {
    if (context.apiToken) return send(res, 403, { error: 'TOTP settings require an interactive local account session.' });
    const input = await bodyJson(req);
    if (!(await verifyPassword(input.currentPassword, account.passwordHash))) return send(res, 403, { error: 'Current account password is incorrect.' });
    if (account.totpEnabled && (!account.totpSecret || !verifyTotp(account.totpSecret, input.code))) return send(res, 403, { error: 'Current authenticator code is required.' });
    delete account.totpSecret;
    delete account.totpPendingSecret;
    account.totpEnabled = false;
    store.addActivity('security', `TOTP authenticator disabled for ${username}.`, 'warning');
    await store.save();
    return send(res, 200, { enabled: false });
  }

  if (url.pathname.startsWith('/api/security/sms') && req.method !== 'GET' && !smsVerificationEnabled()) {
    return send(res, 404, { error: 'SMS verification is disabled.' });
  }

  if (req.method === 'GET' && url.pathname === '/api/security/sms') {
    if (context.apiToken) return send(res, 403, { error: 'SMS settings require an interactive local account session.' });
    if (!smsVerificationEnabled()) return send(res, 200, { featureEnabled: false, enabled: false });
    const gateway = smsGatewayStatus();
    return send(res, 200, {
      featureEnabled: true,
      enabled: Boolean(account.smsMfa?.enabled),
      phone: account.smsMfa?.enabled ? maskPhone(account.smsMfa.phone) : null,
      provider: 'LightNAS SMS service',
      gateway
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/security/sms/setup') {
    if (context.apiToken) return send(res, 403, { error: 'SMS settings require an interactive local account session.' });
    const input = await bodyJson(req);
    if (!(await verifyPassword(input.currentPassword, account.passwordHash))) return send(res, 403, { error: 'Current account password is incorrect.' });
    const settings = {
      phone: String(input.phone || '').trim()
    };
    if (!/^\+[1-9]\d{7,14}$/.test(settings.phone)) return send(res, 400, { error: 'Use an E.164 phone number such as +15551234567.' });
    const gateway = smsGatewayStatus();
    if (!gateway.available) return send(res, 503, { error: gateway.reason || 'LightNAS SMS service is unavailable.' });
    const code = issueSmsChallenge(pendingSmsEnrollments, username, settings);
    try {
      await sendLightNasSms({ phone: settings.phone, message: `Your LightNAS SMS verification setup code is ${code}. It expires in 5 minutes.`, purpose: 'enrollment' });
    } catch (error) {
      pendingSmsEnrollments.delete(username);
      throw error;
    }
    return send(res, 200, { ok: true, sentTo: maskPhone(settings.phone), expiresInSeconds: 300 });
  }

  if (req.method === 'POST' && url.pathname === '/api/security/sms/verify') {
    if (context.apiToken) return send(res, 403, { error: 'SMS settings require an interactive local account session.' });
    const input = await bodyJson(req);
    const pending = pendingValue(pendingSmsEnrollments, username);
    if (!pending) return send(res, 400, { error: 'SMS setup expired. Send a new verification code.' });
    const settings = pending.settings;
    if (!verifyPendingSms(pendingSmsEnrollments, username, input.code)) return send(res, 400, { error: 'SMS verification code is invalid or expired.' });
    account.smsMfa = { ...settings, enabled: true, verifiedAt: new Date().toISOString() };
    store.addActivity('security', `SMS verification enabled for ${username}.`, 'success');
    await store.save();
    return send(res, 200, { enabled: true, phone: maskPhone(settings.phone) });
  }

  if (req.method === 'POST' && url.pathname === '/api/security/sms/disable') {
    if (context.apiToken) return send(res, 403, { error: 'SMS settings require an interactive local account session.' });
    const input = await bodyJson(req);
    if (!(await verifyPassword(input.currentPassword, account.passwordHash))) return send(res, 403, { error: 'Current account password is incorrect.' });
    delete account.smsMfa;
    pendingSmsEnrollments.delete(username);
    pendingSmsLogins.delete(username);
    store.addActivity('security', `SMS verification disabled for ${username}.`, 'warning');
    await store.save();
    return send(res, 200, { enabled: false });
  }

  if (req.method === 'GET' && url.pathname === '/api/security/passkeys') {
    if (context.apiToken) return send(res, 403, { error: 'Passkey settings require an interactive local account session.' });
    return send(res, 200, {
      secureContextRequired: true,
      passkeys: (account.passkeys || []).map(item => ({
        id: item.id,
        name: item.name || 'Security key',
        createdAt: item.createdAt,
        lastUsedAt: item.lastUsedAt || null
      }))
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/security/passkeys/register/options') {
    if (context.apiToken) return send(res, 403, { error: 'Passkey settings require an interactive local account session.' });
    const input = await bodyJson(req);
    if (!(await verifyPassword(input.currentPassword, account.passwordHash))) return send(res, 403, { error: 'Current account password is incorrect.' });
    const name = String(input.name || 'Passkey').trim().slice(0, 64) || 'Passkey';
    const rpId = relyingParty(req);
    const registrationChallenge = mfaChallenge();
    account.webauthnUserId ||= mfaChallenge();
    pendingPasskeyRegistrations.set(username, {
      challenge: registrationChallenge,
      rpId,
      name,
      expiresAt: Date.now() + PASSKEY_CHALLENGE_TTL_MS
    });
    await store.save();
    return send(res, 200, {
      challenge: registrationChallenge,
      rp: { id: rpId, name: `LightNAS ${store.state.config.deviceName}` },
      user: { id: account.webauthnUserId, name: username, displayName: username },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      timeout: 60000,
      excludeCredentials: (account.passkeys || []).map(item => ({ type: 'public-key', id: item.id }))
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/security/passkeys/register/verify') {
    if (context.apiToken) return send(res, 403, { error: 'Passkey settings require an interactive local account session.' });
    const input = await bodyJson(req);
    const pending = pendingValue(pendingPasskeyRegistrations, username);
    if (!pending) return send(res, 400, { error: 'Passkey registration expired. Start again.' });
    const registered = verifyRegistration({
      response: input.response,
      expectedChallenge: pending.challenge,
      rpId: pending.rpId
    });
    account.passkeys ||= [];
    if (account.passkeys.some(item => item.id === registered.id)) return send(res, 409, { error: 'This passkey is already registered.' });
    account.passkeys.push({
      ...registered,
      name: pending.name,
      createdAt: new Date().toISOString(),
      lastUsedAt: null
    });
    pendingPasskeyRegistrations.delete(username);
    store.addActivity('security', `Passkey "${pending.name}" registered for ${username}.`, 'success');
    await store.save();
    return send(res, 201, { ok: true, id: registered.id, name: pending.name });
  }

  if (req.method === 'POST' && url.pathname === '/api/security/passkeys/remove') {
    if (context.apiToken) return send(res, 403, { error: 'Passkey settings require an interactive local account session.' });
    const input = await bodyJson(req);
    if (!(await verifyPassword(input.currentPassword, account.passwordHash))) return send(res, 403, { error: 'Current account password is incorrect.' });
    const id = String(input.id || '');
    const before = (account.passkeys || []).length;
    account.passkeys = (account.passkeys || []).filter(item => item.id !== id);
    if (account.passkeys.length === before) return send(res, 404, { error: 'Passkey not found.' });
    store.addActivity('security', `A passkey was removed from ${username}.`, 'warning');
    await store.save();
    return send(res, 200, { ok: true, remaining: account.passkeys.length });
  }

  if (req.method === 'POST' && url.pathname === '/api/security/password') {
    if (context.apiToken) return send(res, 403, { error: 'Password changes require an interactive local account session.' });
    if (!isAdmin && !hasPermission(permissions, 'settings.password.manage') && !hasPermission(permissions, 'settings.manage')) {
      return send(res, 403, { error: 'Password settings permission is required.' });
    }
    const input = await bodyJson(req);
    if (!(await verifyPassword(input.currentPassword, account.passwordHash))) return send(res, 403, { error: 'Current account password is incorrect.' });
    if (typeof input.newPassword !== 'string' || input.newPassword.length < 4 || input.newPassword.length > 1024) {
      return send(res, 400, { error: 'New password must contain 4–1024 characters.' });
    }
    account.passwordHash = await hashPassword(input.newPassword);
    store.addActivity('security', `Password changed for ${username}.`, 'success');
    await store.save();
    if (isAdmin) {
      await localSyncShareAdministrator({
        username: store.state.config.username,
        password: input.newPassword,
        shares: store.state.shares.map(share => ({
          id:String(share.id || ''),
          name:String(share.name || ''),
          protocol:String(share.protocol || ''),
          username:String(share.username || '')
        }))
      }).catch(error => store.addActivity('security', `Share password synchronization needs attention: ${error.message}`, 'warning'));
    }
    sessions.clearUser(username);
    return send(res, 200, { ok:true, signInRequired:true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
  }

  const ownerOnly = url.pathname === '/api/capabilities/config' ||
    (url.pathname === '/api/smtp' && req.method !== 'GET') || url.pathname === '/api/smtp/test' ||
    url.pathname.startsWith('/api/security/api-tokens') || url.pathname.startsWith('/api/security/webhooks') ||
    url.pathname.startsWith('/api/security/identity-providers');
  if (ownerOnly && !requireOwner(res, context)) return;

  if (req.method === 'GET' && url.pathname === '/api/smtp') {
    if (!isAdmin && !hasPermission(permissions, 'smtp.manage') && !permissions.includes('nav.smtp')) return send(res, 403, { error: 'Email / SMTP sidebar access is required.' });
    const { password, ...publicConfig } = store.state.smtp || {};
    return send(res, 200, { config: store.state.smtp ? { ...publicConfig, hasPassword: Boolean(password) } : null });
  }
  if (req.method === 'PUT' && url.pathname === '/api/smtp') {
    const input = await bodyJson(req);
    if (typeof input.currentPassword !== 'string' || !(await verifyPassword(input.currentPassword, store.state.config.passwordHash))) return send(res, 403, { error: 'Current administrator password is incorrect.' });
    const problem = validateSmtp(input);
    if (problem) return send(res, 400, { error: problem });
    store.state.smtp = { host: input.host, port: Number(input.port), security: input.security, from: input.from, username: input.username, password: input.password || store.state.smtp?.password || '' };
    store.addActivity('smtp', 'SMTP relay settings were updated.');
    await store.save();
    return send(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/smtp/test') {
    if (!store.state.smtp) return send(res, 409, { error: 'Configure SMTP first.' });
    const { recipient } = await bodyJson(req);
    await sendSmtpTest(store.state.smtp, recipient);
    store.addActivity('smtp', 'SMTP test message sent.');
    await store.save();
    return send(res, 200, { ok: true });
  }

  if ((url.pathname === '/api/users' || url.pathname.startsWith('/api/users/') || url.pathname === '/api/groups' || url.pathname.startsWith('/api/groups/'))) {
    const sidebarRead = req.method === 'GET' && (
      (url.pathname === '/api/users' && (permissions.includes('nav.users') || permissions.includes('nav.permissions'))) ||
      (url.pathname === '/api/groups' && permissions.includes('nav.permissions'))
    );
    if (!sidebarRead && !requirePermission(res, permissions, 'users.manage')) return;
  }

  if (req.method === 'GET' && url.pathname === '/api/users') {
    return send(res, 200, { permissionOptions: PERMISSIONS, users: store.state.users.map(userPublic), groups: store.state.groups.map(groupPublic) });
  }
  if (req.method === 'POST' && url.pathname === '/api/users') {
    const input = await bodyJson(req);
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(input.username || '') || typeof input.password !== 'string' || input.password.length < 4) return send(res, 400, { error: 'Use a 3–32 character username and a password of at least 4 characters.' });
    if (input.username === store.state.config.username || store.state.users.some(user => user.username === input.username)) return send(res, 409, { error: 'Username already exists.' });
    const requestedQuotaGiB = input.storageQuotaGiB === undefined || input.storageQuotaGiB === '' ? 5 : Number(input.storageQuotaGiB);
    if (!Number.isFinite(requestedQuotaGiB) || requestedQuotaGiB <= 0 || requestedQuotaGiB > 1048576) return send(res, 400, { error: 'Storage quota must be greater than 0 and no more than 1,048,576 GiB.' });
    const passwordHash = await hashPassword(input.password);
    // Initialize the user's private library immediately so their first visit
    // to Files & media never fails because Users/<username> does not exist yet.
    await createFolder('Users');
    await createFolder(`Users/${input.username}`);
    await Promise.all(['Documents','Photos','Videos','Audio'].map(folder =>
      createFolder(`Users/${input.username}/${folder}`)
    ));
    // Recheck after asynchronous hashing and folder creation before insertion.
    if (input.username === store.state.config.username || store.state.users.some(user => user.username === input.username)) return send(res, 409, { error: 'Username already exists.' });
    const user = {
      username: input.username,
      passwordHash,
      permissions: normalizePermissions(input.permissions, PERMISSIONS, []),
      storageQuotaBytes: Math.round(requestedQuotaGiB * 1024 * 1024 * 1024),
      showDeviceName: false,
      createdAt: new Date().toISOString(),
      totpEnabled: false
    };
    store.state.users.push(user);
    applyUserGroups(input.username, input.groups);
    store.addActivity('user', `User ${input.username} was created.`);
    await store.save();
    return send(res, 201, userPublic(user));
  }
  if (req.method === 'DELETE' && /^\/api\/users\/[a-zA-Z0-9._-]{3,32}$/.test(url.pathname)) {
    const userName = url.pathname.split('/').pop();
    const index = store.state.users.findIndex(user => user.username === userName);
    if (index < 0) return send(res, 404, { error: 'User not found.' });
    store.state.users.splice(index, 1);
    for (const group of store.state.groups) group.members = (group.members || []).filter(member => member !== userName);
    sessions.clearUser(userName);
    store.addActivity('user', `User ${userName} was removed.`);
    await store.save();
    return send(res, 200, { ok: true });
  }
  if (req.method === 'PATCH' && /^\/api\/users\/[a-zA-Z0-9._-]{3,32}$/.test(url.pathname)) {
    const userName = url.pathname.split('/').pop();
    const user = store.state.users.find(item => item.username === userName);
    if (!user) return send(res, 404, { error: 'User not found.' });
    const input = await bodyJson(req);
    if (typeof input.currentPassword !== 'string' || !(await verifyPassword(input.currentPassword, store.state.config.passwordHash))) return send(res, 403, { error: 'Current administrator password is incorrect.' });
    let changed = false;
    if (typeof input.disabled === 'boolean') { user.disabled = input.disabled; changed = true; }
    if (typeof input.showDeviceName === 'boolean') { user.showDeviceName = input.showDeviceName; changed = true; }
    if (typeof input.password === 'string' && input.password) {
      if (input.password.length < 4 || input.password.length > 1024) return send(res, 400, { error: 'New password must contain at least 4 characters.' });
      user.passwordHash = await hashPassword(input.password); changed = true;
    }
    if (Array.isArray(input.permissions)) { user.permissions = normalizePermissions(input.permissions, PERMISSIONS, []); changed = true; }
    if (input.storageQuotaGiB !== undefined) {
      const storageQuotaGiB = Number(input.storageQuotaGiB);
      if (!Number.isFinite(storageQuotaGiB) || storageQuotaGiB <= 0 || storageQuotaGiB > 1048576) return send(res, 400, { error: 'Storage quota must be greater than 0 and no more than 1,048,576 GiB.' });
      user.storageQuotaBytes = Math.round(storageQuotaGiB * 1024 * 1024 * 1024);
      changed = true;
    }
    if (Array.isArray(input.groups)) { applyUserGroups(userName, input.groups); changed = true; }
    if (!changed) return send(res, 400, { error: 'Choose a password, enable/disable state, groups, or permissions to update.' });
    sessions.clearUser(userName);
    store.addActivity('user', `User ${userName} was updated.`);
    await store.save();
    return send(res, 200, userPublic(user));
  }

  if (req.method === 'GET' && url.pathname === '/api/groups') return send(res, 200, { permissionOptions: PERMISSIONS, groups: store.state.groups.map(groupPublic) });
  if (req.method === 'POST' && url.pathname === '/api/groups') {
    const input = await bodyJson(req);
    const name = String(input.name || '').trim();
    if (!groupName.test(name)) return send(res, 400, { error: 'Group name must contain 2–64 valid characters.' });
    if (store.state.groups.some(group => group.name.toLowerCase() === name.toLowerCase())) return send(res, 409, { error: 'A group with this name already exists.' });
    const group = {
      id: crypto.randomUUID(), name, description: String(input.description || '').trim().slice(0, 160),
      permissions: normalizePermissions(input.permissions, PERMISSIONS, []), members: validMembers(input.members), createdAt: new Date().toISOString()
    };
    store.state.groups.push(group);
    for (const member of group.members) sessions.clearUser(member);
    store.addActivity('group', `Group ${group.name} was created.`);
    await store.save();
    return send(res, 201, groupPublic(group));
  }
  if (req.method === 'PATCH' && /^\/api\/groups\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const group = store.state.groups.find(item => item.id === id);
    if (!group) return send(res, 404, { error: 'Group not found.' });
    const input = await bodyJson(req);
    const previousMembers = new Set(group.members || []);
    if (input.name !== undefined) {
      const name = String(input.name || '').trim();
      if (!groupName.test(name)) return send(res, 400, { error: 'Group name must contain 2–64 valid characters.' });
      if (store.state.groups.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) return send(res, 409, { error: 'A group with this name already exists.' });
      group.name = name;
    }
    if (input.description !== undefined) group.description = String(input.description || '').trim().slice(0, 160);
    if (Array.isArray(input.permissions)) group.permissions = normalizePermissions(input.permissions, PERMISSIONS, []);
    if (Array.isArray(input.members)) group.members = validMembers(input.members);
    const affected = new Set([...previousMembers, ...(group.members || [])]);
    for (const member of affected) sessions.clearUser(member);
    store.addActivity('group', `Group ${group.name} was updated.`);
    await store.save();
    return send(res, 200, groupPublic(group));
  }
  if (req.method === 'DELETE' && /^\/api\/groups\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const index = store.state.groups.findIndex(item => item.id === id);
    if (index < 0) return send(res, 404, { error: 'Group not found.' });
    const [group] = store.state.groups.splice(index, 1);
    for (const member of group.members || []) sessions.clearUser(member);
    store.addActivity('group', `Group ${group.name} was removed.`);
    await store.save();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/security/api-tokens') {
    return send(res, 200, { tokens: store.state.security.apiTokens.map(({ tokenHash, ...token }) => token), permissionOptions: PERMISSIONS });
  }
  if (req.method === 'POST' && url.pathname === '/api/security/api-tokens') {
    const input = await bodyJson(req);
    const { record, secret } = createApiTokenRecord({ name: input.name, permissions: input.permissions, allowed: PERMISSIONS });
    store.state.security.apiTokens.push(record);
    store.addActivity('security', `API token ${record.name} was created.`);
    await store.save();
    const { tokenHash, ...publicRecord } = record;
    return send(res, 201, { token: secret, record: publicRecord });
  }
  if (req.method === 'PATCH' && /^\/api\/security\/api-tokens\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const token = store.state.security.apiTokens.find(item => item.id === id);
    if (!token) return send(res, 404, { error: 'API token not found.' });
    const input = await bodyJson(req);
    if (typeof input.disabled === 'boolean') token.disabled = input.disabled;
    if (Array.isArray(input.permissions)) token.permissions = normalizePermissions(input.permissions, PERMISSIONS, []);
    await store.save();
    const { tokenHash, ...publicToken } = token;
    return send(res, 200, publicToken);
  }
  if (req.method === 'DELETE' && /^\/api\/security\/api-tokens\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const index = store.state.security.apiTokens.findIndex(item => item.id === id);
    if (index < 0) return send(res, 404, { error: 'API token not found.' });
    const [token] = store.state.security.apiTokens.splice(index, 1);
    store.addActivity('security', `API token ${token.name} was removed.`);
    await store.save();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/security/webhooks') {
    return send(res, 200, { webhooks: store.state.security.webhooks.map(({ secret, ...hook }) => ({ ...hook, hasSecret: Boolean(secret) })) });
  }
  if (req.method === 'POST' && url.pathname === '/api/security/webhooks') {
    const input = await bodyJson(req);
    const hook = createWebhookRecord(input);
    store.state.security.webhooks.push(hook);
    store.addActivity('security', `Webhook ${hook.name} was created.`);
    await store.save();
    const { secret, ...publicHook } = hook;
    return send(res, 201, { secret, webhook: publicHook });
  }
  if (req.method === 'PATCH' && /^\/api\/security\/webhooks\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const hook = store.state.security.webhooks.find(item => item.id === id);
    if (!hook) return send(res, 404, { error: 'Webhook not found.' });
    const input = await bodyJson(req);
    if (input.name !== undefined || input.url !== undefined || input.events !== undefined) {
      const validated = createWebhookRecord({ name: input.name ?? hook.name, url: input.url ?? hook.url, events: input.events ?? hook.events });
      hook.name = validated.name; hook.url = validated.url; hook.events = validated.events;
    }
    if (typeof input.enabled === 'boolean') hook.enabled = input.enabled;
    await store.save();
    const { secret, ...publicHook } = hook;
    return send(res, 200, publicHook);
  }
  if (req.method === 'POST' && /^\/api\/security\/webhooks\/[0-9a-f-]{36}\/test$/.test(url.pathname)) {
    const id = url.pathname.split('/')[4];
    const hook = store.state.security.webhooks.find(item => item.id === id);
    if (!hook) return send(res, 404, { error: 'Webhook not found.' });
    const result = await deliverWebhook(hook, { id: crypto.randomUUID(), type: 'test', message: 'LightNAS webhook test', severity: 'info', timestamp: new Date().toISOString() });
    await store.save();
    return send(res, result.ok ? 200 : 409, result);
  }
  if (req.method === 'DELETE' && /^\/api\/security\/webhooks\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const index = store.state.security.webhooks.findIndex(item => item.id === id);
    if (index < 0) return send(res, 404, { error: 'Webhook not found.' });
    const [hook] = store.state.security.webhooks.splice(index, 1);
    store.addActivity('security', `Webhook ${hook.name} was removed.`);
    await store.save();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/security/identity-providers') {
    return send(res, 200, {
      providers: store.state.security.identityProviders.map(publicIdentityProvider),
      permissionOptions: PERMISSIONS,
      types: ['ldaps', 'saml', 'oidc']
    });
  }
  if (req.method === 'POST' && url.pathname === '/api/security/identity-providers') {
    const input = await bodyJson(req);
    if (Array.isArray(input.permissions)) input.permissions = normalizePermissions(input.permissions, PERMISSIONS, []);
    const provider = normalizeIdentityProvider(input);
    store.state.security.identityProviders.push(provider);
    store.addActivity('security', `Identity provider ${provider.name} (${provider.type.toUpperCase()}) was created.`);
    await store.save();
    return send(res, 201, publicIdentityProvider(provider));
  }
  if (req.method === 'PATCH' && /^\/api\/security\/identity-providers\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const index = store.state.security.identityProviders.findIndex(item => item.id === id);
    if (index < 0) return send(res, 404, { error: 'Identity provider not found.' });
    const input = await bodyJson(req);
    if (Array.isArray(input.permissions)) input.permissions = normalizePermissions(input.permissions, PERMISSIONS, []);
    const provider = normalizeIdentityProvider(input, store.state.security.identityProviders[index]);
    store.state.security.identityProviders[index] = provider;
    store.addActivity('security', `Identity provider ${provider.name} was updated.`);
    await store.save();
    return send(res, 200, publicIdentityProvider(provider));
  }
  if (req.method === 'POST' && /^\/api\/security\/identity-providers\/[0-9a-f-]{36}\/test$/.test(url.pathname)) {
    const id = url.pathname.split('/')[4];
    const provider = store.state.security.identityProviders.find(item => item.id === id);
    if (!provider) return send(res, 404, { error: 'Identity provider not found.' });
    const result = await testIdentityProvider(provider);
    return send(res, 200, result);
  }
  if (req.method === 'DELETE' && /^\/api\/security\/identity-providers\/[0-9a-f-]{36}$/.test(url.pathname)) {
    const id = url.pathname.split('/').pop();
    const index = store.state.security.identityProviders.findIndex(item => item.id === id);
    if (index < 0) return send(res, 404, { error: 'Identity provider not found.' });
    const [provider] = store.state.security.identityProviders.splice(index, 1);
    store.addActivity('security', `Identity provider ${provider.name} was removed.`);
    await store.save();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/media') {
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.read'])) return;
    return send(res, 200, { converterAvailable: await mediaAvailable(), formats: ['mp4', 'webm', 'mp3', 'jpg', 'png', 'webp'] });
  }
  if (req.method === 'POST' && url.pathname === '/api/media/convert') {
    if (!requirePermission(res, permissions, 'media.convert')) return;
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.read'])) return;
    const input = await bodyJson(req);
    const source = scopedFilePath(context, input.path, ['files.read']);
    if (source === null) return send(res, 403, { error: 'File access is required.' });
    const converted = await convertMedia(source, input.format);
    store.addActivity('media', `Converted a media file to ${input.format}.`);
    await store.save();
    const scope = privateFileScope(context, ['files.read']);
    const visiblePath = scope && String(converted.path || '').startsWith(scope + '/') ? String(converted.path).slice(scope.length + 1) : converted.path;
    return send(res, 201, { ...converted, path: visiblePath });
  }

  if (req.method === 'GET' && url.pathname === '/api/spaces') {
    if (!requirePermission(res, permissions, 'storage.view')) return;
    let spaces=store.state.spaces;try{spaces=JSON.parse(await readFile(join(dirname(store.path),'storage-spaces.json'),'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
    return send(res, 200, { spaces });
  }
  if (req.method === 'POST' && url.pathname === '/api/zfs/datasets') {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const result = await createDataset(await bodyJson(req));
    store.addActivity('zfs', `ZFS dataset ${result.name} was created.`);
    await store.save();
    return send(res, 201, result);
  }
  if (req.method === 'PATCH' && url.pathname === '/api/zfs/datasets') {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const result = await updateDataset(await bodyJson(req));
    store.addActivity('zfs', `ZFS dataset ${result.name} ${result.property} changed.`);
    await store.save();
    return send(res, 200, result);
  }
  if (req.method === 'POST' && url.pathname === '/api/spaces') {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const input = await bodyJson(req);
    if (!spaceName.test(input.name || '') || typeof input.label !== 'string' || !input.label.trim() || input.label.length > 80) return send(res, 400, { error: 'Choose a 2–40 character folder name and a label up to 80 characters.' });
    if (store.state.spaces.some(item => item.name.toLowerCase() === input.name.toLowerCase())) return send(res, 409, { error: 'Storage space already exists.' });
    await mkdir(spaceRoot, { recursive: true, mode: 0o700 });
    await mkdir(join(spaceRoot, input.name), { mode: 0o700 });
    const space = { name: input.name, label: input.label.trim(), createdAt: new Date().toISOString() };
    store.state.spaces.push(space);
    store.addActivity('storage', `Storage space ${space.name} was created.`);
    await store.save();
    return send(res, 201, { space });
  }
  if (req.method === 'PATCH' && /^\/api\/spaces\/[a-zA-Z0-9_-]{2,40}$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const space = store.state.spaces.find(item => item.name === url.pathname.split('/').pop());
    if (!space) return send(res, 404, { error: 'Storage space not found.' });
    const { label } = await bodyJson(req);
    if (typeof label !== 'string' || !label.trim() || label.length > 80) return send(res, 400, { error: 'Enter a label up to 80 characters.' });
    space.label = label.trim();
    await store.save();
    return send(res, 200, { space });
  }
  if (req.method === 'DELETE' && /^\/api\/spaces\/[a-zA-Z0-9_-]{2,40}$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const name = url.pathname.split('/').pop();
    const index = store.state.spaces.findIndex(item => item.name === name);
    if (index < 0) return send(res, 404, { error: 'Storage space not found.' });
    try { await rmdir(join(spaceRoot, name)); }
    catch (error) { if (error.code === 'ENOTEMPTY') return send(res, 409, { error: 'Storage space must be empty before it can be removed.' }); throw error; }
    store.state.spaces.splice(index, 1);
    store.addActivity('storage', `Storage space ${name} was removed.`);
    await store.save();
    return send(res, 200, { ok: true });
  }

  if (req.method === 'PATCH' && url.pathname === '/api/capabilities/config') {
    const input = await bodyJson(req);
    const key = String(input.key || '');
    if (!Object.hasOwn(DEFAULT_FEATURES, key)) return send(res, 400, { error: 'Unknown LightNAS feature.' });
    const enabled = Boolean(input.enabled);
    store.state.config.features = { ...DEFAULT_FEATURES, ...(store.state.config.features || {}), [key]: enabled };
    store.addActivity('capability', `${key} was ${enabled ? 'enabled' : 'disabled'}.`, enabled ? 'success' : 'warning');
    await store.save();
    return send(res, 200, { ok: true, features: store.state.config.features });
  }

  if (req.method === 'GET' && url.pathname === '/api/settings') {
    if (!isAdmin && !hasPermission(permissions, 'settings.general.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'General settings permission is required.' });
    const { username: owner, deviceName, timezone, logoExt, brandName, logoMode, accentColor, sidebarColor, contentColor, sidebarTextColor, contentTextColor, primaryButtonColor, loginButtonColor, topbarColor, panelColor, inputColor, performanceTabsColor, performanceTabsActiveColor, performanceTabsTextColor } = store.state.config;
    return send(res, 200, {
      username: owner,
      deviceName,
      brandName: brandName || 'LightNAS',
      logoMode: logoMode === 'text' ? 'text' : 'picture',
      accentColor: /^#[0-9a-f]{6}$/i.test(String(accentColor || '')) ? accentColor : '#00b83f',
      sidebarColor: /^#[0-9a-f]{6}$/i.test(String(sidebarColor || '')) ? sidebarColor : '#ffffff',
      contentColor: /^#[0-9a-f]{6}$/i.test(String(contentColor || '')) ? contentColor : '#f4f7f4',
      sidebarTextColor: /^#[0-9a-f]{6}$/i.test(String(sidebarTextColor || '')) ? sidebarTextColor : '#242b32',
      contentTextColor: /^#[0-9a-f]{6}$/i.test(String(contentTextColor || '')) ? contentTextColor : '#242b32',
      primaryButtonColor: /^#[0-9a-f]{6}$/i.test(String(primaryButtonColor || '')) ? primaryButtonColor : (accentColor || '#00b83f'),
      loginButtonColor: /^#[0-9a-f]{6}$/i.test(String(loginButtonColor || '')) ? loginButtonColor : (primaryButtonColor || accentColor || '#00b83f'),
      topbarColor: /^#[0-9a-f]{6}$/i.test(String(topbarColor || '')) ? topbarColor : (contentColor || '#f4f7f4'),
      panelColor: /^#[0-9a-f]{6}$/i.test(String(panelColor || '')) ? panelColor : (contentColor || '#ffffff'),
      inputColor: /^#[0-9a-f]{6}$/i.test(String(inputColor || '')) ? inputColor : '#f9fbfd',
      performanceTabsColor: /^#[0-9a-f]{6}$/i.test(String(performanceTabsColor || '')) ? performanceTabsColor : (panelColor || '#ffffff'),
      performanceTabsActiveColor: /^#[0-9a-f]{6}$/i.test(String(performanceTabsActiveColor || '')) ? performanceTabsActiveColor : (accentColor || '#00b83f'),
      performanceTabsTextColor: /^#[0-9a-f]{6}$/i.test(String(performanceTabsTextColor || '')) ? performanceTabsTextColor : (contentTextColor || '#242b32'),
      timezone: (await localTimeStatus().catch(() => ({ timezone }))).timezone || timezone,
      timeSync: await localTimeStatus().catch(error => ({ timezone, ntpEnabled:false, synchronized:false, error:error.message })),
      logo: true,
      customLogo: Boolean(logoExt),
      defaultBranding: usesDefaultBranding(store.state.config)
    });
  }
  if (req.method === 'PATCH' && url.pathname === '/api/settings') {
    if (!isAdmin && !hasPermission(permissions, 'settings.general.manage') && !hasPermission(permissions, 'settings.manage')) {
      return send(res, 403, { error: 'General settings permission is required.' });
    }
    const input = await bodyJson(req);
    if (!isAdmin && input.newPassword) return send(res, 403, { error: 'Use the password security control to change your password.' });
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{1,31}$/.test(input.deviceName || '')) return send(res, 400, { error: 'Device name must contain 2–32 letters, numbers, or hyphens.' });
    const requestedTimezone = String(input.timezone || '').trim();
    let supportedTimezone = requestedTimezone === 'UTC';
    if (!supportedTimezone) {
      try { supportedTimezone = Intl.supportedValuesOf('timeZone').includes(requestedTimezone); }
      catch { supportedTimezone = /^[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+){1,3}$/.test(requestedTimezone); }
    }
    if (!supportedTimezone) return send(res, 400, { error: 'Choose a valid IANA time zone.' });
    const brandName = String(input.brandName || store.state.config.brandName || 'LightNAS').trim();
    if (brandName.length < 2 || brandName.length > 32 || /[<>\r\n]/.test(brandName)) return send(res, 400, { error: 'Brand name must contain 2–32 characters.' });
    const logoMode = input.logoMode === undefined
      ? (store.state.config.logoMode === 'text' ? 'text' : 'picture')
      : (input.logoMode === 'picture' ? 'picture' : 'text');
    const accentColor = String(input.accentColor || store.state.config.accentColor || '#00b83f').trim();
    const sidebarColor = String(input.sidebarColor || store.state.config.sidebarColor || '#ffffff').trim();
    const contentColor = String(input.contentColor || store.state.config.contentColor || '#f4f7f4').trim();
    const sidebarTextColor = String(input.sidebarTextColor || store.state.config.sidebarTextColor || '#242b32').trim();
    const contentTextColor = String(input.contentTextColor || store.state.config.contentTextColor || '#242b32').trim();
    const primaryButtonColor = String(input.primaryButtonColor || store.state.config.primaryButtonColor || accentColor).trim();
    const loginButtonColor = String(input.loginButtonColor || store.state.config.loginButtonColor || primaryButtonColor).trim();
    const topbarColor = String(input.topbarColor || store.state.config.topbarColor || contentColor).trim();
    const panelColor = String(input.panelColor || store.state.config.panelColor || contentColor).trim();
    const inputColor = String(input.inputColor || store.state.config.inputColor || '#f9fbfd').trim();
    const performanceTabsColor = String(input.performanceTabsColor || store.state.config.performanceTabsColor || panelColor).trim();
    const performanceTabsActiveColor = String(input.performanceTabsActiveColor || store.state.config.performanceTabsActiveColor || accentColor).trim();
    const performanceTabsTextColor = String(input.performanceTabsTextColor || store.state.config.performanceTabsTextColor || contentTextColor).trim();
    if (!/^#[0-9a-f]{6}$/i.test(accentColor)) return send(res, 400, { error: 'Site accent color must be a six-digit hex color such as #00b83f.' });
    if (!/^#[0-9a-f]{6}$/i.test(sidebarColor)) return send(res, 400, { error: 'Sidebar color must be a six-digit hex color.' });
    if (!/^#[0-9a-f]{6}$/i.test(contentColor)) return send(res, 400, { error: 'Main content color must be a six-digit hex color.' });
    if (!/^#[0-9a-f]{6}$/i.test(sidebarTextColor)) return send(res, 400, { error: 'Sidebar font color must be a six-digit hex color.' });
    if (!/^#[0-9a-f]{6}$/i.test(contentTextColor)) return send(res, 400, { error: 'Main font color must be a six-digit hex color.' });
    for (const [label, value] of [['Primary button', primaryButtonColor], ['Login button', loginButtonColor], ['Top bar', topbarColor], ['Panel', panelColor], ['Input', inputColor], ['Performance tabs', performanceTabsColor], ['Active performance tab', performanceTabsActiveColor], ['Performance tab text', performanceTabsTextColor]]) {
      if (!/^#[0-9a-f]{6}$/i.test(value)) return send(res, 400, { error: `${label} color must be a six-digit hex color.` });
    }
    const changedPassword = Boolean(input.newPassword);
    if (changedPassword) {
      if (typeof input.currentPassword !== 'string' || !(await verifyPassword(input.currentPassword, store.state.config.passwordHash))) return send(res, 403, { error: 'Current administrator password is required to change the password.' });
      if (typeof input.newPassword !== 'string' || input.newPassword.length < 4) return send(res, 400, { error: 'New password must contain at least 4 characters.' });
    }
    store.state.config.deviceName = input.deviceName;
    store.state.config.brandName = brandName;
    store.state.config.logoMode = logoMode;
    store.state.config.accentColor = accentColor;
    store.state.config.sidebarColor = sidebarColor;
    store.state.config.contentColor = contentColor;
    store.state.config.sidebarTextColor = sidebarTextColor;
    store.state.config.contentTextColor = contentTextColor;
    store.state.config.primaryButtonColor = primaryButtonColor;
    store.state.config.loginButtonColor = loginButtonColor;
    store.state.config.topbarColor = topbarColor;
    store.state.config.panelColor = panelColor;
    store.state.config.inputColor = inputColor;
    store.state.config.performanceTabsColor = performanceTabsColor;
    store.state.config.performanceTabsActiveColor = performanceTabsActiveColor;
    store.state.config.performanceTabsTextColor = performanceTabsTextColor;
    const timeSync = await localSetTimezone(requestedTimezone);
    store.state.config.timezone = timeSync.timezone || requestedTimezone;
    if (changedPassword) store.state.config.passwordHash = await hashPassword(input.newPassword);
    store.addActivity('settings', changedPassword ? 'Administrator password was changed.' : 'Appliance settings were updated.');
    await store.save();
    if (changedPassword) {
      await localSyncShareAdministrator({
        username: store.state.config.username,
        password: input.newPassword,
        shares: store.state.shares.map(share => ({
          id:String(share.id || ''),
          name:String(share.name || ''),
          protocol:String(share.protocol || ''),
          username:String(share.username || '')
        }))
      });
      sessions.clear();
    }
    return send(res, 200, { ok: true, signInRequired: changedPassword }, changedPassword ? { 'Set-Cookie': sessionCookie(req, '', 0) } : {});
  }

  if (req.method === 'GET' && url.pathname === '/api/containers/inventory') {
    if (!requireAnyPermission(res, permissions, ['containers.manage', 'storage.view', 'system.view'])) return;
    // The Containers page only needs existing LXC records and capability
    // state. Keep storage/template discovery out of that critical path; the
    // creation wizard requests the full inventory when it is opened.
    if (url.searchParams.get('summary') === '1') {
      return send(res, 200, containerPublisher.decorate(await localContainerSummary()));
    }
    const withDeadline = (promise, fallback, ms = 4000) => Promise.race([
      promise,
      new Promise(resolve => setTimeout(() => resolve(fallback), ms))
    ]);
    const [containers, storagePools, templateLibrary] = await Promise.all([
      localContainerSummary(),
      withDeadline(listStoragePools().catch(() => ({ pools: [] })), { pools: [] }),
      withDeadline(listContainerTemplates().catch(() => ({ templates: [] })), { templates: [] })
    ]);
    const writable = (storagePools.pools || []).filter(pool => pool.online && pool.writable && pool.content?.includes('rootdir'));
    containers.pools = writable.map(pool => pool.id);
    containers.storageDetails = writable;
    containers.images = [
      ...(templateLibrary.templates || []).map(item => ({
        id: item.id,
        label: `${item.filename} · ${item.storageLabel}`,
        source: 'template-library',
        filename: item.filename,
        storageLabel: item.storageLabel,
        sizeBytes: item.sizeBytes
      })),
      ...(containers.images || [])
    ];
    containers.templateCount = (templateLibrary.templates || []).length;
    return send(res, 200, containerPublisher.decorate(containers));
  }
  if(req.method==='GET'&&url.pathname==='/api/catalog/icon'){
    if(!requirePermission(res,permissions,'apps.manage'))return;
    const id=String(url.searchParams.get('id')||'');if(!/^[a-z0-9._-]{1,160}$/.test(id))return send(res,400,{error:'Invalid catalog application'});
    const app=catalog.find(item=>item.id===id)||(await communityCatalog()).apps.find(item=>item.id===id);
    if(!app)return send(res,404,{error:'Catalog application not found'});
    const icon=await appIconCache.get(app);if(!icon)return send(res,404,{error:'Application thumbnail unavailable'});
    res.writeHead(200,{'Content-Type':icon.contentType,'Content-Length':icon.buffer.length,'Cache-Control':'private, max-age=86400','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'; style-src 'unsafe-inline'"});return res.end(icon.buffer);
  }
  if (req.method === 'GET' && url.pathname === '/api/catalog/builtin') {
    if (!requirePermission(res, permissions, 'apps.manage')) return;
    return send(res, 200, { catalog, count: catalog.length });
  }
  if (req.method === 'GET' && url.pathname === '/api/catalog/community') {
    if (!requirePermission(res, permissions, 'apps.manage')) return;
    const refresh = url.searchParams.get('refresh') === '1';
    const community = await communityCatalog({ refresh });
    return send(res, 200, community);
  }
  if (req.method === 'POST' && /^\/api\/catalog\/community\/[a-z0-9._-]+\/install$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'apps.manage')) return;
    const id = decodeURIComponent(url.pathname.split('/')[4] || '');
    const installed = await installCommunityApp(id);
    invalidateRuntimeInventory();
    store.addActivity('app', `Community app ${installed.name || id} was installed from ${installed.source || 'community catalog'}.`);
    await store.save();
    return send(res, 201, installed);
  }
  if (req.method === 'GET' && url.pathname === '/api/vms/create-options') {
    if (!requirePermission(res, permissions, 'vms.manage')) return;
    return send(res, 200, await vmCreateInventory());
  }
  if (req.method === 'GET' && url.pathname === '/api/vms/editor') {
    if (!requirePermission(res, permissions, 'vms.manage')) return;
    return send(res, 200, await vmEditorInventory(url.searchParams.get('id') || ''));
  }
  if (req.method === 'GET' && url.pathname === '/api/runtimes') {
    if (!requireAnyPermission(res, permissions, ['apps.manage', 'containers.manage', 'vms.manage', 'storage.view', 'system.view'])) return;
    const runtimes = await getRuntimeInventoryCached(url.searchParams.get('refresh') === '1');
    containerPublisher.decorate(runtimes.containers);
    return send(res, 200, { ...runtimes, catalog });
  }
  if (req.method === 'POST' && /^\/api\/catalog\/[a-z0-9-]+\/install$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'apps.manage')) return;
    const id = url.pathname.split('/')[3];
    const input = await bodyJson(req);
    const app = catalog.find(item => item.id === id);
    const installed = await installCatalogApp(id, input);
    invalidateRuntimeInventory();
    let firewall = null;
    if (installed?.port) {
      firewall = await localNetworkAction({ action: 'firewall-add', decision: 'allow', protocol: 'tcp', port: installed.port, source: '' })
        .catch(error => ({ warning: error.message }));
    }
    store.addActivity('app', `Catalog app ${id} instance ${installed.instanceName || 'default'} was installed as a Docker container.`);
    await store.save();
    return send(res, 201, { ...installed, firewall });
  }
  if (req.method === 'POST' && /^\/api\/catalog\/[a-z0-9-]+\/update$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'apps.manage')) return;
    const id = url.pathname.split('/')[3];
    const result = await updateCatalogApp(id, await bodyJson(req));
    invalidateRuntimeInventory();
    store.addActivity('app', `App ${id} resource limits were updated.`);
    await store.save();
    return send(res, 200, result);
  }

  if (req.method === 'POST' && /^\/api\/catalog\/[a-z0-9-]+\/(start|stop|restart|remove)$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'apps.manage')) return;
    const [, , , id, action] = url.pathname.split('/');
    const input = await bodyJson(req);
    const result = await manageCatalogApp(id, action, input.instanceName || 'default', {containerId:input.containerId,confirmation:input.confirmation});
    invalidateRuntimeInventory();
    // A client-supplied port is not proof of firewall-rule ownership.
    // Retain rules until the administrator explicitly removes them.
    store.addActivity('app', `App ${id} instance ${result.instanceName}: ${action}.`);
    await store.save();
    return send(res, 200, result);
  }
  const runtimeJobRoute=url.pathname.match(/^\/api\/runtime-create\/(container|vm)\/([a-f0-9]{32})$/i);
  if(runtimeJobRoute&&['GET','POST'].includes(req.method)){
    const [,kind,id]=runtimeJobRoute;
    if(!requirePermission(res,permissions,kind==='container'?'containers.manage':'vms.manage'))return;
    if(req.method==='GET')return send(res,200,runtimeCreateJobs.get(id,username,kind));
    return send(res,202,runtimeCreateJobs.start(id,username,kind,await bodyJson(req)));
  }
  if (req.method === 'POST' && url.pathname === '/api/containers') {
    if (!requirePermission(res, permissions, 'containers.manage')) return;
    const input = await bodyJson(req);
    if (input.action === 'publish' || input.action === 'auto-publish') {
      const id = String(input.id || '');
      const automatic = await automaticContainerApplication(id, {
        preferredPort: Number(input.targetPort) || 0,
        requestedHostPort: Number(input.hostPort) || 0,
        attempts: input.action === 'auto-publish' ? Math.max(1, Math.min(3, Number(input.attempts) || 3)) : 1
      });
      const publication = automatic.publication;
      if (!publication && input.action === 'publish' && Number(input.targetPort)) {
        // Preserve the advanced manual proxy as a compatibility fallback when
        // an application cannot answer the automatic HTTP/HTTPS probe.
        const direct = {
          id,
          mode: 'proxy',
          targetHost: automatic.targetHost,
          targetPort: Number(input.targetPort),
          hostPort: Number(input.hostPort),
          scheme: input.scheme === 'https' ? 'https' : 'http'
        };
        const fallback = await containerPublisher.configure(direct);
        try {
          await localNetworkAction({ action: 'firewall-add', decision: 'allow', protocol: 'tcp', port: fallback.hostPort, source: '' });
        } catch (error) {
          await containerPublisher.remove(fallback.id);
          throw error;
        }
        store.addActivity('container', `Container ${automatic.item.name} application published through LightNAS port ${fallback.hostPort}.`);
        await store.save();
        return send(res, 200, fallback);
      }
      if (!publication) {
        return send(res, 200, {
          id,
          publication: null,
          targetHost: automatic.targetHost,
          message: 'No HTTP or HTTPS application is listening yet. Direct LAN access will be detected automatically after the application starts.'
        });
      }
      const access = publication.mode === 'direct'
        ? `${publication.scheme}://${publication.targetHost}${(publication.scheme === 'https' && publication.targetPort === 443) || (publication.scheme === 'http' && publication.targetPort === 80) ? '' : `:${publication.targetPort}`}/`
        : `${publication.scheme}://${req.headers.host?.split(':')[0] || 'lightnas'}:${publication.hostPort}/`;
      store.addActivity('container', publication.mode === 'direct'
        ? `Container ${automatic.item.name} application detected for direct LAN access at ${access}.`
        : `Container ${automatic.item.name} application published through LightNAS port ${publication.hostPort}.`);
      await store.save();
      return send(res, 200, { ...publication, accessUrl: access });
    }
    if (input.action === 'unpublish') {
      const existing = containerPublisher.forContainer(String(input.id || ''));
      await containerPublisher.remove(String(input.id || ''));
      if (existing?.hostPort) await localNetworkAction({ action: 'firewall-remove-port', protocol: 'tcp', port: existing.hostPort });
      store.addActivity('container', `Container ${input.id} application publication was removed.`);
      await store.save();
      return send(res, 200, { id: input.id, publication: null });
    }
    const result = await createContainer(input);
    const id = String(input.id || input.name || result.id || result.name || '');
    if (input.action === 'delete') {
      const existing = containerPublisher.forContainer(id);
      await containerPublisher.remove(id);
      if (existing?.mode === 'proxy' && existing.hostPort) {
        await localNetworkAction({ action: 'firewall-remove-port', protocol: 'tcp', port: existing.hostPort }).catch(() => null);
      }
    }
    let application = null;
    if ((!input.action && result.status==='running') || input.action === 'start' || input.action === 'reboot') {
      const attempts = !input.action && String(input.image || '').startsWith('template:') ? 12 : 2;
      application = await automaticContainerApplication(id, { attempts }).catch(() => null);
    }
    store.addActivity('container', input.action ? `Container ${result.name || id}: ${input.action}.` : `Container ${result.name || id} was created${result.warning?' with a warning':''}.`,result.warning?'warning':'success');
    await store.save();
    return send(res, input.action ? 200 : 201, application ? { ...result, application: application.publication } : result);
  }
  if (req.method === 'POST' && /^\/api\/containers\/[A-Za-z][A-Za-z0-9-]{1,39}\/exec$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'containers.manage')) return;
    const id = decodeURIComponent(url.pathname.split('/')[3]);
    const input = await bodyJson(req);
    const result = await localContainerCommand(id, input.command);
    return send(res, 200, result);
  }
  if (req.method === 'POST' && url.pathname === '/api/vms') {
    if (!requirePermission(res, permissions, 'vms.manage')) return;
    const input = await bodyJson(req);
    const result = await createVm(input);
    store.addActivity('vm', input.action ? `VM ${input.vmid}: ${input.action}.` : `Virtual machine ${result.name} was created.`);
    await store.save();
    return send(res, input.action ? 200 : 201, result);
  }
  if (req.method === 'POST' && url.pathname === '/api/proxmox/storage') {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const input = await bodyJson(req);
    const result = await proxmoxUpdateStorage(input.storage, input.content);
    store.addActivity('storage', `Proxmox storage ${result.storage} content policy updated.`);
    await store.save();
    return send(res, 200, result);
  }
  if (req.method === 'POST' && url.pathname === '/api/proxmox/disk-clean') {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const input = await bodyJson(req);
    const result = await proxmoxCleanDisk(input.path, input.confirm);
    store.addActivity('storage', `Disk ${result.path} partition/filesystem signatures were cleaned.`, 'warning');
    await store.save();
    return send(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/features') {
    if (!requireAnyPermission(res, permissions, ['overview.view', 'system.view', 'admin.view'])) return;
    return send(res, 200, await featureGateState());
  }

  if (req.method === 'GET' && url.pathname === '/api/license') {
    if (!isAdmin && !permissions.includes('system.view') && !hasPermission(permissions, 'settings.software.view') && !hasPermission(permissions, 'settings.software.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'Software settings permission is required.' });
    return send(res, 200, await licenseStatus({ instanceId: store.state.config.instanceId, version: SOFTWARE_VERSION }));
  }
  if (req.method === 'POST' && url.pathname === '/api/license/verify') {
    if (!isAdmin && !hasPermission(permissions, 'settings.software.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'Software management permission is required.' });
    const input = await bodyJson(req);
    const result = await verifyLicense({ licenseKey: input.licenseKey, instanceId: store.state.config.instanceId, version: SOFTWARE_VERSION });
    store.addActivity('license', `LightNAS ${result.edition} license was verified.`, 'success');
    await store.save();
    void refreshSignedUpdates().catch(() => {});
    return send(res, 200, result);
  }

  if (url.pathname.startsWith('/api/support/')) {
    if (context.apiToken || (!isAdmin && !hasPermission(permissions,'settings.software.manage') && !hasPermission(permissions,'settings.manage')))
      return send(res,403,{error:'Support requires a signed-in software administrator.'});
    const instanceId=store.state.config.instanceId;
    const status=await licenseStatus({instanceId,version:SOFTWARE_VERSION});
    if (req.method==='GET' && url.pathname==='/api/support/status')
      return send(res,200,{available:status.supportAvailable,expiresAt:status.expiresAt,configured:Boolean(supportEndpoint()),guides:status.supportAvailable?SUPPORT_GUIDES:[]});
    if (!status.supportAvailable) return send(res,403,{error:'A valid support entitlement is required.'});
    if (req.method==='GET' && url.pathname.startsWith('/api/support/guides/'))
      return send(res,200,await supportGuide(url.pathname.slice('/api/support/guides/'.length)));
    if (url.pathname==='/api/support/tickets' && ['GET','POST'].includes(req.method))
      return send(res,req.method==='POST'?201:200,await supportTickets({instanceId,
        input:req.method==='POST'?await bodyJson(req):undefined}));
    return send(res,404,{error:'Support endpoint not found.'});
  }

  if (req.method === 'GET' && url.pathname === '/api/software') {
    if (!isAdmin && !permissions.includes('system.view') && !hasPermission(permissions, 'settings.software.view') && !hasPermission(permissions, 'settings.software.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'Software settings permission is required.' });
    const local = await localSoftwareStatus(false);
    const context = await updateCheckContext(local.version);
    const status = url.searchParams.get('check') === '1'
      ? await signedUpdateCache.refresh(context)
      : signedUpdateCache.status(context);
    // A new setup or newly activated tier gets a check without blocking the UI.
    if (status.checkStatus === 'pending') void signedUpdateCache.refresh(context).catch(() => {});
    return send(res, 200, { ...local, ...status });
  }
  if (req.method === 'POST' && url.pathname === '/api/software/update') {
    if (!isAdmin && !hasPermission(permissions, 'settings.software.manage') && !hasPermission(permissions, 'settings.manage')) return send(res, 403, { error: 'Software management permission is required.' });
    const result = await localSoftwareUpdate();
    store.addActivity('update', 'LightNAS software update was started.', 'info');
    await store.save();
    return send(res, 202, result);
  }

  if (req.method === 'POST' && ['/api/backups/s3/recovery/list', '/api/backups/s3/recovery/details', '/api/backups/s3/recovery/download', '/api/backups/s3/recovery/verify'].includes(url.pathname)) {
    if (!isAdmin || context.apiToken || !context.session) return send(res, 403, { error: 'Administrator session required.' });
    if (!s3BackupApproval) return send(res, 409, { error: 'Native S3 recovery is not configured on this appliance.' });
    const action = url.pathname.split('/').at(-1);
    const result = await s3BackupApproval[action](context.session, await bodyJson(req));
    if (!result.bytes) return send(res, result.status, result.body);
    const encodedName = encodeURIComponent(result.name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="lightnas-restore"; filename*=UTF-8''${encodedName}`,
      'Content-Length': result.bytes.length,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    return res.end(result.bytes);
  }

  if (req.method === 'POST' && ['/api/backups/s3/preview', '/api/backups/s3/run'].includes(url.pathname)) {
    if (!isAdmin || context.apiToken || !context.session) return send(res, 403, { error: 'Administrator session required.' });
    if (!s3BackupApproval?.fileJobsEnabled) return send(res, 409, { error: 'Native S3 file jobs are not configured on this appliance.' });
    const action = url.pathname.endsWith('/preview') ? 'preview' : 'execute';
    const result = await s3BackupApproval[action](context.session, await bodyJson(req));
    return send(res, result.status, result.body);
  }

  if (req.method === 'POST' && url.pathname === '/api/backups/s3/check') {
    if (!isAdmin || context.apiToken || !context.session) return send(res, 403, { error: 'Administrator session required.' });
    if (Object.keys(await bodyJson(req)).length) return send(res, 400, { error: 'Use the S3 destination configured on the host.' });
    return send(res, 200, await checkS3BackupDestination());
  }

  if (req.method === 'GET' && url.pathname === '/api/backups/jobs') {
    if (!requirePermission(res, permissions, 'backup.manage')) return;
    return send(res, 200, { jobs: store.state.backupJobs || [] });
  }
  if (req.method === 'POST' && url.pathname === '/api/backups/jobs') {
    if (!requirePermission(res, permissions, 'backup.manage')) return;
    const input = await bodyJson(req);
    const storage = String(input.storage || '').trim();
    const schedule = String(input.schedule || '').trim() || 'daily 04:00';
    const selection = String(input.selection || '').trim() || 'All NAS data';
    if (!storage) return send(res, 400, { error:'Choose a backup storage target.' });
    const job = {
      id: randomUUID(),
      enabled: input.enabled !== false,
      node: String(input.node || store.state.config?.deviceName || 'LightNAS'),
      schedule: schedule.slice(0, 80),
      nextRun: null,
      storage: storage.slice(0, 120),
      comment: String(input.comment || '').slice(0, 240),
      retention: String(input.retention || 'Keep last 7').slice(0, 120),
      selection: selection.slice(0, 400),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    store.state.backupJobs ||= [];
    store.state.backupJobs.push(job);
    store.addActivity('backup', `Backup job ${job.id} was created for ${job.storage}.`);
    await store.save();
    return send(res, 201, job);
  }
  if (req.method === 'PATCH' && /^\/api\/backups\/jobs\/[^/]+$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'backup.manage')) return;
    const id = decodeURIComponent(url.pathname.split('/').pop());
    const job = (store.state.backupJobs || []).find(item => item.id === id);
    if (!job) return send(res, 404, { error:'Backup job was not found.' });
    const input = await bodyJson(req);
    if ('enabled' in input) job.enabled = Boolean(input.enabled);
    for (const key of ['node','schedule','storage','comment','retention','selection']) {
      if (key in input) job[key] = String(input[key] || '').trim().slice(0, key === 'selection' ? 400 : key === 'comment' ? 240 : 120);
    }
    if (!job.storage) return send(res, 400, { error:'Choose a backup storage target.' });
    job.updatedAt = new Date().toISOString();
    store.addActivity('backup', `Backup job ${job.id} was updated.`);
    await store.save();
    return send(res, 200, job);
  }
  if (req.method === 'DELETE' && /^\/api\/backups\/jobs\/[^/]+$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'backup.manage')) return;
    const id = decodeURIComponent(url.pathname.split('/').pop());
    const before = (store.state.backupJobs || []).length;
    store.state.backupJobs = (store.state.backupJobs || []).filter(item => item.id !== id);
    if (store.state.backupJobs.length === before) return send(res, 404, { error:'Backup job was not found.' });
    store.addActivity('backup', `Backup job ${id} was removed.`);
    await store.save();
    return send(res, 200, { id, removed:true });
  }
  if (req.method === 'POST' && /^\/api\/backups\/jobs\/[^/]+\/run$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'backup.manage')) return;
    const id = decodeURIComponent(url.pathname.split('/')[4]);
    const job = (store.state.backupJobs || []).find(item => item.id === id);
    if (!job) return send(res, 404, { error:'Backup job was not found.' });
    job.lastRequestedAt = new Date().toISOString();
    store.addActivity('backup', `Manual backup run requested for a legacy definition without an execution adapter: ${job.id}.`, 'warning');
    await store.save();
    return send(res, 409, { id, queued:false, error:'This legacy definition cannot execute backups. Create an approved protection task in Backups.', workflow:'/api/storage/agent/preview' });
  }

  if (req.method === 'GET' && url.pathname === '/api/logs') {
    if (!requirePermission(res, permissions, 'audit.view')) return;
    const limit = Math.max(20, Math.min(500, Number(url.searchParams.get('limit') || 250)));
    return send(res, 200, { logs: store.state.activity.slice(0, limit) });
  }

  if (req.method === 'GET' && url.pathname === '/api/overview') {
    // Login/home must stay fast on old CPUs and 2 GiB systems. Filesystem
    // metadata is cheap, while ZFS/pool probing can take seconds on cold or
    // disconnected storage. Serve the last warm storage inventory immediately
    // and refresh it in the background instead of blocking the whole UI.
    const [system, filesystems] = await Promise.all([getSystemSnapshot(), getFilesystems()]);
    const storage = overviewStorageCache || quickStorageSummary(filesystems);
    if (!overviewStorageCache || Date.now() - overviewStorageCacheAt >= OVERVIEW_STORAGE_TTL_MS) warmOverviewStorage();
    return send(res, 200, {
      appliance: {
        deviceName: isAdmin || account.showDeviceName ? store.state.config.deviceName : '',
        deviceNameVisible: Boolean(isAdmin || account.showDeviceName),
        online: true,
        brandName: store.state.config.brandName || 'LightNAS',
        logoMode: store.state.config.logoMode === 'text' ? 'text' : 'picture',
        accentColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.accentColor || '')) ? store.state.config.accentColor : '#00b83f',
        sidebarColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.sidebarColor || '')) ? store.state.config.sidebarColor : '#ffffff',
        contentColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.contentColor || '')) ? store.state.config.contentColor : '#f4f7f4',
        sidebarTextColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.sidebarTextColor || '')) ? store.state.config.sidebarTextColor : '#242b32',
        contentTextColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.contentTextColor || '')) ? store.state.config.contentTextColor : '#242b32',
        primaryButtonColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.primaryButtonColor || '')) ? store.state.config.primaryButtonColor : (store.state.config.accentColor || '#00b83f'),
        loginButtonColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.loginButtonColor || '')) ? store.state.config.loginButtonColor : (store.state.config.primaryButtonColor || store.state.config.accentColor || '#00b83f'),
        topbarColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.topbarColor || '')) ? store.state.config.topbarColor : (store.state.config.contentColor || '#f4f7f4'),
        panelColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.panelColor || '')) ? store.state.config.panelColor : (store.state.config.contentColor || '#ffffff'),
        inputColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.inputColor || '')) ? store.state.config.inputColor : '#f9fbfd',
        performanceTabsColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.performanceTabsColor || '')) ? store.state.config.performanceTabsColor : (store.state.config.panelColor || '#ffffff'),
        performanceTabsActiveColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.performanceTabsActiveColor || '')) ? store.state.config.performanceTabsActiveColor : (store.state.config.accentColor || '#00b83f'),
        performanceTabsTextColor: /^#[0-9a-f]{6}$/i.test(String(store.state.config.performanceTabsTextColor || '')) ? store.state.config.performanceTabsTextColor : (store.state.config.contentTextColor || '#242b32'),
        username,
        role: isAdmin ? 'administrator' : context.apiToken ? 'api' : 'user',
        ...(clusterWorkspacePreview && isAdmin && !context.apiToken && context.session ? {clusterWorkspacePreview:true} : {}),
        ...(!context.apiToken ? {regional:validatedRegional(account.regional) ?? defaultRegional} : {}),
        ...(isAdmin && !context.apiToken && context.session && s3BackupApproval ? { nativeS3Recovery: true, ...(s3BackupApproval.fileJobsEnabled ? { nativeS3FileJobs: true } : {}) } : {}),
        permissions,
        timezone: store.state.config.timezone,
        avatar: Boolean(account.avatarExt),
        logo: true,
        customLogo: Boolean(store.state.config.logoExt),
        defaultBranding: usesDefaultBranding(store.state.config),
        features: { ...DEFAULT_FEATURES, ...(store.state.config.features || {}) }
      },
      system, filesystems, storage, host: null,
      shares: [
        ...await managedSharesForAdmin(system?.network?.primaryIpv4||String(req.headers.host||'').split(':')[0]||'lightnas',isAdmin),
        publicLibraryShare(system?.network?.primaryIpv4 || String(req.headers.host || '').split(':')[0] || 'lightnas', store.state.config.username),
        ...store.state.shares.map(share => publicShare(share, system?.network?.primaryIpv4 || String(req.headers.host || '').split(':')[0] || 'lightnas'))
      ], activity: store.state.activity.slice(0, 8)
    });
  }
  if (url.pathname === '/api/lds/cluster' && ['GET', 'POST'].includes(req.method)) {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    if (req.method === 'GET') return send(res,200,await ldsManagement.status());
    const input = await bodyJson(req);
    if (input.confirm !== true || typeof input.binding !== 'string' || !/^[0-9a-f]{64}$/.test(input.binding))
      return send(res,400,{error:'Run the LDS setup checks and confirm initialization.'});
    const result = await ldsManagement.init(input.binding);
    return send(res,result.status,result.error ? {error:result.error} : result.cluster);
  }
  if (url.pathname === '/api/lds/mount' && ['GET', 'POST'].includes(req.method)) {
    if (!isAdmin || context.apiToken) return send(res,403,{error:'Administrator session required.'});
    if (req.method === 'GET') {
      const [mount, cluster] = await Promise.all([localLdsLiveMount(), ldsManagement.status()]);
      const canMount = mount.available && mount.state === 'unmounted' &&
        cluster.phase === 'initialized' && cluster.reachable >= cluster.required;
      return send(res,200,{...mount,canMount,binding:canMount ? cluster.binding : undefined});
    }
    const input = await bodyJson(req);
    if (!['mount','unmount'].includes(input.operation) || input.confirm !== true)
      return send(res,400,{error:'Confirm the LDS mount operation.'});
    if (input.operation === 'mount') {
      const cluster = await ldsManagement.status();
      if (cluster.phase !== 'initialized' || cluster.reachable < cluster.required || input.binding !== cluster.binding)
        return send(res,409,{error:'Refresh LDS: the initialized cluster and write quorum must be available.'});
    }
    return send(res,200,await localLdsLiveMount(input.operation,input.binding));
  }
  if (req.method === 'GET' && url.pathname === '/api/lds/status') {
    if (!requirePermission(res, permissions, 'storage.view')) return;
    const [status, inventory] = await Promise.all([ldsStatus(), refreshOverviewStorage(true).catch(() => null)]);
    return send(res, 200, { ...status, volumeInventoryAvailable: Boolean(inventory), attachedVolumes: (inventory?.attachedVolumes || []).map(({device,mountPoint,type,capacitySource,totalBytes,availableBytes}) => ({device,mountPoint,type,capacitySource,totalBytes,availableBytes})) });
  }
  if (req.method === 'GET' && url.pathname === '/api/storage/scan') {
    if (!requirePermission(res, permissions, 'storage.view')) return;
    const storage = await refreshOverviewStorage(true);
    return send(res, 200, {
      disks: (storage.disks || []).map(item => ({ path: item.path, sizeBytes: item.sizeBytes, system: item.system, blank: item.blank })),
      attachedVolumes: (storage.attachedVolumes || []).map(item => ({ device: item.device, mountPoint: item.mountPoint, totalBytes: item.totalBytes }))
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/network') {
    if (!requirePermission(res, permissions, 'network.view')) return;
    const [observed, control] = await Promise.all([
      networkInventory(),
      localNetworkInventory().catch(error => ({ editable: false, manager: null, reason: error.message, devices: [], connections: [], wifi: [] }))
    ]);
    return send(res, 200, { ...observed, control, host: null });
  }
  if (req.method === 'POST' && url.pathname === '/api/network') {
    const input = await bodyJson(req);
    const networkActionName = String(input.action || '');
    if (networkActionName.startsWith('firewall-')) {
      if (!requireAnyPermission(res, permissions, ['firewall.manage', 'network.manage'])) return;
    } else if (!requirePermission(res, permissions, 'network.manage')) return;
    // Never fall back to an uncheckpointed local implementation on an older
    // host-agent: its network/firewall actions can disconnect management.
    const result = await localNetworkAction(input);
    store.addActivity('network', result.pendingConfirmation
      ? `Network action ${result.action} awaiting connectivity confirmation.`
      : `Network action ${result.action} completed.`);
    await store.save();
    return send(res, result.pendingConfirmation ? 202 : 200, result);
  }
  if (req.method === 'GET' && url.pathname === '/api/appliance/health') {
    if (!isAdmin && !permissions.includes('system.view') && !permissions.includes('monitoring.view')) return send(res, 403, { error: 'System health access is required.' });
    return send(res, 200, await localApplianceHealth());
  }
  if (req.method === 'POST' && url.pathname === '/api/appliance/repair') {
    if (!isAdmin) return send(res, 403, { error: 'Only the appliance administrator can run automatic repair.' });
    const result = await localApplianceRepair();
    store.addActivity('health', result.healthy ? 'Automatic appliance repair completed successfully.' : 'Automatic appliance repair completed with items still needing attention.', result.healthy ? 'success' : 'warning');
    await store.save();
    return send(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/system') {
    if (!requireAnyPermission(res, permissions, ['system.view', 'monitoring.view'])) return;
    const local = await getSystemSnapshot();
    let host = null;
    try { host = (await runtimeInventory()).virtualization?.host || null; } catch {}
    return send(res, 200, { ...local, host });
  }
  if (req.method === 'GET' && url.pathname === '/api/storage') {
    if (!requirePermission(res, permissions, 'storage.view')) return;
    const [filesystems, storage, runtimes] = await Promise.all([getFilesystems(), getStorageInventory(), runtimeInventory()]);
    return send(res, 200, { filesystems, ...storage, host: runtimes.virtualization?.host || null });
  }

  if (req.method === 'GET' && url.pathname === '/api/storage/pools') {
    if (!requirePermission(res, permissions, 'storage.view')) return;
    return send(res, 200, await listStoragePools());
  }
  if (req.method === 'POST' && url.pathname === '/api/storage/pools') {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const pool = await createStoragePool(await bodyJson(req));
    store.addActivity('storage', `Storage ${pool.name} was created on ${pool.mountPoint}.`);
    await store.save();
    return send(res, 201, { pool });
  }
  if (req.method === 'PATCH' && /^\/api\/storage\/pools\/[A-Za-z][A-Za-z0-9_-]{1,31}$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const id = url.pathname.split('/').pop();
    const pool = await updateStoragePool(id, await bodyJson(req));
    store.addActivity('storage', `Storage ${pool.name} content policy was updated.`);
    await store.save();
    return send(res, 200, { pool });
  }
  if (req.method === 'DELETE' && /^\/api\/storage\/pools\/[A-Za-z][A-Za-z0-9_-]{1,31}$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const id = url.pathname.split('/').pop();
    const result = await deleteStoragePool(id);
    store.addActivity('storage', `Storage definition ${id} was removed; files were preserved.`);
    await store.save();
    return send(res, 200, result);
  }
  if (req.method === 'GET' && /^\/api\/storage\/pools\/[A-Za-z][A-Za-z0-9_-]{1,31}\/content$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.view')) return;
    const id = url.pathname.split('/')[4];
    const type = url.searchParams.get('type') || 'iso';
    return send(res, 200, await listStorageContent(id, type));
  }
  if (req.method === 'PUT' && /^\/api\/storage\/pools\/[A-Za-z][A-Za-z0-9_-]{1,31}\/upload$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const id = url.pathname.split('/')[4];
    const type = url.searchParams.get('type') || '';
    const name = url.searchParams.get('name') || '';
    const result = await uploadStorageContent(id, type, name, req);
    if(result.complete){
      store.addActivity('storage', `${type} file ${result.name} was uploaded to ${id}.`);
      await store.save();
    }
    return send(res, 201, result);
  }
  if (req.method === 'POST' && /^\/api\/storage\/pools\/[A-Za-z][A-Za-z0-9_-]{1,31}\/import$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const id = url.pathname.split('/')[4];
    const input = await bodyJson(req);
    const result = await importStorageContent(id, input.type, input.url);
    store.addActivity('storage', `${input.type} file ${result.name} was imported to ${id}.`);
    await store.save();
    return send(res, 201, result);
  }
  if (req.method === 'DELETE' && /^\/api\/storage\/pools\/[A-Za-z][A-Za-z0-9_-]{1,31}\/content$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'storage.manage')) return;
    const id = url.pathname.split('/')[4];
    const type = url.searchParams.get('type') || '';
    const name = url.searchParams.get('name') || '';
    const result = await deleteStorageContent(id, type, name);
    store.addActivity('storage', `${type} file ${name} was removed from ${id}.`);
    await store.save();
    return send(res, 200, result);
  }

  if (req.method === 'GET' && url.pathname === '/api/vm/guest-tools') {
    if (!requireAnyPermission(res, permissions, ['vms.view', 'vms.manage'])) return;
    return send(res, 200, await vmGuestToolsInventory());
  }
  if (req.method === 'POST' && url.pathname === '/api/vm/guest-tools/windows') {
    if (!requirePermission(res, permissions, 'vms.manage')) return;
    const input = await bodyJson(req);
    const media = await ensureWindowsVirtioDrivers(String(input.storageId || ''));
    store.addActivity('vm', `Windows VirtIO guest driver media ${media.name} is ready for virtual machines.`);
    await store.save();
    return send(res, media.downloaded ? 201 : 200, { media });
  }

  if (req.method === 'GET' && url.pathname === '/api/templates') {
    if (!requireAnyPermission(res, permissions, ['storage.view', 'containers.manage'])) return;
    const library = await listContainerTemplates();
    return send(res, 200, library);
  }
  if (req.method === 'GET' && url.pathname === '/api/templates/catalog') {
    if (!requirePermission(res, permissions, 'containers.manage')) return;
    return send(res, 200, { source: 'System image catalog', templates: await proxmoxTemplateCatalog() });
  }
  if (req.method === 'PUT' && url.pathname === '/api/templates/upload') {
    if (!requirePermission(res, permissions, 'containers.manage')) return;
    const storageId = url.searchParams.get('storage') || '';
    const filename = url.searchParams.get('name') || '';
    const template = await uploadContainerTemplate(storageId, filename, req);
    store.addActivity('container-template', `Container template ${template.filename} was uploaded to ${template.storageLabel}.`);
    await store.save();
    return send(res, 201, { template });
  }
  if (req.method === 'POST' && url.pathname === '/api/templates/import') {
    if (!requirePermission(res, permissions, 'containers.manage')) return;
    const input = await bodyJson(req);
    const template = await importContainerTemplate({
      storageId: input.storageId,
      url: input.url,
      proxmoxTemplate: input.proxmoxTemplate
    });
    store.addActivity('container-template', `Container template ${template.filename} was imported to ${template.storageLabel}.`);
    await store.save();
    return send(res, 201, { template });
  }
  if (req.method === 'DELETE' && url.pathname === '/api/templates') {
    if (!requirePermission(res, permissions, 'containers.manage')) return;
    const id = url.searchParams.get('id') || '';
    const result = await deleteContainerTemplate(id);
    store.addActivity('container-template', 'A container template was removed.');
    await store.save();
    return send(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/user-files/list') {
    if (!requireOwner(res, context)) return;
    const input = await bodyJson(req);
    if (typeof input.currentPassword !== 'string' || !(await verifyPassword(input.currentPassword, store.state.config.passwordHash))) {
      return send(res, 403, { error: 'Administrator password is incorrect.' });
    }
    const target = String(input.username || '').trim();
    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(target) || !store.state.users.some(user => user.username === target)) {
      return send(res, 404, { error: 'User not found.' });
    }
    const relative = String(input.path || '').replace(/^\/+|\/+$/g, '');
    const scoped = [`Users/${target}`, relative].filter(Boolean).join('/');
    return send(res, 200, {
      username: target,
      path: relative,
      entries: await listFiles(scoped)
    });
  }

  if (req.method === 'PUT' && url.pathname === '/api/files/chunk') {
    if (!requireAnyPermission(res, permissions, ['files.own', 'files.write'])) return;
    const requestedPath = url.searchParams.get('path') || '';
    const path = scopedFilePath(context, requestedPath, ['files.write']);
    if (path === null) return send(res, 403, { error: 'File modification access is required.' });

    const uploadId = String(url.searchParams.get('uploadId') || '');
    const offset = Number(url.searchParams.get('offset'));
    const totalBytes = Number(url.searchParams.get('total'));
    const chunk = await bodyBuffer(req, 3 * 1024 * 1024, 'Upload chunk is too large.');
    const scope = privateFileScope(context, ['files.write']);
    const quotaBytes = scope ? (Number(account?.storageQuotaBytes) > 0 ? Number(account.storageQuotaBytes) : DEFAULT_USER_STORAGE_QUOTA_BYTES) : 0;
    const result = await uploadFileChunk(path, {
      uploadId,
      offset,
      totalBytes,
      data: chunk,
      quotaRoot: scope || '',
      quotaBytes
    });
    if (result.complete) {
      store.addActivity('file', `File ${requestedPath} was uploaded in chunks.`);
      await store.save();
      enqueueMediaWarm(path);
    }
    return send(res, result.complete ? 201 : 200, { ok: true, ...result });
  }

  if (url.pathname === '/api/files') {
    const requestedPath = url.searchParams.get('path') || '';
    if (context.isAdmin && /^Users(?:\/|$)/i.test(requestedPath)) {
      return send(res, 403, { error: 'Private user libraries are protected. Open them from the password-protected Users area.' });
    }
    if (req.method === 'GET') {
      if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.read'])) return;
      const scope = privateFileScope(context, ['files.read']);
      if (scope === null) return send(res, 403, { error: 'File access is required.' });
      if (!requestedPath && url.searchParams.get('folders') === '1') {
        const folders = await listAllFolders(scope);
        return send(res, 200, { path: '', ...folders });
      }
      if (!requestedPath && url.searchParams.get('all') === '1') {
        const all = await listAllFiles(url.searchParams.get('refresh') === '1', scope);
        return send(res, 200, { path: '', ...all });
      }
      const path = scopedFilePath(context, requestedPath, ['files.read']);
      const entries = await listFiles(path);
      return send(res, 200, {
        path: requestedPath,
        entries: context.isAdmin && !requestedPath ? entries.filter(entry => entry.name !== 'Users') : entries,
        truncated: false
      });
    }
    if (req.method === 'DELETE') {
      if (!requireAnyPermission(res, permissions, ['files.own', 'files.delete', 'files.write'])) return;
      const path = scopedFilePath(context, requestedPath, ['files.delete', 'files.write']);
      if (path === null) return send(res, 403, { error: 'File modification access is required.' });
      await deleteEntry(path); store.addActivity('file', `File entry ${requestedPath} was deleted.`); await store.save(); return send(res, 200, { ok: true });
    }
    if (!requireAnyPermission(res, permissions, ['files.own', 'files.write'])) return;
    const path = scopedFilePath(context, requestedPath, ['files.write']);
    if (path === null) return send(res, 403, { error: 'File modification access is required.' });
    if (req.method === 'POST') { await createFolder(path); store.addActivity('file', `Folder ${requestedPath} was created.`); await store.save(); return send(res, 201, { ok: true }); }
    if (req.method === 'PUT') {
      const scope = privateFileScope(context, ['files.write']);
      const quotaBytes = scope ? (Number(account?.storageQuotaBytes) > 0 ? Number(account.storageQuotaBytes) : DEFAULT_USER_STORAGE_QUOTA_BYTES) : 0;
      await uploadFile(path, req, { quotaRoot: scope || '', quotaBytes });
      store.addActivity('file', `File ${requestedPath} was uploaded.`);
      await store.save();
      enqueueMediaWarm(path);
      return send(res, 201, { ok: true });
    }
  }
  if (req.method === 'GET' && url.pathname === '/api/files/quota') {
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.read'])) return;
    const scope = privateFileScope(context, ['files.read']);
    if (!scope) return send(res, 200, { scoped: false, quotaBytes: null, usedBytes: null, remainingBytes: null });
    const quotaBytes = Number(account?.storageQuotaBytes) > 0 ? Number(account.storageQuotaBytes) : DEFAULT_USER_STORAGE_QUOTA_BYTES;
    const usedBytes = await fileUsage(scope);
    return send(res, 200, { scoped: true, quotaBytes, usedBytes, remainingBytes: Math.max(0, quotaBytes - usedBytes) });
  }

  if (req.method === 'POST' && url.pathname === '/api/files/prewarm') {
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.read'])) return;
    const input = await bodyJson(req);
    const paths = Array.isArray(input.paths) ? input.paths.slice(0, 24) : [];
    let queued = 0;
    for (const requested of paths) {
      const relative = scopedFilePath(context, String(requested || ''), ['files.read']);
      if (relative === null) continue;
      enqueueMediaWarm(relative);
      queued += 1;
    }
    return send(res, 202, { ok:true, queued });
  }

  if (req.method === 'GET' && url.pathname === '/api/files/thumbnail') {
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.read'])) return;
    const path = scopedFilePath(context, url.searchParams.get('path') || '', ['files.read']);
    if (path === null) return send(res, 403, { error: 'File access is required.' });
    const thumbnail = await thumbnailFor(path, { preview: url.searchParams.get('preview') === '1' });
    res.writeHead(200, { 'Content-Type': thumbnail.contentType, 'Content-Length': thumbnail.size, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': csp });
    return createReadStream(thumbnail.path).pipe(res);
  }

  if (req.method === 'GET' && url.pathname === '/api/files/archive') {
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.download', 'files.read'])) return;
    const requested = url.searchParams.get('path') || '';
    const relative = scopedFilePath(context, requested, ['files.download', 'files.read']);
    if (relative === null) return send(res, 403, { error: 'File download access is required.' });
    const data = await downloadEntry(relative);
    if (!data.directory) return send(res, 400, { error: 'Select a folder to download.' });
    const folderName = basename(data.path) || 'folder';
    res.writeHead(200, {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(folderName + '.tar.gz')}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': csp
    });
    const archive = spawn('tar', ['-czf', '-', '-C', dirname(data.path), folderName], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    archive.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk.toString('utf8'); });
    archive.on('error', error => { if (!res.destroyed) res.destroy(error); });
    archive.on('close', code => {
      if (code !== 0 && !res.destroyed) res.destroy(new Error(stderr.trim() || `Folder archive failed with exit code ${code}.`));
    });
    res.on('close', () => { if (!archive.killed) archive.kill('SIGTERM'); });
    return archive.stdout.pipe(res);
  }

  if (req.method === 'GET' && url.pathname === '/api/files/video-preview') {
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.read'])) return;
    const relative = scopedFilePath(context, url.searchParams.get('path') || '', ['files.read']);
    if (relative === null) return send(res, 403, { error: 'File access is required.' });
    const filename = relative.split('/').pop() || 'video';
    const extension = extname(filename).toLowerCase();
    const supportedVideo = new Set([
      '.mp4', '.m4v', '.mov', '.qt', '.webm', '.ogv', '.mkv', '.avi', '.wmv', '.asf',
      '.flv', '.f4v', '.mpeg', '.mpg', '.mpe', '.m2v', '.mts', '.m2ts', '.m2t', '.ts',
      '.3gp', '.3g2', '.vob', '.mxf', '.rm', '.rmvb', '.divx', '.mod', '.tod', '.dat'
    ]);
    if (!supportedVideo.has(extension)) return send(res, 415, { error: 'This file is not a supported video preview format.' });
    const preview = await cachedVideoPreview(relative);
    return streamRangedMedia(req, res, preview, 'video/mp4');
  }

  if (req.method === 'GET' && url.pathname === '/api/files/download') {
    if (!requireAnyPermission(res, permissions, ['files.view.own', 'files.own', 'files.download', 'files.read'])) return;
    const requested = url.searchParams.get('path') || '';
    const path = scopedFilePath(context, requested, ['files.download', 'files.read']);
    if (path === null) return send(res, 403, { error: 'File download access is required.' });
    const filename = requested.split('/').pop() || 'file';
    const data = await downloadFile(path);
    const extension = extname(filename).toLowerCase();
    const mime = mimeTypes[extension] || 'application/octet-stream';
    const previewable = mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/') || mime.startsWith('text/') || mime === 'application/pdf' || mime.startsWith('application/xml');

    const range = String(req.headers.range || '');
    const commonHeaders = {
      'Content-Type': mime,
      'Content-Disposition': `${previewable ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': mime.startsWith('video/') || mime.startsWith('audio/') ? 'private, max-age=300' : 'no-store',
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': csp
    };

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match) {
        res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${data.size}` });
        return res.end();
      }
      let start = match[1] ? Number(match[1]) : null;
      let end = match[2] ? Number(match[2]) : null;
      if (start === null && end !== null) {
        const suffix = Math.max(0, Math.min(end, data.size));
        start = Math.max(0, data.size - suffix);
        end = data.size - 1;
      } else {
        start ??= 0;
        end ??= data.size - 1;
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= data.size) {
        res.writeHead(416, { ...commonHeaders, 'Content-Range': `bytes */${data.size}` });
        return res.end();
      }
      end = Math.min(end, data.size - 1);
      const length = end - start + 1;
      res.writeHead(206, {
        ...commonHeaders,
        'Content-Length': length,
        'Content-Range': `bytes ${start}-${end}/${data.size}`
      });
      return createReadStream(data.path, { start, end }).pipe(res);
    }

    res.writeHead(200, { ...commonHeaders, 'Content-Length': data.size });
    return createReadStream(data.path).pipe(res);
  }

  if (req.method === 'GET' && url.pathname === '/api/shares') {
    if (!requirePermission(res, permissions, 'files.read')) return;
    const snapshot = await getSystemSnapshot().catch(() => ({}));
    const host = snapshot?.network?.primaryIpv4 || String(req.headers.host || '').split(':')[0] || 'lightnas';
    return send(res, 200, { shares: [
      ...await managedSharesForAdmin(host,isAdmin),
      publicLibraryShare(host, store.state.config.username),
      ...store.state.shares.map(share => publicShare(share, host))
    ] });
  }
  if (req.method === 'POST' && url.pathname === '/api/shares') {
    if (!requirePermission(res, permissions, 'shares.manage')) return;
    const input = await bodyJson(req);
    if (store.state.shares.some(share => share.name.toLowerCase() === String(input.name || '').toLowerCase())) return send(res, 409, { error: 'A share with this name already exists.' });
    const share = await provisionNetworkShare({ ...input, adminUsername: store.state.config.username }, store.state.shares);
    store.state.shares.push({ id:share.id, name:share.name, protocol:share.protocol, username:share.username, description:share.description, createdAt:share.createdAt });
    store.addActivity('share', `Network share ${share.name} was provisioned for ${share.protocol}.`, 'success');
    await store.save();
    const snapshot = await getSystemSnapshot().catch(() => ({}));
    const host = snapshot?.network?.primaryIpv4 || String(req.headers.host || '').split(':')[0] || 'lightnas';
    return send(res, 201, { share: publicShare(share, host) });
  }
  if (req.method === 'DELETE' && /^\/api\/shares\/[0-9a-f-]{36}$/.test(url.pathname)) {
    if (!requirePermission(res, permissions, 'shares.manage')) return;
    const id = url.pathname.split('/').pop();
    const index = store.state.shares.findIndex(share => share.id === id);
    if (index < 0) return send(res, 404, { error: 'Share plan not found.' });
    const [share] = store.state.shares.splice(index, 1);
    await removeNetworkShare(share, store.state.shares, store.state.config.username);
    store.addActivity('share', `Network share ${share.name} was removed; its files were preserved.`, 'info');
    await store.save();
    return send(res, 200, { ok: true, filesPreserved: true });
  }

  return send(res, 404, { error: 'API endpoint not found.' });
}

async function staticAsset(req, res, url) {
  // Product mode is selected at installation/service level. The dedicated
  // Hypervisor edition receives a tiny bootstrap before the normal app.
  if (url.pathname === '/product-mode.js') {
    const body = Buffer.from(`window.LIGHTNAS_PRODUCT_MODE=${JSON.stringify(PRODUCT_MODE)};`, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': csp
    });
    return res.end(body);
  }
  const isNovnc = url.pathname.startsWith('/novnc/');
  const isXterm = url.pathname.startsWith('/xterm/');
  const isXtermFit = url.pathname.startsWith('/xterm-addon-fit/');
  const base = resolve(isNovnc ? novncRoot : isXterm ? xtermRoot : isXtermFit ? xtermFitRoot : publicRoot);
  const requested = isNovnc
    ? url.pathname.slice('/novnc/'.length)
    : isXterm
      ? url.pathname.slice('/xterm/'.length)
      : isXtermFit
        ? url.pathname.slice('/xterm-addon-fit/'.length)
        : (url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
  try {
    // Resolve symlinks and reject dotfiles, hidden metadata, source maps and
    // static content escaping the approved browser asset root.
    const path = await resolveStaticAsset(base, requested);
    if (!path) return send(res, 404, 'Not found');
    const content = await readFile(path);
    res.writeHead(200, {
      'Content-Type': mimeTypes[extname(path).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': extname(path).toLowerCase() === '.html'
        ? 'no-cache, max-age=0'
        : ['.js', '.mjs', '.css'].includes(extname(path).toLowerCase())
          ? 'private, max-age=120'
          : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      // Keep all normal pages non-embeddable, but allow the terminal document
      // to render inside the same-origin LightNAS management dialog.
      'Content-Security-Policy': ['/container-console.html', '/migration-wizard.html'].includes(url.pathname) ? embeddedConsoleCsp : csp
    });
    res.end(content);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return send(res, 404, 'Not found');
    throw error;
  }
}

function rejectUpgrade(socket, status, message) {
  const body = Buffer.from(message, 'utf8');
  const label = status === 401 ? 'Unauthorized' : 'Forbidden';
  socket.write(`HTTP/1.1 ${status} ${label}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.length}\r\n\r\n`);
  socket.write(body);
  socket.destroy();
}

function sameOrigin(req) {
  if (!req.headers.origin || !req.headers.host) return false;
  try { return new URL(req.headers.origin).host === req.headers.host; }
  catch { return false; }
}

function keepWebSocketAlive(ws) {
  const timer = setInterval(() => {
    if (ws.readyState === 1) ws.ping();
    else clearInterval(timer);
  }, 25000);
  const stop = () => clearInterval(timer);
  ws.once('close', stop);
  ws.once('error', stop);
}

function bridgeWebSocketToSocket(ws, backend) {
  keepWebSocketAlive(ws);
  backend.setNoDelay?.(true);
  ws._socket?.setNoDelay?.(true);
  const close = () => {
    if (!backend.destroyed) backend.destroy();
    if (ws.readyState === 0 || ws.readyState === 1) ws.close();
  };
  backend.on('data', chunk => { if (ws.readyState === 1) ws.send(chunk, { binary: true }); });
  backend.on('error', () => { if (ws.readyState === 1) ws.close(1011, 'Console backend error'); });
  backend.on('close', () => { if (ws.readyState === 1) ws.close(1000, 'Console closed'); });
  ws.on('message', data => { if (!backend.destroyed) backend.write(Buffer.from(data)); });
  ws.on('close', close);
  ws.on('error', close);
  // localVmConsoleSocket intentionally pauses during the JSON-to-RFB handoff.
  // Resume only after both bridge directions are installed.
  backend.resume();
}

function bridgeWebSocketToProcess(ws, process) {
  keepWebSocketAlive(ws);
  const output = chunk => { if (ws.readyState === 1) ws.send(chunk.toString('utf8')); };
  process.stdout?.on('data', output);
  process.stderr?.on('data', output);
  process.on('error', error => { if (ws.readyState === 1) ws.send(`\r\n[terminal error: ${error.message}]\r\n`); });
  process.on('close', code => { if (ws.readyState === 1) ws.close(1000, `Shell exited (${code ?? 0})`); });
  ws.on('message', data => { if (process.stdin?.writable) process.stdin.write(Buffer.from(data)); });
  const stop = () => { if (!process.killed) process.kill('SIGTERM'); };
  ws.on('close', stop);
  ws.on('error', stop);
}

export function createServer(options = {}) {
  const checkS3BackupDestination = createHostS3BackupProbe(options.s3Backup);
  const s3BackupApproval = createHostS3BackupApproval(options.s3Backup);
  const takeoutJob = createTakeoutJob(options.takeout);
  // An intentionally unwired preview: standard startup supplies no directory,
  // opens no database and never enters the enrollment handler.
  const clusterEnrollmentPath = '/api/admin/cluster-preview/enrollments';
  const clusterWorkspacePath = '/api/admin/cluster-preview/workspace';
  const clusterEnrollmentDirectory = options.clusterEnrollmentPreviewDirectory;
  const enrollmentOwner = Symbol('verified-cluster-enrollment-owner');
  const enrollmentRateAllowed = createApiRateLimiter({normalLimit:20});
  let enrollmentStore;
  const sendEnrollment = (res,status,result) => send(res,status,result,{'Cache-Control':'no-store'});
  const clusterEntitled = async () => {
    if (!store.state.config?.instanceId) return false;
    const result = await licenseStatus({instanceId:store.state.config.instanceId,version:SOFTWARE_VERSION});
    return result.enterpriseUseAllowed && result.features.centralized_management === true;
  };
  const isClusterOwner = (req,context) => {
    const current = localContext(req);
    return current?.isAdmin === true && current.session === context.session;
  };
  const clusterWorkspace = async (req,res,url) => {
    const preview = options.clusterWorkspacePreview;
    if (req.method !== 'GET' || typeof preview?.registry?.workspace !== 'function' ||
        typeof preview?.resolveOwnerScope !== 'function')
      return sendEnrollment(res,404,{error:'Unknown API endpoint.'});
    const context = localContext(req);
    if (!requestIsSecure(req) || req.headers.authorization ||
        (req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) ||
        !context?.session || !context.isAdmin)
      return sendEnrollment(res,403,{error:'Global Admin session required.'});
    if (!await clusterEntitled()) return sendEnrollment(res,403,{code:'FEATURE_LOCKED',error:'Cluster management requires Enterprise.'});
    const params = [...url.searchParams];
    const kind = url.searchParams.get('kind'), id = url.searchParams.get('id');
    if (params.length > 2 || new Set(params.map(([key])=>key)).size !== params.length ||
        params.some(([key])=>!['kind','id'].includes(key)) ||
        (params.length && !(kind === 'all' && id === null ||
            ['node','group'].includes(kind) && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id||''))))
      return sendEnrollment(res,400,{error:'Invalid Dashboard selection.'});
    // The provider is set by trusted local software. Browser query values
    // select a view only; they do not supply inventory, visibility or scope.
    const scope = await preview.resolveOwnerScope(context.username);
    if (scope?.enabled !== true)
      return sendEnrollment(res,404,{error:'Cluster preview is not enabled.'});
    const project = () => preview.registry.workspace({enterprise:true,enabled:true,
      localNodeId:scope.localNodeId,nodes:scope.nodes,groups:scope.groups,
      localSnapshot:scope.localSnapshot,hiddenSidebar:scope.hiddenSidebar,
      selection:kind?{kind,id}:undefined,activeRemoteOnly:true});
    if (!await clusterEntitled() || !isClusterOwner(req,context))
      return sendEnrollment(res,403,{error:'Cluster access changed; sign in and retry.'});
    const workspace = await project();
    if (!await clusterEntitled() || !isClusterOwner(req,context))
      return sendEnrollment(res,403,{error:'Cluster access changed; sign in and retry.'});
    return sendEnrollment(res,200,workspace);
  };
  const scopedRemoteEnrollmentNodes = scope => {
    const nodes = new Map();
    if (scope?.enabled !== true || !Array.isArray(scope.nodes) || scope.nodes.length>512 ||
        typeof scope.localNodeId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(scope.localNodeId))
      return nodes;
    for (const node of scope.nodes) {
      if (nodes.size>=100) break;
      if (typeof node?.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(node.id) &&
          node.id!==scope.localNodeId && !nodes.has(node.id)) nodes.set(node.id,node);
    }
    return nodes;
  };
  const clusterEnrollment = async (req,res) => {
    if (!clusterEnrollmentDirectory || !['GET','POST'].includes(req.method))
      return sendEnrollment(res,404,{error:'Unknown API endpoint.'});
    if (req.method === 'GET') {
      const preview = options.clusterWorkspacePreview;
      if (typeof preview?.resolveOwnerScope !== 'function')
        return sendEnrollment(res,404,{error:'Unknown API endpoint.'});
      const context = localContext(req);
      if (!requestIsSecure(req) || req.headers.authorization ||
          (req.headers.origin && req.headers.origin !== `https://${req.headers.host}`) ||
          !context?.session || !context.isAdmin)
        return sendEnrollment(res,403,{error:'Global Admin session required.'});
      if (!await clusterEntitled())
        return sendEnrollment(res,403,{code:'FEATURE_LOCKED',error:'Cluster management requires Enterprise.'});
      if (new URL(req.url,'https://localhost').search)
        return sendEnrollment(res,400,{error:'Enrollment status does not accept node IDs.'});
      const scope = await preview.resolveOwnerScope(context.username);
      if (scope?.enabled !== true)
        return sendEnrollment(res,404,{error:'Cluster preview is not enabled.'});
      const {openClusterNodeEnrollments} = await import('./cluster-node-enrollments.mjs');
      if (!await clusterEntitled() || !isClusterOwner(req,context))
        return sendEnrollment(res,403,{error:'Cluster access changed; sign in and retry.'});
      if (!enrollmentStore) {
        const exists = await stat(join(clusterEnrollmentDirectory,'node-enrollments.sqlite3'))
          .then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
        if (!await clusterEntitled() || !isClusterOwner(req,context))
          return sendEnrollment(res,403,{error:'Cluster access changed; sign in and retry.'});
        if (exists) enrollmentStore ??= openClusterNodeEnrollments(clusterEnrollmentDirectory,{
          authorizeChange: actor => actor === enrollmentOwner
        });
      }
      const nodes = [];
      for (const node of scopedRemoteEnrollmentNodes(scope).values()) {
        const record = enrollmentStore?.getEnrollment(node.id);
        nodes.push({nodeId:node.id,name:typeof node.name === 'string' ? node.name.slice(0,200) : node.id,
          state:!record ? 'not-enrolled' : record.active ? 'enrolled' : 'revoked',
          expectedGeneration:record?.generation??0});
      }
      return sendEnrollment(res,200,{nodes});
    }
    if (!requestIsSecure(req) || req.headers.origin !== `https://${req.headers.host}` || req.headers['x-lightnas-request'] !== '1' ||
        req.headers.authorization)
      return sendEnrollment(res,403,{error:'Use the signed-in LightNAS admin interface over HTTPS.'});
    const context = localContext(req);
    if (!context?.session || !context.isAdmin)
      return sendEnrollment(res,403,{error:'Global Admin session required.'});
    if (!await clusterEntitled()) return sendEnrollment(res,403,{code:'FEATURE_LOCKED',error:'Cluster management requires Enterprise.'});
    const input = await bodyJson(req);
    if (!['enroll','revoke'].includes(input.operation) || input.confirm !== true ||
        typeof input.currentPassword !== 'string' || !input.currentPassword || input.currentPassword.length > 256)
      return sendEnrollment(res,400,{error:'Review and confirm the enrollment change with the current password.'});
    if (!enrollmentRateAllowed(req)) return sendEnrollment(res,429,{error:'Too many enrollment attempts. Wait before retrying.'});
    const passwordHash = context.account.passwordHash;
    if (!await verifyPassword(input.currentPassword,passwordHash))
      return sendEnrollment(res,403,{error:'Current administrator password is incorrect.'});
    const resolveScope = options.clusterWorkspacePreview?.resolveOwnerScope;
    if (typeof resolveScope !== 'function')
      return sendEnrollment(res,404,{error:'Cluster enrollment scope is not enabled.'});
    let scope;
    try { scope = await options.clusterWorkspacePreview.resolveOwnerScope(context.username); }
    catch { return sendEnrollment(res,503,{error:'Current cluster enrollment scope is unavailable.'}); }
    if (!scopedRemoteEnrollmentNodes(scope).has(input.nodeId))
      return sendEnrollment(res,403,{error:'This remote node is outside the current enrollment scope.'});
    const {openClusterNodeEnrollments} = await import('./cluster-node-enrollments.mjs');
    const currentLicense = await clusterEntitled();
    const currentContext = localContext(req);
    if (!currentLicense || !currentContext?.isAdmin || currentContext.session !== context.session ||
        currentContext.account.passwordHash !== passwordHash)
      return sendEnrollment(res,403,{error:'Administrator authorization changed; retry after signing in.'});
    enrollmentStore ??= openClusterNodeEnrollments(clusterEnrollmentDirectory,{
      authorizeChange: context => context === enrollmentOwner
    });
    let outcome;
    try {
      const {nodeId,expectedGeneration,fingerprint,publicKey} = input;
      if (input.operation === 'enroll')
        outcome = await enrollmentStore.enroll(enrollmentOwner,{nodeId,expectedGeneration,fingerprint,publicKey});
      else outcome = await enrollmentStore.revoke(enrollmentOwner,{nodeId,expectedGeneration});
    } catch (error) {
      if (error instanceof TypeError)
        return sendEnrollment(res,400,{error:'Invalid node enrollment request.'});
      throw error;
    }
    return sendEnrollment(res,outcome.changed?200:409,outcome);
  };
  // Authenticated 2 MiB file chunks have their own bounded per-peer budget;
  // normal API calls remain capped at 240/min and cannot be starved by uploads.
  const apiRateAllowed = createApiRateLimiter();
  const server = (options.tls ? https.createServer.bind(https, options.tls) : http.createServer.bind(http))(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      // The upload lane is reserved for an authenticated local session with
      // file-write permission; a forged header or invalid cookie does not qualify.
      // API-token traffic keeps the normal request budget.
      const uploadContext = req.method === 'PUT' && url.pathname === '/api/files/chunk' ? localContext(req) : null;
      const authorizedChunk = Boolean(uploadContext && ['files.own', 'files.write'].some(permission => hasPermission(uploadContext.permissions, permission)));
      if (url.pathname.startsWith('/api/') && !apiRateAllowed(req, authorizedChunk)) {
        return send(res, 429, { error: 'API request rate limit exceeded. Retry shortly.' },
          { 'Retry-After': '60' });
      }
      const bearer = /^Bearer\s+/i.test(req.headers.authorization || '');
      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      const hostileOrigin = Boolean(req.headers.origin) && !sameOrigin(req);
      if (url.pathname.startsWith('/api/') && !bearer && (hostileOrigin || fetchSite === 'cross-site')) send(res, 403, { error: 'Cross-site API requests are not allowed.' });
      else if (url.pathname.startsWith('/api/') && !['GET', 'HEAD'].includes(req.method) && req.headers['x-lightnas-request'] !== '1' && !bearer) send(res, 403, { error: 'This request must originate from the LightNAS interface or use a scoped API token.' });
      else if (url.pathname === clusterEnrollmentPath) await clusterEnrollment(req,res);
      else if (url.pathname === clusterWorkspacePath) await clusterWorkspace(req,res,url);
      else if (url.pathname.startsWith('/api/')) await api(req, res, url, checkS3BackupDestination, s3BackupApproval, takeoutJob, Boolean(options.clusterWorkspacePreview));
      else await staticAsset(req, res, url);
    } catch (error) {
      const status = error.status || ({ ENOENT: 404, EEXIST: 409, ENOTEMPTY: 409, EACCES: 403 }[error.code] || 500);
      if (status >= 500) console.error(error);
      const fallback = { ENOENT: 'File or folder not found.', EEXIST: 'File or folder already exists.', ENOTEMPTY: 'Folder must be empty before deletion.', EACCES: 'Access denied.' }[error.code] || 'Request failed.';
      send(res, status, { error: error.status ? error.message : status === 500 ? 'Unexpected server error.' : fallback });
    }
  });

  server.once('close', () => { enrollmentStore?.close(); enrollmentStore=undefined; });

  // Large mobile photo/video uploads can legitimately take longer than the
  // Node default request timeout on slower Wi-Fi. Keep headers bounded while
  // allowing the upload body to finish.
  server.requestTimeout = 30 * 60 * 1000;
  server.headersTimeout = 60 * 1000;
  server.keepAliveTimeout = 65 * 1000;

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', async (req, socket, head) => {
    try {
      if (!sameOrigin(req)) return rejectUpgrade(socket, 403, 'Same-origin console connection required.');
      const context = localContext(req);
      if (!context) return rejectUpgrade(socket, 401, 'Authentication required.');
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const vm = url.pathname.match(/^\/api\/console\/vm\/([A-Za-z][A-Za-z0-9-]{1,39}|[1-9][0-9]{1,5})$/);
      const container = url.pathname.match(/^\/api\/console\/container\/([A-Za-z][A-Za-z0-9-]{1,39})$/);
      const appContainer = url.pathname.match(/^\/api\/console\/app\/(lightnas-app-[a-z0-9][a-z0-9-]{0,60})$/);
      const nodeShell = url.pathname === '/api/console/node';
      if (!vm && !container && !appContainer && !nodeShell) return rejectUpgrade(socket, 403, 'Unknown console endpoint.');
      if (vm && !context.permissions.includes('vms.manage')) return rejectUpgrade(socket, 403, 'VM management permission required.');
      if (container && !context.permissions.includes('containers.manage')) return rejectUpgrade(socket, 403, 'Container management permission required.');
      if (appContainer && !context.permissions.includes('apps.manage')) return rejectUpgrade(socket, 403, 'App management permission required.');
      // A host shell is equivalent to root access to the NAS. It is therefore
      // intentionally limited to the interactive appliance owner session and
      // cannot be delegated to an API token or ordinary user.
      if (nodeShell && (context.apiToken || (!context.isAdmin && !context.permissions.includes('system.shell')))) return rejectUpgrade(socket, 403, 'Node shell permission required.');
      const useExternalProxmox = process.env.LIGHTNAS_ENABLE_PROXMOX_PROVIDER === '1';
      if (appContainer) {
        const process = await openContainerShell(appContainer[1]);
        wss.handleUpgrade(req, socket, head, ws => bridgeWebSocketToProcess(ws, process));
        return;
      }
      const backend = nodeShell
        ? await localNodeConsoleSocket()
        : vm
          ? (useExternalProxmox && /^[0-9]+$/.test(vm[1]) ? await proxmoxConsoleSocket(Number(vm[1])) : await localVmConsoleSocket(vm[1]))
          : await localContainerConsoleSocket(container[1], {cols:Number(url.searchParams.get('cols')),rows:Number(url.searchParams.get('rows'))});
      wss.handleUpgrade(req, socket, head, ws => bridgeWebSocketToSocket(ws, backend));
    } catch (error) {
      if (!socket.destroyed) rejectUpgrade(socket, error.status === 401 ? 401 : 403, error.message || 'Console unavailable.');
    }
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const host = process.env.NAS_HOST || '127.0.0.1';
  const port = Number(process.env.NAS_PORT || 3080);
  const certPath = process.env.LIGHTNAS_TLS_CERT_FILE;
  const keyPath = process.env.LIGHTNAS_TLS_KEY_FILE;
  if (Boolean(certPath) !== Boolean(keyPath)) throw new Error('Both TLS certificate and private key must be configured.');
  // Production management UI is HTTPS-only. HTTP is permitted solely for
  // explicitly opted-in local development on loopback.
  const localDevHttp = process.env.NAS_DEV === '1' &&
    process.env.LIGHTNAS_ALLOW_INSECURE_LOOPBACK === '1' &&
    (host === '127.0.0.1' || host === '::1' || host === 'localhost');
  if (!certPath && !localDevHttp) {
    throw new Error('HTTPS required: configure LIGHTNAS_TLS_CERT_FILE and LIGHTNAS_TLS_KEY_FILE before starting the LightNAS management UI. HTTP is not allowed.');
  }
  const tls = certPath ? { cert: await readFile(certPath), key: await readFile(keyPath), minVersion: 'TLSv1.2' } : null;
  await recoverResumableImports();
  createServer({ tls }).listen(port, host, () => {
    console.log(`LightNAS is running at ${tls ? 'https' : 'http'}://${host}:${port}`);
    // Prime the community App Store cache shortly after boot. Fresh installs
    // often reach the UI before WAN/DNS is fully ready, so retry quietly in
    // the background instead of making the operator press Refresh apps.
    let attempts = 0;
    const warmCatalog = async () => {
      attempts += 1;
      try {
        const result = await communityCatalog();
        if (result?.apps?.length) return;
      } catch {}
      if (attempts < 5) {
        const timer = setTimeout(warmCatalog, 15000);
        timer.unref?.();
      }
    };
    const timer = setTimeout(warmCatalog, 1500);
    timer.unref?.();
    const runtimeTimer = setTimeout(() => getRuntimeInventoryCached(true).catch(() => null), 500);
    runtimeTimer.unref?.();
    // Discovery only: never download or install an update automatically.
    const poll = () => void refreshSignedUpdates().catch(() => {});
    setTimeout(poll, 1000).unref();
    setInterval(poll, UPDATE_CHECK_INTERVAL_MS).unref();
  });
}