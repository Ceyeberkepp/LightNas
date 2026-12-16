import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExternalBackupSealer, prepareExternalBackup } from '../src/external-backup-intake.mjs';

test('Backups verification is limited to an administrator session and an approved sealed backup',async t=>{
  const root=await mkdtemp(join(tmpdir(),'external-backups-view-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=Object.fromEntries(['input','intake','store','rehearsal','send'].map(id=>[id,join(root,id)]));
  await Promise.all(Object.values(paths).map(p=>mkdir(p,{mode:0o700})));
  const key=generateKeyPairSync('ed25519');
  const keyPath=join(root,'sender.key');
  await writeFile(keyPath,key.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const file='backup.tar', original='external application fixture';
  await writeFile(join(paths.input,file),original);
  const sourceId='backup-fixture';
  const {bundleDirectory,proof}=await prepareExternalBackup({input:paths.input,outputRoot:paths.send,keyPath,sourceId});
  const producerPublicKey=key.publicKey.export({type:'spki',format:'pem'});
  const operator={version:1,root:paths.intake,storeRoot:paths.store,rehearsalRoot:paths.rehearsal,sourceId,producerPublicKey};
  await mkdir(join(paths.intake,sourceId),{mode:0o700});
  const { rename } = await import('node:fs/promises');
  await rename(bundleDirectory,join(paths.intake,sourceId,proof.bundleId));
  await createExternalBackupSealer(operator)(proof);
  await rm(paths.intake,{recursive:true,force:true});
  const configuration=join(root,'external.json');
  await writeFile(configuration,JSON.stringify(operator),{mode:0o600});
  process.env.NAS_DATA_FILE=join(root,'appliance.json');
  process.env.LIGHTNAS_HOST_SOCKET=join(root,'absent.sock');
  const {createServer}=await import('../src/server.mjs');
  const server=createServer({externalBackupConfig:configuration});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port;
  const password='Fixture-External-Strong-719!';
  const call=(path,input,cookie)=>fetch(url+path,{
    method:input===undefined?'GET':'POST',
    headers:{'Content-Type':'application/json','X-LightNAS-Request':'1',...(cookie?{Cookie:cookie}:{})},
    ...(input===undefined?{}:{body:JSON.stringify(input)}),
  });
  const init=await call('/api/setup',{deviceName:'backup-fixture',username:'owner',password,timezone:'UTC'});
  assert.equal(init.status,201);
  const cookie=init.headers.get('set-cookie').split(';')[0];
  const endpoint='/api/backups/external/verify';
  assert.equal((await call(endpoint,{bundleId:proof.bundleId})).status,401);
  assert.equal((await (await call('/api/overview',undefined,cookie)).json()).appliance.externalBackupRecovery,true);
  assert.equal((await call('/api/users',{username:'reader',password,permissions:['backup.manage','storage.view']},cookie)).status,201);
  const login=await call('/api/login',{username:'reader',password});
  assert.equal(login.status,200);
  const reader=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await (await call('/api/overview',undefined,reader)).json()).appliance.externalBackupRecovery,undefined);
  assert.equal((await call(endpoint,{bundleId:proof.bundleId},reader)).status,403);
  assert.equal((await call(endpoint,{bundleId:proof.bundleId,path:paths.input},cookie)).status,400);
  const list='/api/backups/external/list';
  const indexEntry=join(paths.store,sourceId+'.'+proof.bundleId+'.json');
  await writeFile(join(paths.store,sourceId+'.'+randomUUID()+'.json'),'unpublished',{mode:0o600});
  await symlink(indexEntry,join(paths.store,sourceId+'.'+randomUUID()+'.json'));
  await mkdir(join(paths.store,sourceId+'.'+randomUUID()+'.json'),{mode:0o700});
  assert.equal((await call(list,{})).status,401);
  assert.equal((await call(list,{},reader)).status,403);
  const listed=await call(list,{root:paths.input},cookie);
  assert.equal(listed.status,200);
  assert.equal(listed.headers.get('cache-control'),'no-store');
  const index=await listed.json();
  assert.equal(index.limited,false);
  assert.deepEqual(index.entries.map(entry=>entry.bundleId),[proof.bundleId]);
  assert.deepEqual(Object.keys(index.entries[0]),['bundleId','indexedAtMs']);
  const verified=await call(endpoint,{bundleId:proof.bundleId},cookie);
  assert.equal(verified.status,200);
  assert.equal(verified.headers.get('cache-control'),'no-store');
  assert.deepEqual(await verified.json(),{bundleId:proof.bundleId,artifactCount:1,totalBytes:Buffer.byteLength(original),
    state:'sealed-copy-reverified',restoreTested:false});
  assert.equal((await call(endpoint,{bundleId:proof.bundleId},cookie)).status,429);
  assert.equal(await readFile(join(paths.input,file),'utf8'),original);
});
