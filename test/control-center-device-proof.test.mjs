import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,verify,randomUUID} from 'node:crypto';
import {deviceProofHeaders} from '../src/control-center-device-proof.mjs';
test('device proof matches manager canonical message and binds request purpose',()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const args={privateKey:privateKey.export({type:'pkcs8',format:'pem'}),licenseId:randomUUID(),instanceId:randomUUID(),purpose:'license-status',credential:'receipt.nonce',now:1700000000000};
 const h=deviceProofHeaders(args);
 const message=['lightnas-device-proof-v1',args.purpose,args.licenseId,args.instanceId,h['x-lightnas-device-nonce'],h['x-lightnas-device-time'],createHash('sha256').update(args.credential).digest('base64url')].join('\n');
 const sig=Buffer.from(h['x-lightnas-device-signature'],'base64url');
 assert.equal(verify(null,Buffer.from(message),publicKey,sig),true);
 assert.equal(verify(null,Buffer.from(message.replace('license-status','paid')),publicKey,sig),false);
 assert.notEqual(deviceProofHeaders(args)['x-lightnas-device-nonce'],h['x-lightnas-device-nonce']);
 assert.throws(()=>deviceProofHeaders({...args,purpose:'unexpected'}));
 assert.throws(()=>deviceProofHeaders({...args,instanceId:'invalid'}));
});
