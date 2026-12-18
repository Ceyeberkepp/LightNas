import { readFile, mkdir } from 'node:fs/promises';
import { atomic } from './storage-agent/persistence.js';
import { dirname, resolve } from 'node:path';
import { createPublicKey, verify as verifySignature } from 'node:crypto';
import { loadDeviceIdentity, loadOrCreateDeviceIdentity } from './control-center-device-identity.mjs';
import { enrollmentRequest } from './control-center-enrollment.mjs';
import { deviceProofHeaders } from './control-center-device-proof.mjs';

const receiptFile = resolve(process.env.LIGHTNAS_LICENSE_RECEIPT || '/var/lib/lightnas/license-receipt.json');
const licenseServer = String(process.env.LIGHTNAS_LICENSE_SERVER_URL || '').trim();
const publicKeyPem = String(process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM || '').trim();
const publicKeyFile = String(process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_FILE || '/etc/lightnas/license-public.pem').trim();
// Migration flag is service configuration only. Do not enroll existing
// appliances until all their paid transports support device-bound requests.
const deviceEnrollmentEnabled = process.env.LIGHTNAS_CONTROL_CENTER_DEVICE_ENROLLMENT === '1';
const deviceIdentityDirectory = resolve(dirname(receiptFile), 'device-identity');

function exactControlCenterEndpoint() {
  try {
    const url = new URL(licenseServer);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === '/api/v1/license/verify';
  } catch { return false; }
}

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
function signedReceiptPayload(receipt, instanceId, verificationKey) {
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
  if (payload.expiresAt && Date.parse(payload.expiresAt) <= Date.now()) {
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
async function entitledSupportReceipt(instanceId) {
  try {
    const receipt=JSON.parse(await readFile(receiptFile,'utf8'));
    const payload=signedReceiptPayload(receipt,instanceId,await configuredPublicKey());
    if (!hasPaidSupport(payload)) throw Error('support not entitled');
    return {credential:receipt.payload+'.'+receipt.signature,payload};
  } catch {
    throw Object.assign(Error('A valid support entitlement is required.'),{status:403});
  }
}

export async function supportAuthorization({instanceId}) {
  return (await entitledSupportReceipt(instanceId)).credential;
}

// Both proof and bearer come from the same verified receipt snapshot. The
// key never leaves this process; missing or unsafe identity fails closed.
export async function supportRequestAuthorization({instanceId}) {
  const {credential,payload}=await entitledSupportReceipt(instanceId);
  if (!deviceEnrollmentEnabled) return {credential,proofHeaders:{}};
  try {
    if (!exactControlCenterEndpoint()) throw Error('Unexpected manager endpoint');
    const {privateKey}=await loadDeviceIdentity(deviceIdentityDirectory);
    return {credential,proofHeaders:deviceProofHeaders({privateKey,licenseId:payload.licenseId,
      instanceId,purpose:'paid',credential})};
  } catch {
    throw Object.assign(Error('Device-bound support identity is unavailable. Contact your LightNAS administrator.'),{status:403});
  }
}

// Enterprise reporting never borrows the Community support entitlement.
export async function agentAuthorization({instanceId}) {
  try {
    if (typeof instanceId !== 'string' || !instanceId.trim() || !exactControlCenterEndpoint()) throw Error('not configured');
    const receipt = JSON.parse(await readFile(receiptFile,'utf8'));
    const payload = signedReceiptPayload(receipt,instanceId,await configuredPublicKey());
    if (payload.edition !== 'enterprise' || !payload.expiresAt || Date.parse(payload.expiresAt) <= Date.now()) throw Error('not entitled');
    const credential=receipt.payload+'.'+receipt.signature;
    if (!deviceEnrollmentEnabled) return {credential,proofHeaders:{}};
    const {privateKey}=await loadDeviceIdentity(deviceIdentityDirectory);
    return {credential,proofHeaders:deviceProofHeaders({privateKey,licenseId:payload.licenseId,
      instanceId,purpose:'paid',credential})};
  } catch {
    throw Object.assign(Error('An active Enterprise entitlement and configured appliance identity are required.'),{status:403});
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

  if (key.startsWith('LA-') && !deviceEnrollmentEnabled) {
    throw Object.assign(Error('This activation credential requires device enrollment.'),{status:409});
  }
  let request = {headers:{'Content-Type':'application/json'},body:JSON.stringify({licenseKey:key,instanceId,version})};
  if (deviceEnrollmentEnabled) {
    if (!exactControlCenterEndpoint()) throw Object.assign(Error('Device enrollment requires the configured Control Center activation endpoint.'),{status:409});
    if (!/^(LN|LA)-[a-fA-F0-9]{64}$/.test(key)) throw Object.assign(Error('Enter a valid Control Center activation credential.'),{status:400});
    try {
      const {privateKey}=await loadOrCreateDeviceIdentity(deviceIdentityDirectory);
      request=enrollmentRequest({privateKey,instanceId,licenseKey:key,version});
    } catch {
      throw Object.assign(Error('Unable to prepare appliance device enrollment.'),{status:409});
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let body;
  try {
    const response = await fetch(licenseServer, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { ...request.headers, 'User-Agent': `LightNAS/${version}` },
      body: request.body
    });
    if (!response.ok) throw Object.assign(new Error(`License verification failed with HTTP ${response.status}.`), { status: 409 });
    body = await readBoundedLicenseResponse(response, controller.signal);
  } finally { clearTimeout(timer); }
  const receipt = { payload: body?.payload, signature: body?.signature };
  try {
    const payload=signedReceiptPayload(receipt, instanceId, verificationKey);
    if (deviceEnrollmentEnabled && (!['community','enterprise'].includes(payload.edition) ||
      typeof payload.licenseId!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(payload.licenseId) || !payload.expiresAt)) {
      throw Error('Control Center returned an incomplete device enrollment receipt.');
    }
  }
  catch (error) { throw Object.assign(error, { status: 409 }); }

  await mkdir(dirname(receiptFile), { recursive: true, mode: 0o700 });
  // Preserve the previous signed entitlement if activation crashes before rename.
  await atomic(receiptFile, JSON.stringify({ ...receipt, verifiedAt: new Date().toISOString() }, null, 2));
  return await licenseStatus({ instanceId, version });
}
