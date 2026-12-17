import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDesktopPairingVault } from '../desktop/pairing-vault.mjs';
import { createDesktopAppController } from "../desktop/app-controller.mjs";
import { createDesktopPairingProof } from '../desktop/pairing-proof.mjs';
import { redeemDesktopPairing } from '../desktop/pairing-client.mjs';
import { fetchDesktopNasInventory } from '../desktop/nas-inventory.mjs';
import { desktopPairApprovePath } from '../src/desktop-pairing-route.mjs';
import { setup, pairCall } from '../test-support/desktop-nas-fixture.mjs';

// This exercise is a Vault contract test, not an OS keychain qualification.
function mockKeyStore() {
  const key = randomBytes(32);
  return {
    async isAsyncEncryptionAvailable() { return true; },
    async encryptStringAsync(text) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    async decryptStringAsync(bytes) {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return { result: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'), shouldReEncrypt: false };
    },
  };
}

test('protected pairing reloads with the exact enrollment; the NAS still enforces revocation', async t => {
  const nas = await setup(t, { portable: process.platform !== 'linux' });
  const directory = join(nas.dir, 'private-vault');
  await mkdir(directory, { mode: 0o700 });
  const proof = createDesktopPairingProof(), deviceId = 'vault-fixture';
  const approval = await pairCall(nas, desktopPairApprovePath,
    { shareId: 'share', deviceId, challenge: proof.challenge, allowUploads: true },
    { Origin: 'https://fixture.nas', Cookie: 'session=fixture', 'X-CSRF-Token': 'fixture-session-proof' });
  assert.equal(approval.status, 201);
  const options = { directory: await realpath(directory), origin: nas.client.origin, identity: nas.client.identity,
    deviceId, ca: nas.client.ca, platform: 'win32', safeStorage: mockKeyStore() };
  const vault = createDesktopPairingVault(options);
  const client = await redeemDesktopPairing({
    origin: options.origin, ca: options.ca, expectedIdentity: options.identity, expectedDeviceId: deviceId,
    approvalId: approval.body.id, verifier: proof.verifier, allowUploads: true,
  });
  assert.equal(await vault.load(), null);
  const writes = await Promise.allSettled([vault.save(client), vault.save(client)]);
  assert.equal(writes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(writes.find(item => item.status === 'rejected').reason.code, 'EEXIST');
  assert.deepEqual(await readdir(directory), ['desktop-pairing.sealed']);
  const path = join(directory, 'desktop-pairing.sealed');
  const saved = await readFile(path);
  assert.ok(!saved.includes(client.token) && !saved.includes(client.createToken) && !saved.includes(proof.verifier));
  const loaded = await createDesktopPairingVault(options).load();
  assert.equal((await fetchDesktopNasInventory(loaded)).files.has('approved.txt'), true);
  await assert.rejects(createDesktopPairingVault({ ...options, identity: 'another-share' }).load(), /invalid/i);
  await assert.rejects(createDesktopPairingVault({ ...options, ca: 'different-ca' }).load(), /invalid/i);
  await assert.rejects(createDesktopPairingVault({ ...options, deviceId: 'different-computer' }).load(), /invalid/i);
  await assert.rejects(createDesktopPairingVault({ ...options, origin: 'https://localhost' }).load(), /invalid/i);
  await assert.rejects(createDesktopPairingVault({ ...options, safeStorage: mockKeyStore() }).load(), /invalid/i);
  const bad = Buffer.from(saved); bad[bad.length - 1] ^= 1;
  await writeFile(path, bad);
  await assert.rejects(vault.load(), /invalid/i);
  await nas.desktopStore.revokeDeviceGrants('gus', deviceId);
  await assert.rejects(fetchDesktopNasInventory(loaded), { status: 403 });
  await rm(path);
  await assert.rejects(createDesktopPairingVault({ ...options, platform: 'linux' }).save(client), { code: 'DESKTOP_VAULT_UNAVAILABLE' });
  const unavailable = { ...options.safeStorage, async isAsyncEncryptionAvailable() { return false; } };
  await assert.rejects(createDesktopPairingVault({ ...options, safeStorage: unavailable }).save(client), { code: 'DESKTOP_VAULT_UNAVAILABLE' });
  assert.deepEqual(await readdir(directory), []);
  if (process.platform !== 'win32') {
    const other = join(nas.dir, 'do-not-overwrite');
    await writeFile(other, 'untouched');
    await symlink(other, path);
    await assert.rejects(vault.load(), /invalid/i);
    await assert.rejects(vault.save(client), { code: 'EEXIST' });
    assert.equal(await readFile(other, 'utf8'), 'untouched');
  }
});

test('remember requires consent; reopening stays stopped and forgetting only removes this device’s local pairing', async t => {
  const nas = await setup(t, { portable: process.platform !== 'linux' });
  const directory = join(nas.dir, 'controller-vault');
  await mkdir(directory, { mode: 0o700 });
  const {origin, ca, identity} = nas.client;
  const deviceId = 'remember-fixture';
  const options = { directory: await realpath(directory), origin, ca, identity, deviceId,
    platform: 'win32', safeStorage: mockKeyStore() };
  const app = pairingVault => createDesktopAppController({
    origin, ca, expectedIdentity: identity, deviceId, pairingVault,
    pickDirectory: () => { throw new Error('Restoring must not choose a folder.'); },
  });
  const vault = createDesktopPairingVault(options);
  const first = app(vault);
  const {challenge} = first.beginPairing(true);
  const approval = await pairCall(nas, desktopPairApprovePath,
    { shareId: 'share', deviceId, challenge, allowUploads: true },
    { Origin: 'https://fixture.nas', Cookie: 'session=fixture', 'X-CSRF-Token': 'fixture-session-proof' });
  assert.equal(approval.status, 201);
  await first.completePairing(approval.body.id);
  assert.equal(await vault.load(), null);
  assert.equal((await first.rememberPairing(async () => false)).remembered, false);
  assert.equal(await vault.load(), null);
  const pending = first.rememberPairing(async () => true);
  await assert.rejects(first.forgetPairing(async () => true), /current desktop operation/);
  assert.equal((await pending).remembered, true);

  const reopenedVault = createDesktopPairingVault(options);
  const credential = await reopenedVault.load();
  const reopened = app(reopenedVault);
  assert.equal(reopened.status().paired, false);
  const restored = await reopened.restorePairing();
  assert.deepEqual(restored, {paired:true, folderSelected:false, uploads:true, busy:null,
    sync:{status:'stopped'}, remembered:true});
  assert.throws(() => reopened.start(), /choose a local folder/);
  assert.equal((await reopened.forgetPairing(async () => false)).remembered, true);
  const forgotten = await reopened.forgetPairing(async () => true);
  assert.equal(forgotten.paired, false);
  assert.equal(forgotten.remembered, false);
  assert.equal(await reopenedVault.load(), null);
  assert.equal((await fetchDesktopNasInventory(credential)).files.has('approved.txt'), true,
    'local forget is not NAS revocation');
  assert.equal((await app(reopenedVault).restorePairing()).paired, false);
});

test('first-run connection can be found after closing without exposing pairing keys', async t => {
  const nas=await setup(t,{portable:process.platform!=='linux'});
  const directory=join(nas.dir,'remembered-connection');
  await mkdir(directory,{mode:0o700});
  const proof=createDesktopPairingProof(), deviceId='interactive-remember';
  const approval=await pairCall(nas,desktopPairApprovePath,
    {shareId:'share',deviceId,challenge:proof.challenge,allowUploads:false},
    {Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'});
  assert.equal(approval.status,201);
  const options={directory:await realpath(directory),origin:nas.client.origin,identity:nas.client.identity,
    ca:nas.client.ca,deviceId,platform:'win32',safeStorage:mockKeyStore(),discoverable:true};
  const vault=createDesktopPairingVault(options);
  const client=await redeemDesktopPairing({origin:options.origin,ca:options.ca,expectedIdentity:options.identity,
    expectedDeviceId:deviceId,approvalId:approval.body.id,verifier:proof.verifier,allowUploads:false});
  const {discoverDesktopPairingConnection}=await import('../desktop/pairing-vault.mjs');
  assert.equal(await discoverDesktopPairingConnection(options),null);
  await vault.save(client);
  const found=await discoverDesktopPairingConnection(options);
  assert.deepEqual(found,{origin:options.origin,expectedIdentity:options.identity,deviceId,ca:String(options.ca)});
  assert.equal((await fetchDesktopNasInventory(await createDesktopPairingVault({...options,ca:found.ca}).load())).files.has('approved.txt'),true);
  await assert.rejects(discoverDesktopPairingConnection({...options,safeStorage:mockKeyStore()}),/invalid/i);
  await assert.rejects(discoverDesktopPairingConnection({...options,platform:'linux'}),{code:'DESKTOP_VAULT_UNAVAILABLE'});
  await vault.forget();
  assert.equal(await discoverDesktopPairingConnection(options),null);
});

test('saved folders restore silently, changed roots pause, and forgetting removes only local references',async t=>{
  const nas=await setup(t,{portable:process.platform!=='linux'});
  const configDir=join(nas.dir,'config'),directory=join(configDir,'vault'),stateDirectory=join(configDir,'state'),
    stagingDirectory=join(configDir,'stage'),local=join(nas.dir,'local'),other=join(nas.dir,'another-folder');
  await mkdir(configDir,{mode:0o700});
  await Promise.all([directory,stateDirectory,stagingDirectory,local,other].map(x=>mkdir(x,{mode:0o700})));
  await writeFile(join(local,'keep.txt'),'original');
  const {origin,ca,identity}=nas.client;
  const deviceId='remember-folder-fixture';
  const options={directory:await realpath(directory),origin,ca,identity,deviceId,platform:'win32',safeStorage:mockKeyStore()};
  const vault=()=>createDesktopPairingVault(options);
  let selected=local;
  const app=()=>createDesktopAppController({origin,ca,expectedIdentity:identity,deviceId,stateDirectory,stagingDirectory,
    privateStorageRoot:configDir,pickDirectory:async()=>selected,pairingVault:vault()});
  const first=app();
  const proof=first.beginPairing(false);
  const approved=await pairCall(nas,desktopPairApprovePath,{shareId:'share',deviceId,challenge:proof.challenge,allowUploads:false},
    {Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'});
  assert.equal(approved.status,201);
  await first.completePairing(approved.body.id);
  await first.chooseFolder();
  await first.rememberPairing(async()=>true);
  const stored=await vault().loadFolder();
  assert.equal(stored.path,await realpath(local));
  assert.ok(!(await readFile(join(directory,'desktop-folder.sealed'))).includes(local));
  const second=app();
  const restored=await second.restorePairing();
  assert.equal(restored.folderSelected,true);
  assert.equal(restored.sync.status,'stopped');
  assert.ok(!JSON.stringify(restored).includes(local));
  selected=directory;
  await assert.rejects(second.chooseFolder(),/private app storage/);
  selected=other;
  await second.chooseFolder();
  assert.equal((await vault().loadFolder()).path,await realpath(other));
  await rename(other,join(nas.dir,'previous-folder'));
  await mkdir(other,{mode:0o700});
  const third=app();
  const fresh=await third.restorePairing();
  assert.equal(fresh.paired,true);
  assert.equal(fresh.folderSelected,false);
  second.start();
  for(let i=0;i<50&&second.status().sync.status!=='paused';i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.deepEqual(second.status().sync,{status:'paused',reason:'local-folder-changed'});
  await second.stop();
  await third.forgetPairing(async()=>true);
  assert.deepEqual(await readdir(directory),[]);
  assert.equal(await readFile(join(local,'keep.txt'),'utf8'),'original');
});

test('sealed review descriptor uses a freshly accepted grant and does not modify saved copies',async t=>{
  const nas=await setup(t,{portable:process.platform!=='linux'});
  const {createHash}=await import('node:crypto');
  const {fingerprintDesktopRoot}=await import('../desktop/sync-scan.mjs');
  const {exportDesktopLocalReviewCopy}=await import('../desktop/sync-review-copy.mjs');
  const [directory,localRoot,stagingDirectory,reviewDirectory,other]=
    ['sealed-review-vault','desktop-local','desktop-stage','desktop-review','other-review'].map(name=>join(nas.dir,name));
  await Promise.all([directory,localRoot,stagingDirectory,reviewDirectory,other].map(path=>mkdir(path,{mode:0o700})));
  const deviceId='manual-review-vault',proof=createDesktopPairingProof();
  const approval=await pairCall(nas,desktopPairApprovePath,
    {shareId:'share',deviceId,challenge:proof.challenge,allowUploads:false},
    {Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'});
  assert.equal(approval.status,201);
  const options={directory:await realpath(directory),origin:nas.client.origin,identity:nas.client.identity,ca:nas.client.ca,deviceId,
    platform:'win32',safeStorage:mockKeyStore()};
  const client=await redeemDesktopPairing({origin:options.origin,ca:options.ca,expectedIdentity:options.identity,expectedDeviceId:deviceId,
    approvalId:approval.body.id,verifier:proof.verifier,allowUploads:false});
  const vault=createDesktopPairingVault(options);
  await vault.save(client);
  const folder={path:localRoot,fingerprint:await fingerprintDesktopRoot(localRoot)};
  await vault.saveFolder(folder);
  const file='approved.txt', bytes='Unshared offline edit', name='Computer copy - approved.txt';
  const sha256=createHash('sha256').update(bytes).digest('hex');
  await writeFile(join(localRoot,file),bytes,{flag:'wx',mode:0o600});
  const remoteBefore=await readFile(join(nas.root,file));
  assert.deepEqual(await exportDesktopLocalReviewCopy({localRoot,stateDirectory:directory,stagingDirectory,reviewDirectory,file,expectedLocal:sha256}),
    {status:'copied',sha256});
  const reviewFingerprint=await fingerprintDesktopRoot(reviewDirectory);
  const descriptor={name,sha256,reviewFingerprint};
  const path=join(directory,'desktop-manual-review.sealed');
  assert.equal(await vault.sealManualReviewDescriptor(descriptor,async()=>false),false);
  await assert.rejects(readFile(path),{code:'ENOENT'});
  assert.equal(await vault.sealManualReviewDescriptor(descriptor,async()=>true),true);
  await assert.rejects(vault.sealManualReviewDescriptor(descriptor,async()=>true),{code:'EEXIST'});
  const sealed=await readFile(path);
  for(const text of [name,bytes,client.token,localRoot,reviewDirectory]) assert.ok(!sealed.includes(text));
  const reopened=createDesktopPairingVault(options);
  let status=null,checks=0;
  const verifyActiveGrant=async credentials=>{
    checks++;
    try { await fetchDesktopNasInventory(credentials); status=200; return true; }
    catch(error){status=error.status;return false;}
  };
  assert.equal(await reopened.readManualReviewDescriptor(),null);
  assert.equal(await reopened.readManualReviewDescriptor({reviewFingerprint:await fingerprintDesktopRoot(other),verifyActiveGrant}),null);
  assert.equal(checks,0);
  assert.deepEqual(await reopened.readManualReviewDescriptor({reviewFingerprint,verifyActiveGrant}),{name,sha256});
  assert.equal(status,200);
  await reopened.saveFolder({path:other,fingerprint:await fingerprintDesktopRoot(other)});
  assert.equal(await reopened.readManualReviewDescriptor({reviewFingerprint,verifyActiveGrant}),null);
  assert.equal(checks,1);
  await reopened.saveFolder(folder);
  await nas.desktopStore.revokeDeviceGrants('gus',deviceId);
  assert.equal(await reopened.readManualReviewDescriptor({reviewFingerprint,verifyActiveGrant}),null);
  assert.equal(status,403);
  const bad=Buffer.from(sealed);bad[bad.length-1]^=1;
  await writeFile(path,bad);
  await assert.rejects(reopened.readManualReviewDescriptor({reviewFingerprint,verifyActiveGrant}),/invalid/i);
  await reopened.forget();
  assert.deepEqual(await readdir(directory),[]);
  assert.equal(await readFile(join(reviewDirectory,name),'utf8'),bytes);
  assert.equal(await readFile(join(localRoot,file),'utf8'),bytes);
  assert.deepEqual(await readFile(join(nas.root,file)),remoteBefore);
});
