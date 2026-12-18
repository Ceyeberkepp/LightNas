import {createHash,createPrivateKey,randomUUID,sign} from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function deviceProofHeaders({privateKey,licenseId,instanceId,purpose,credential,now=Date.now(),nonce=randomUUID()}) {
  if (![licenseId,instanceId,nonce].every(v=>typeof v==='string'&&uuid.test(v))) throw Error('Invalid device identity');
  if (!['paid','license-status'].includes(purpose)) throw Error('Invalid device proof purpose');
  if (typeof credential!=='string'||!credential||Buffer.byteLength(credential)>16384) throw Error('Invalid credential');
  const timestamp=Math.floor(now/1000);
  if (!Number.isSafeInteger(timestamp)||timestamp<=0) throw Error('Invalid device proof time');
  const key=privateKey?.type==='private'?privateKey:createPrivateKey(privateKey);
  if (key.asymmetricKeyType!=='ed25519') throw Error('Expected Ed25519 device key');
  const digest=createHash('sha256').update(credential).digest('base64url');
  const message=['lightnas-device-proof-v1',purpose,licenseId,instanceId,nonce,String(timestamp),digest].join('\n');
  return {
    'x-lightnas-device-nonce':nonce,
    'x-lightnas-device-time':String(timestamp),
    'x-lightnas-device-signature':sign(null,Buffer.from(message),key).toString('base64url')
  };
}
