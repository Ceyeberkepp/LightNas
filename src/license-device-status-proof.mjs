import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash, createPrivateKey, createPublicKey, randomUUID, sign } from 'node:crypto';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const maxKeyBytes = 4096;

// Use only a previously enrolled key. A broken configured key never falls
// back to a weaker request, and this function never creates or exports it.
export async function licenseStatusProofHeaders({keyFile, licenseId, instanceId, credential, nonce}) {
  if (!keyFile) return {};
  if (!uuid.test(licenseId) || !uuid.test(instanceId) || !/^[a-f0-9]{64}$/.test(nonce)) throw Error('Invalid status proof parameters');
  const key = await readEnrolledDeviceKey(keyFile);
  const deviceNonce = randomUUID();
  const timestamp = Math.floor(Date.now()/1000).toString();
  const digest = createHash('sha256').update(credential + '.' + nonce).digest('base64url');
  const message = ['lightnas-device-proof-v1','license-status',licenseId.toLowerCase(),instanceId.toLowerCase(),
    deviceNonce,timestamp,digest].join('\n');
  return {
    'X-LightNAS-Device-Nonce': deviceNonce,
    'X-LightNAS-Device-Time': timestamp,
    'X-LightNAS-Device-Signature': sign(null,Buffer.from(message),key).toString('base64url'),
  };
}

async function readEnrolledDeviceKey(keyFile) {
  const file = await open(keyFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let key;
  try {
    const s = await file.stat();
    const localUid = process.getuid?.();
    if (!s.isFile() || (s.uid !== 0 && s.uid !== localUid) || (s.mode & 0o077) ||
        s.size < 1 || s.size > maxKeyBytes) throw Error('Device key file must be private and bounded');
    const data = Buffer.alloc(maxKeyBytes + 1);
    try {
      const {bytesRead} = await file.read(data, 0, data.length, 0);
      if (bytesRead !== s.size) throw Error('Device key file changed');
      key = createPrivateKey(data.subarray(0,bytesRead));
    } finally { data.fill(0); }
  } finally { await file.close(); }
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Expected an enrolled Ed25519 key');
  return key;
}

// A bound agent report authenticates the exact signed receipt, not a status
// challenge. Never fall back to unsigned headers for a configured reporter.
export async function paidDeviceProofHeaders({keyFile,licenseId,instanceId,credential}) {
  if (!keyFile || !uuid.test(licenseId) || !uuid.test(instanceId) ||
      typeof credential !== 'string' || credential.length>66000 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(credential))
    throw Error('An enrolled device key and signed paid receipt are required');
  const key = await readEnrolledDeviceKey(keyFile);
  const nonce = randomUUID(), time = Math.floor(Date.now()/1000).toString();
  const digest = createHash('sha256').update(credential).digest('base64url');
  const message = ['lightnas-device-proof-v1','paid',licenseId.toLowerCase(),instanceId.toLowerCase(),nonce,time,digest].join('\n');
  return {
    'X-LightNAS-Device-Nonce':nonce,
    'X-LightNAS-Device-Time':time,
    'X-LightNAS-Device-Signature':sign(null,Buffer.from(message),key).toString('base64url'),
  };
}

export async function deviceEnrollmentProof({keyFile,instanceId,licenseKey}) {
  if (!keyFile || !uuid.test(instanceId) || typeof licenseKey!=='string' ||
      licenseKey.length<8 || licenseKey.length>512)
    throw Error('An enrolled device key and activation identity are required');
  const key=await readEnrolledDeviceKey(keyFile);
  const der=createPublicKey(key).export({type:'spki',format:'der'});
  const devicePublicKey=der.subarray(-32).toString('base64url');
  const nonce=randomUUID(), time=Math.floor(Date.now()/1000).toString();
  const digest=createHash('sha256').update(licenseKey).digest('base64url');
  const message=['lightnas-device-enrollment-v1',instanceId.toLowerCase(),nonce,time,devicePublicKey,digest].join('\n');
  return {devicePublicKey, headers:{
    'X-LightNAS-Device-Nonce':nonce,'X-LightNAS-Device-Time':time,
    'X-LightNAS-Device-Signature':sign(null,Buffer.from(message),key).toString('base64url'),
  }};
}
