import { readFile, mkdir } from 'node:fs/promises';
import { atomic } from './storage-agent/persistence.js';
import { dirname, resolve } from 'node:path';
import { createPublicKey, createHash, randomBytes, verify as verifySignature } from 'node:crypto';

import { verifyRevocationProof } from './license-revocation-proof.mjs';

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

// Cache only a successful live check briefly. Persist confirmed revocation
// against the exact signed receipt so a restart cannot restore it.
const revocationFile = receiptFile + '.revoked';
let lastLiveCheck = null;
let liveCheck = null;
async function checkLiveReceipt(receipt, payload, publicKey) {
  if (payload.edition !== 'enterprise') return;
  const credential = receipt.payload + '.' + receipt.signature;
  const fingerprint = createHash('sha256').update(credential).digest('hex');
  let revoked;
  try { revoked = (await readFile(revocationFile,'utf8')).trim(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (revoked === fingerprint || deniedReceipts.has(fingerprint)) throw Error('License revoked.');
  if (lastLiveCheck?.fingerprint === fingerprint && Date.now()-lastLiveCheck.at < 60000) return;
  if (!liveCheck || liveCheck.fingerprint !== fingerprint) {
    const promise = (async () => {
      let url;
      try { url = new URL(licenseServer); } catch { return; }
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
          url.pathname !== '/api/v1/license/verify') return;
      const nonce = randomBytes(32).toString('hex');
      const signal = AbortSignal.timeout(5000);
      let result;
      try {
        const response = await fetch(new URL('/api/v1/license/status',url),{
          method:'POST',redirect:'error',signal,
          headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},
          body:JSON.stringify({nonce})
        });
        if (!response.ok) { void response.body?.cancel().catch(()=>{}); return; }
        result = await readBoundedLicenseResponse(response,signal);
      } catch { return; }
      if (result?.status === 'revoked' && verifyRevocationProof({proof:result.proof,credential,receiptPayload:payload,nonce,publicKey})) {
        deniedReceipts.add(fingerprint);
        await atomic(revocationFile,fingerprint+'\n');
        throw Error('License revoked.');
      }
      if (result?.status === 'active') lastLiveCheck = {fingerprint,at:Date.now()};
    })();
    liveCheck = {fingerprint,promise};
  }
  const pending = liveCheck;
  try { await pending.promise; } finally { if (liveCheck === pending) liveCheck = null; }
  if (deniedReceipts.has(fingerprint)) throw Error('License revoked.');
}
const deniedReceipts = new Set();

function hasPaidSupport(payload) {
  return Boolean(payload && payload.features?.support === true && payload.expiresAt &&
    Date.parse(payload.expiresAt) > Date.now());
}

// Never send the signed receipt to the browser. The local server uses the
// exact signed bytes as a bearer credential only for the configured manager.
export async function supportAuthorization({instanceId}) {
  try {
    const receipt=JSON.parse(await readFile(receiptFile,'utf8'));
    const key=await configuredPublicKey();
    const payload=signedReceiptPayload(receipt,instanceId,key);
    await checkLiveReceipt(receipt,payload,key);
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
    const verifiedPayload = signedReceiptPayload(receipt, instanceId, verificationKey);
    await checkLiveReceipt(receipt,verifiedPayload,verificationKey);
    payload = verifiedPayload;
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let body;
  try {
    const response = await fetch(licenseServer, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'User-Agent': `LightNAS/${version}` },
      body: JSON.stringify({ licenseKey: key, instanceId, version })
    });
    if (!response.ok) throw Object.assign(new Error(`License verification failed with HTTP ${response.status}.`), { status: 409 });
    body = await readBoundedLicenseResponse(response, controller.signal);
  } finally { clearTimeout(timer); }
  const receipt = { payload: body?.payload, signature: body?.signature };
  try { signedReceiptPayload(receipt, instanceId, verificationKey); }
  catch (error) { throw Object.assign(error, { status: 409 }); }

  await mkdir(dirname(receiptFile), { recursive: true, mode: 0o700 });
  // Preserve the previous signed entitlement if activation crashes before rename.
  await atomic(receiptFile, JSON.stringify({ ...receipt, verifiedAt: new Date().toISOString() }, null, 2));
  return await licenseStatus({ instanceId, version });
}
