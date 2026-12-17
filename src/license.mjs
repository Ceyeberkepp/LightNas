import { readFile, mkdir } from 'node:fs/promises';
import { atomic } from './storage-agent/persistence.js';
import { licenseStatusProofHeaders, paidDeviceProofHeaders, deviceEnrollmentProof } from './license-device-status-proof.mjs';
import { dirname, resolve } from 'node:path';
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from 'node:crypto';

const receiptFile = resolve(process.env.LIGHTNAS_LICENSE_RECEIPT || '/var/lib/lightnas/license-receipt.json');
const licenseServer = String(process.env.LIGHTNAS_LICENSE_SERVER_URL || '').trim();
const publicKeyPem = String(process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM || '').trim();
const publicKeyFile = String(process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_FILE || '/etc/lightnas/license-public.pem').trim();

function validReceiptPayload(payload, instanceId) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if (String(payload.instanceId || '') !== String(instanceId || '')) return false;
  if (!['community', 'pro', 'enterprise'].includes(String(payload.edition || ''))) return false;
  if (payload.expiresAt && !Number.isFinite(Date.parse(payload.expiresAt))) return false;
  return true;
}

async function configuredPublicKey() {
  if (publicKeyPem) return publicKeyPem;
  try { return (await readFile(publicKeyFile, 'utf8')).trim(); } catch { return ''; }
}


/**
 * Persist and recheck the original signed bytes, not decoded JSON. Otherwise
 * a modified receipt can grant paid privileges after restart without proof
 * that the license server signed those privileges.
 * Legacy unsigned receipts fail closed and require reactivation.
 */
function signedReceiptPayload(receipt, instanceId, verificationKey, { allowExpired = false } = {}) {
  if (!verificationKey || typeof receipt?.payload !== 'string' || typeof receipt.signature !== 'string') {
    throw new Error('A signed license receipt and verification key are required.');
  }
  const encodedPayload = receipt.payload;
  const encodedSignature = receipt.signature;
  if (!encodedPayload || encodedPayload.length > 65536 || !/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
      !encodedSignature || encodedSignature.length > 128 || !/^[A-Za-z0-9_-]+$/.test(encodedSignature)) {
    throw new Error('Invalid license receipt encoding.');
  }
  const payloadBytes = Buffer.from(encodedPayload, 'base64url');
  const signature = Buffer.from(encodedSignature, 'base64url');
  if (payloadBytes.toString('base64url') !== encodedPayload || signature.toString('base64url') !== encodedSignature || signature.length !== 64) {
    throw new Error('Invalid license receipt encoding.');
  }
  const key = createPublicKey(verificationKey);
  if (key.asymmetricKeyType !== 'ed25519' || !verifySignature(null, payloadBytes, key, signature)) {
    throw new Error('The license signature could not be verified.');
  }
  let payload;
  try { payload = JSON.parse(payloadBytes.toString('utf8')); }
  catch { throw new Error('The license server returned an invalid payload.'); }
  if (!validReceiptPayload(payload, instanceId)) {
    throw new Error('The license response does not match this LightNAS appliance.');
  }
  if (!allowExpired && payload.expiresAt && Date.parse(payload.expiresAt) <= Date.now()) {
    throw new Error('The license has expired.');
  }
  return payload;
}

// A signed response is still untrusted input until its size, deadline and signature are checked.
const MAX_LICENSE_RESPONSE_BYTES = 96 * 1024;
async function readBoundedLicenseResponse(response, signal) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new Error('The license server returned no readable response body.');
  }
  const reader = response.body.getReader();
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(Object.assign(new Error('License response deadline exceeded.'), { name: 'AbortError' }));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const chunks = [];
  let bytes = 0;
  let complete = false;
  try {
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_LICENSE_RESPONSE_BYTES) {
      throw new Error('The license response exceeds the maximum allowed size.');
    }
    while (true) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) { complete = true; break; }
      bytes += value.byteLength;
      if (bytes > MAX_LICENSE_RESPONSE_BYTES) {
        throw new Error('The license response exceeds the maximum allowed size.');
      }
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
    catch { throw new Error('The license server returned invalid JSON.'); }
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!complete) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch {}
  }
}

function hasPaidSupport(payload) {
  return Boolean(payload && payload.features?.support === true && payload.expiresAt &&
    Date.parse(payload.expiresAt) > Date.now());
}

