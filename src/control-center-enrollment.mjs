import {createHash,createPrivateKey,createPublicKey,randomUUID,sign} from 'node:crypto';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function enrollmentRequest({privateKey,instanceId,licenseKey,version,physicalSockets,now=Date.now(),nonce=randomUUID()}){
  if(typeof instanceId!=='string'||!uuid.test(instanceId)||typeof nonce!=='string'||!uuid.test(nonce))throw Error('Invalid appliance identity');
  if(typeof licenseKey!=='string'||!/^(LN|LA)-[a-fA-F0-9]{64}$/.test(licenseKey))throw Error('Invalid activation credential');
  if(typeof version!=='string'||!version.trim()||version.length>64)throw Error('Invalid appliance version');
  if(physicalSockets!==undefined&&(!Number.isInteger(physicalSockets)||physicalSockets<1||physicalSockets>10000))throw Error('Invalid physical socket count');
  const timestamp=Math.floor(now/1000);
  if(!Number.isSafeInteger(timestamp)||timestamp<=0)throw Error('Invalid proof time');
  const key=privateKey?.type==='private'?privateKey:createPrivateKey(privateKey);
  if(key.asymmetricKeyType!=='ed25519')throw Error('Expected Ed25519 device identity');
  const devicePublicKey=createPublicKey(key).export({format:'jwk'}).x;
  const digest=createHash('sha256').update(licenseKey).digest('base64url');
  const message=['lightnas-device-enrollment-v1',instanceId,nonce,String(timestamp),devicePublicKey,digest].join('\n');
  return {headers:{'Content-Type':'application/json','x-lightnas-device-mode':'enroll','x-lightnas-device-nonce':nonce,'x-lightnas-device-time':String(timestamp),'x-lightnas-device-signature':sign(null,Buffer.from(message),key).toString('base64url')},
    body:JSON.stringify({licenseKey,instanceId,version,devicePublicKey,...(physicalSockets===undefined?{}:{physicalSockets})})};
}
