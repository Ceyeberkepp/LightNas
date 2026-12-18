import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat,chmod,writeFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadOrCreateDeviceIdentity} from '../src/control-center-device-identity.mjs';

test('identity is unique, persistent and private; unsafe keys are not replaced',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lightnas-device-'));
 try{
 const a=join(root,'a'),b=join(root,'b');
 const first=await loadOrCreateDeviceIdentity(a);
 assert.equal((await loadOrCreateDeviceIdentity(a)).publicKey,first.publicKey);
 assert.notEqual((await loadOrCreateDeviceIdentity(b)).publicKey,first.publicKey);
 assert.equal((await stat(join(a,'device.pem'))).mode&0o777,0o600);
 await chmod(join(a,'device.pem'),0o644);
 await assert.rejects(loadOrCreateDeviceIdentity(a),/Unsafe/);
 await chmod(join(a,'device.pem'),0o600);
 await writeFile(join(a,'device.pem'),'invalid');
 await assert.rejects(loadOrCreateDeviceIdentity(a));
 const c=join(root,'c');await symlink(b,c);
 await assert.rejects(loadOrCreateDeviceIdentity(c),/Unsafe/);
 }finally{await rm(root,{recursive:true,force:true});}
});