// Never send the signed receipt to the browser. The local server uses the
// exact signed bytes as a bearer credential only for the configured manager.
export async function supportAuthorization({instanceId}) {
  try {
    const receipt=JSON.parse(await readFile(receiptFile,'utf8'));
    const payload=signedReceiptPayload(receipt,instanceId,await configuredPublicKey());
    if (!hasPaidSupport(payload)) throw Error('support not entitled');
    return receipt.payload+'.'+receipt.signature;
  } catch {
    throw Object.assign(Error('A valid support entitlement is required.'),{status:403});
  }
}

export async function licenseStatus({ instanceId, version }) {
  const verificationKey = await configuredPublicKey();
  let payload = null;
  try {
    const receipt = JSON.parse(await readFile(receiptFile, 'utf8'));
    payload = signedReceiptPayload(receipt, instanceId, verificationKey);
  } catch {
    // Missing, legacy unsigned, malformed, expired or tampered receipts
    // are never evidence of production entitlement.
  }
  const edition = payload ? payload.edition : 'community';
  const paidProduction = Boolean(payload && ['pro', 'enterprise'].includes(edition));
  const supportAvailable = hasPaidSupport(payload);
  // Community receipts are a support add-on, never an Enterprise feature source.
  const receiptFeatures = payload?.features;
  const features = edition === 'community'
    ? (supportAvailable ? {
      support: true,
      ...(receiptFeatures.priority_support === true ? { priority_support: true } : {}),
      ...(receiptFeatures.premium_support === true ? { premium_support: true } : {})
    } : {})
    : (receiptFeatures && typeof receiptFeatures === 'object' && !Array.isArray(receiptFeatures) ? receiptFeatures : {});
  return {
    edition,
    verified: Boolean(payload),
    expiresAt: payload?.expiresAt || null,
    features,
    serverConfigured: Boolean(licenseServer && verificationKey),
    supportAvailable,
    instanceId,
    version,
    licenseName: 'LightNAS Development and Community Evaluation License',
    developmentOnly: !paidProduction,
    productionAllowed: paidProduction,
    enterpriseUseAllowed: edition === 'enterprise' && Boolean(payload),
    communityUse: edition === 'community' && !paidProduction
  };
}

// All writers in the appliance service share this queue. A delayed status
// response must not replace a different license activated in the meantime.
let receiptWrites = Promise.resolve();
function withReceiptWrite(operation) {
  const result = receiptWrites.then(operation);
  receiptWrites = result.catch(() => {});
  return result;
}

function currentReceiptDigest(receipt) {
  return createHash('sha256').update(receipt.payload + '.' + receipt.signature).digest('hex');
}

// Consumer for a signed Control Center revocation proof. The caller supplies
// the one-use nonce it sent alongside the receipt to the configured manager.
// A rejection HTTP code alone is never sufficient evidence for a downgrade.
export async function applyVerifiedRevocation({ proof, instanceId, nonce }) {
  if (typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce)) return false;
  const verificationKey = await configuredPublicKey();
  const replacement = { payload: proof?.payload, signature: proof?.signature };
  return withReceiptWrite(async () => {
    let original, previous, downgraded;
    try {
      original = JSON.parse(await readFile(receiptFile, 'utf8'));
      previous = signedReceiptPayload(original, instanceId, verificationKey);
      downgraded = signedReceiptPayload(replacement, instanceId, verificationKey);
    } catch { return false; }
    if (previous.edition !== 'enterprise' || !previous.licenseId ||
        downgraded.edition !== 'community' || downgraded.reason !== 'revoked' ||
        downgraded.licenseId !== previous.licenseId || downgraded.nonce !== nonce ||
        downgraded.replaces !== currentReceiptDigest(original) ||
        !downgraded.expiresAt || !downgraded.features ||
        Object.keys(downgraded.features).length !== 0) return false;
    await atomic(receiptFile, JSON.stringify({ ...replacement, verifiedAt: new Date().toISOString() }, null, 2));
    return true;
  });
}

let currentPoll;
export function pollLicenseRevocation({ instanceId, version }) {
  if (currentPoll) return currentPoll;
  currentPoll = checkRevocation({ instanceId, version }).finally(() => { currentPoll = undefined; });
  return currentPoll;
}

