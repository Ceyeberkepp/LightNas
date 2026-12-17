import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomUUID,verify} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {paidDeviceProofHeaders,licenseStatusProofHeaders} from '../src/license-device-status-proof.mjs';
test('bound agent proof authenticates the exact receipt under the paid purpose, with distinct nonce',async()=>{
 const root=await mkdtemp(join(tmpdir(),'ln-paid-proof-'));
 try{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const keyFile=join(root,'synthetic.pem');
  await writeFile(keyFile,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const credential='synthetic.receipt',instanceId=randomUUID(),licenseId=randomUUID(),nonce='a'.repeat(64);
  const input={credential,instanceId,licenseId,keyFile};
  const expected=(purpose,headers)=>{
   const suffix=purpose==='paid'?'':'.'+nonce;
   const hash=createHash('sha256').update(credential+suffix).digest('base64url');
   return Buffer.from(['lightnas-device-proof-v1',purpose,licenseId,instanceId,
     headers['X-LightNAS-Device-Nonce'],headers['X-LightNAS-Device-Time'],hash].join('\n'));
  };
  const paid=await paidDeviceProofHeaders(input);
  const paid2=await paidDeviceProofHeaders(input);
  const status=await licenseStatusProofHeaders({...input,nonce});
  const sig=h=>Buffer.from(h['X-LightNAS-Device-Signature'],'base64url');
  assert.notEqual(paid['X-LightNAS-Device-Nonce'],paid2['X-LightNAS-Device-Nonce']);
  assert.equal(verify(null,expected('paid',paid),publicKey,sig(paid)),true);
  assert.equal(verify(null,expected('license-status',paid),publicKey,sig(paid)),false);
  assert.equal(verify(null,expected('license-status',status),publicKey,sig(status)),true);
  await assert.rejects(paidDeviceProofHeaders({...input,keyFile:''}),/required/);
  const unsafe=join(root,'unsafe.pem');
  await writeFile(unsafe,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o644});
  await assert.rejects(paidDeviceProofHeaders({...input,keyFile:unsafe}),/private and bounded/);
 }finally{await rm(root,{force:true,recursive:true});}
});
