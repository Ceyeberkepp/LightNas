import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,randomUUID,verify} from 'node:crypto';
import {chmod,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {licenseStatusProofHeaders} from '../src/license-device-status-proof.mjs';

test('existing enrolled key signs a proof bound to the Control Center status challenge', async t=>{
 const folder=await mkdtemp(join(tmpdir(),'licensed-device-'));
 t.after(()=>rm(folder,{recursive:true,force:true}));
 const keyFile=join(folder,'device.pem');
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 await writeFile(keyFile,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
 const args={keyFile,licenseId:randomUUID(),instanceId:randomUUID(),
  credential:'fixture.receipt',nonce:randomBytes(32).toString('hex')};
 const h=await licenseStatusProofHeaders(args);
 const signature=Buffer.from(h['X-LightNAS-Device-Signature'],'base64url');
 const message=nonce=>Buffer.from(['lightnas-device-proof-v1','license-status',args.licenseId,args.instanceId,
  h['X-LightNAS-Device-Nonce'],h['X-LightNAS-Device-Time'],
  createHash('sha256').update(args.credential+'.'+nonce).digest('base64url')].join('\n'));
 assert.equal(verify(null,message(args.nonce),publicKey,signature),true);
 assert.equal(verify(null,message('0'.repeat(64)),publicKey,signature),false);
 assert.notEqual((await licenseStatusProofHeaders(args))['X-LightNAS-Device-Nonce'],h['X-LightNAS-Device-Nonce']);
 await chmod(keyFile,0o644);
 await assert.rejects(licenseStatusProofHeaders(args),/private and bounded/);
 const alias=join(folder,'alias.pem');
 await symlink(keyFile,alias);
 await assert.rejects(licenseStatusProofHeaders({...args,keyFile:alias}));
 assert.deepEqual(await licenseStatusProofHeaders({...args,keyFile:''}),{});
});