async function checkRevocation({ instanceId, version }) {
  if (!instanceId || !licenseServer) return false;
  let endpoint, receipt, entitlement;
  try {
    endpoint = new URL(licenseServer);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password ||
        endpoint.search || endpoint.hash || endpoint.pathname !== '/api/v1/license/verify') return false;
    endpoint.pathname = '/api/v1/license/status';
    receipt = JSON.parse(await readFile(receiptFile, 'utf8'));
    entitlement = signedReceiptPayload(receipt, instanceId, await configuredPublicKey());
    if (entitlement.edition !== 'enterprise' || !entitlement.licenseId) return false;
  } catch { return false; }
  const credential = receipt.payload + '.' + receipt.signature;
  if (credential.length > 8192) return false;
  const nonce = randomBytes(32).toString('hex');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  timer.unref?.();
  try {
    const proof = await licenseStatusProofHeaders({ keyFile: process.env.LIGHTNAS_LICENSE_DEVICE_KEY_FILE,
      licenseId: entitlement.licenseId, instanceId, credential, nonce });
    const response = await fetch(endpoint.href, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + credential,
        'User-Agent': `LightNAS/${version}`, ...proof },
      body: JSON.stringify({ nonce }),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return false;
    }
    const result = await readBoundedLicenseResponse(response, controller.signal);
    if (result?.status !== 'revoked') return false;
    return applyVerifiedRevocation({ proof: result.proof, instanceId, nonce });
  } catch { return false; }
  finally { clearTimeout(timer); }
}

export async function verifyLicense({ licenseKey, instanceId, version }) {
  const verificationKey = await configuredPublicKey();
  if (!licenseServer || !verificationKey) {
    throw Object.assign(new Error('The LightNAS license server is not configured yet.'), { status: 409 });
  }
  if (!/^https:\/\//i.test(licenseServer)) {
    throw Object.assign(new Error('The LightNAS license server must use HTTPS.'), { status: 500 });
  }
  const key = String(licenseKey || '').trim();
  if (key.length < 8 || key.length > 512) {
    throw Object.assign(new Error('Enter a valid license key.'), { status: 400 });
  }

  const selectedKey=process.env.LIGHTNAS_LICENSE_DEVICE_KEY_FILE;
  let binding;
  if(selectedKey){
    try{binding=await deviceEnrollmentProof({keyFile:selectedKey,instanceId,licenseKey:key});}
    catch{throw Object.assign(new Error('The configured appliance device key could not authorize activation.'),{status:409});}
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let body;
  try {
    const response = await fetch(licenseServer, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'User-Agent': `LightNAS/${version}`, ...binding?.headers },
      body: JSON.stringify({ licenseKey: key, instanceId, version, ...(binding?{devicePublicKey:binding.devicePublicKey}:{}) })
    });
    if (!response.ok) throw Object.assign(new Error(`License verification failed with HTTP ${response.status}.`), { status: 409 });
    body = await readBoundedLicenseResponse(response, controller.signal);
  } finally { clearTimeout(timer); }
  const receipt = { payload: body?.payload, signature: body?.signature };
  let verified;
  try { verified = signedReceiptPayload(receipt, instanceId, verificationKey); }
  catch (error) { throw Object.assign(error, { status: 409 }); }

  return withReceiptWrite(async () => {
    // An activation response already in flight cannot undo a confirmed revocation.
    let current;
    try {
      current = signedReceiptPayload(JSON.parse(await readFile(receiptFile, 'utf8')), instanceId,
        verificationKey, { allowExpired: true });
    } catch {}
    if (verified.edition === 'enterprise' && verified.licenseId && current?.edition === 'community' &&
        current.reason === 'revoked' && current.licenseId === verified.licenseId)
      throw Object.assign(new Error('This Enterprise license has been revoked.'), { status: 409 });
    await mkdir(dirname(receiptFile), { recursive: true, mode: 0o700 });
    // Preserve the previous signed entitlement if activation crashes before rename.
    await atomic(receiptFile, JSON.stringify({ ...receipt, verifiedAt: new Date().toISOString() }, null, 2));
    return licenseStatus({ instanceId, version });
  });
}

// Agent credentials are separate from support-only Community entitlements.
export async function agentAuthorization({instanceId}) {
  if (typeof instanceId !== 'string' || !instanceId.trim()) throw Object.assign(Error('Appliance identity required.'),{status:403});
  try {
    const receipt = JSON.parse(await readFile(receiptFile,'utf8'));
    const payload = signedReceiptPayload(receipt,instanceId,await configuredPublicKey());
    if (payload.edition !== 'enterprise' || !payload.expiresAt || Date.parse(payload.expiresAt) <= Date.now()) throw Error('not entitled');
    const credential = receipt.payload+'.'+receipt.signature;
    const proofHeaders = await paidDeviceProofHeaders({keyFile:process.env.LIGHTNAS_LICENSE_DEVICE_KEY_FILE,
      licenseId:payload.licenseId,instanceId,credential});
    return {credential,proofHeaders};
  } catch {
    throw Object.assign(Error('An active Enterprise entitlement is required.'),{status:403});
  }
}

