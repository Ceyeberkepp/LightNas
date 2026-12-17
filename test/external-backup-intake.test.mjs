import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmod, cp, link, mkdir, mkdtemp, readdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createExternalBackupIntake, createExternalBackupRecoveryCheck, createExternalBackupRecoveryExport, createExternalBackupRecoveryRehearsal, createExternalBackupSealer } from '../src/external-backup-intake.mjs';

const sourceId = 'external-system';
const bundleId = '93cc1918-6748-44a7-8326-caf73da2bdb8';
const archive = Buffer.from('external application export');
const hash = value => createHash('sha256').update(value).digest('hex');
const entry = { name: 'backup.tar', size: archive.length, sha256: hash(archive) };
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const producerPublicKey = publicKey.export({ type: 'spki', format: 'pem' });
const signed = (fields = {}, key = privateKey) => {
  const proof = { version: 1, sourceId, bundleId, ...fields };
  const payload = Buffer.from(`LightNAS external backup intake v1\n${proof.sourceId}\n${proof.bundleId}\n${proof.manifestSha256}\n`);
  return { ...proof, signature: sign(null, payload, key).toString('base64url') };
};
const fixture = async t => {
  const root = await mkdtemp(join(tmpdir(), 'lightnas-incoming-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, sourceId, bundleId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, entry.name), archive);
  const saveManifest = async (fields = {}) => {
    const bytes = Buffer.from(JSON.stringify({ version: 1, sourceId, bundleId, artifacts: [entry], ...fields }));
    await writeFile(join(dir, 'manifest.json'), bytes);
    return signed({ manifestSha256: hash(bytes) });
  };
  return { root, dir, saveManifest, verify: createExternalBackupIntake({ root, sourceId, producerPublicKey }) };
};

test('verifies a complete externally produced export without modifying incoming files', async t => {
  const { dir, verify, saveManifest } = await fixture(t);
  const receipt = await saveManifest();
  assert.deepEqual(await verify(receipt), {
    state: 'producer-and-checksums-verified', producerKeySha256: hash(publicKey.export({ type: 'spki', format: 'der' })), sourceId, bundleId, artifactCount: 1, totalBytes: archive.length,
    manifestSha256: receipt.manifestSha256, restoreTested: false,
  });
  assert.deepEqual(await readFile(join(dir, entry.name)), archive);
  assert.deepEqual(await readdir(dir), ['backup.tar', 'manifest.json']);
});

test('rejects corrupt bytes, partial uploads, unexpected files and independently mismatched manifests', async t => {
  const { dir, verify, saveManifest } = await fixture(t);
  const receipt = await saveManifest();
  await assert.rejects(verify({ ...receipt, manifestSha256: '0'.repeat(64) }), /did not pass verification/);
  await truncate(join(dir, entry.name), archive.length - 1);
  await assert.rejects(verify(receipt), /did not pass verification/);
  await writeFile(join(dir, entry.name), Buffer.alloc(archive.length, 7));
  await assert.rejects(verify(receipt), /did not pass verification/);
  await writeFile(join(dir, entry.name), archive);
  await writeFile(join(dir, 'partial.tmp'), '');
  await assert.rejects(verify(receipt), /did not pass verification/);
});

test('rejects wrong source scope, traversal, symlinks, and hard-linked artifact aliases', async t => {
  const { root, dir, verify, saveManifest } = await fixture(t);
  await assert.rejects(verify(await saveManifest({ sourceId: 'other-source' })), /did not pass verification/);
  await assert.rejects(verify(await saveManifest({ artifacts: [{ ...entry, name: '../backup.tar' }] })), /did not pass verification/);
  await assert.rejects(verify(await saveManifest({ artifacts: [entry, { ...entry, name: 'BACKUP.tar' }] })), /did not pass verification/);
  const receipt = await saveManifest();
  await assert.rejects(verify({ ...receipt, bundleId: '../../escape' }), /did not pass verification/);
  const outside = join(root, 'outside.tar');
  const actual = join(dir, entry.name);
  await writeFile(outside, archive);
  await rm(actual);
  await symlink(outside, actual);
  await assert.rejects(verify(receipt), /did not pass verification/);
  await rm(actual);
  await link(outside, actual);
  await assert.rejects(verify(receipt), /did not pass verification/);
  assert.deepEqual(await readFile(outside), archive);
});

test('does not read an oversized artifact or accept a symlinked intake source', async t => {
  const { root, dir, verify, saveManifest } = await fixture(t);
  const oversized = 256 * 1024 * 1024 + 1;
  await truncate(join(dir, entry.name), oversized);
  await assert.rejects(verify(await saveManifest({ artifacts: [{ ...entry, size: oversized }] })), /did not pass verification/);
  const alias = 'alias-source';
  await symlink(join(root, sourceId), join(root, alias));
  await assert.rejects(createExternalBackupIntake({ root, sourceId: alias, producerPublicKey })(signed({ sourceId: alias, manifestSha256: (await saveManifest()).manifestSha256 })), /did not pass verification/);
});

test('requires the registered signer and exact proof scope before reading artifacts', async t => {
  const { root, verify, saveManifest } = await fixture(t);
  const { manifestSha256, ...proof } = await saveManifest();
  const receipt = { ...proof, manifestSha256 };
  const wrong = generateKeyPairSync('ed25519').privateKey;
  for (const bad of [
    signed({ manifestSha256 }, wrong),
    { ...receipt, sourceId: 'other-source' },
    { ...receipt, bundleId: 'a3cc1918-6748-44a7-8326-caf73da2bdb8' },
    { ...receipt, manifestSha256: '0'.repeat(64) },
    { ...receipt, version: 2 },
    { ...receipt, signature: receipt.signature + '=' },
    { ...receipt, signature: undefined },
    { ...receipt, producerPublicKey },
  ]) await assert.rejects(verify(bad), /did not pass verification/);
  assert.throws(() => createExternalBackupIntake({ root, sourceId }), /registered Ed25519/);
  assert.throws(() => createExternalBackupIntake({ root, sourceId,
    producerPublicKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }), /registered Ed25519/);
});

test('a valid producer signature does not excuse altered manifest bytes', async t => {
  const { verify, saveManifest } = await fixture(t);
  const receipt = await saveManifest();
  await saveManifest({ artifacts: [{ ...entry, size: entry.size + 1 }] });
  await assert.rejects(verify(receipt), /did not pass verification/);
});

const privateStore = async t => {
  const storeRoot = await mkdtemp(join(tmpdir(), 'lightnas-sealed-'));
  t.after(() => rm(storeRoot, { recursive: true, force: true }));
  return storeRoot;
};

test('publishes exactly one verified stored copy during concurrent intake', async t => {
  const { root, dir, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const seal = createExternalBackupSealer({ root, sourceId, producerPublicKey, storeRoot });
  const proof = await saveManifest();
  const outcomes = await Promise.allSettled([seal(proof), seal(proof)]);
  const good = outcomes.filter(result => result.status === 'fulfilled');
  assert.equal(good.length, 1);
  assert.match(outcomes.find(result => result.status === 'rejected').reason.message, /already sealed/);
  const receipt = good[0].value;
  assert.equal(receipt.state, 'sealed-and-verified');
  assert.equal(receipt.restoreTested, false);
  const index = `${sourceId}.${bundleId}.json`;
  assert.deepEqual((await readdir(storeRoot)).sort(), [receipt.object, index].sort());
  const contents = await readFile(join(storeRoot, index), 'utf8');
  assert.deepEqual(JSON.parse(contents), receipt);
  await writeFile(join(dir, entry.name), 'changed after intake');
  assert.deepEqual(await readFile(join(storeRoot, receipt.object, sourceId, bundleId, entry.name)), archive);
  assert.equal(await readFile(join(storeRoot, index), 'utf8'), contents);
});

test('fails closed on corrupt contents and never replaces a preexisting receipt', async t => {
  const { root, dir, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const seal = createExternalBackupSealer({ root, sourceId, producerPublicKey, storeRoot });
  const proof = await saveManifest();
  const index = `${sourceId}.${bundleId}.json`;
  await writeFile(join(dir, entry.name), Buffer.alloc(archive.length, 1));
  await assert.rejects(seal(proof), /did not pass verification/);
  assert.deepEqual(await readdir(storeRoot), []);
  await writeFile(join(dir, entry.name), archive);
  await writeFile(join(storeRoot, index), 'keep this');
  await assert.rejects(seal(proof), /already sealed/);
  assert.deepEqual(await readdir(storeRoot), [index]);
  assert.equal(await readFile(join(storeRoot, index), 'utf8'), 'keep this');
});

test('rejects writable-to-others and overlapping stores', async t => {
  const { root, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const proof = await saveManifest();
  const config = { root, sourceId, producerPublicKey };
  await assert.rejects(createExternalBackupSealer({ ...config, storeRoot: root })(proof), /separate private/);
  await chmod(storeRoot, 0o770);
  await assert.rejects(createExternalBackupSealer({ ...config, storeRoot })(proof), /separate private/);
  assert.deepEqual(await readdir(storeRoot), []);
});

test('copies a backup spanning multiple read chunks and an empty artifact exactly', async t => {
  const { root, dir, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const zero = { name: 'empty.txt', size: 0, sha256: hash(Buffer.alloc(0)) };
  const payload = Buffer.alloc(600 * 1024);
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251;
  await writeFile(join(dir, entry.name), payload);
  await writeFile(join(dir, zero.name), '');
  const proof = await saveManifest({ artifacts: [{ ...entry, size: payload.length, sha256: hash(payload) }, zero] });
  const result = await createExternalBackupSealer({ root, sourceId, producerPublicKey, storeRoot })(proof);
  const stored = join(storeRoot, result.object, sourceId, bundleId);
  assert.deepEqual(await readFile(join(stored, entry.name)), payload);
  assert.equal((await readFile(join(stored, zero.name))).length, 0);
  assert.equal(result.totalBytes, payload.length);
});

test('rechecks the sealed copy after the intake source disappears, without writing anything', async t => {
  const { root, dir, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const config = { root, sourceId, producerPublicKey, storeRoot };
  const result = await createExternalBackupSealer(config)(await saveManifest());
  await rm(dir, { recursive: true });
  const check = createExternalBackupRecoveryCheck(config);
  const before = await readdir(storeRoot);
  const evidence = await check(bundleId);
  assert.deepEqual(evidence, {
    state: 'sealed-copy-reverified', producerKeySha256: result.producerKeySha256, sourceId, bundleId,
    artifactCount: 1, totalBytes: archive.length, manifestSha256: result.manifestSha256, restoreTested: false,
  });
  assert.deepEqual(await readdir(storeRoot), before);
  const stored = join(storeRoot, result.object, sourceId, bundleId, entry.name);
  await writeFile(stored, Buffer.alloc(archive.length, 13));
  await assert.rejects(check(bundleId), /did not pass recovery verification/);
  await rm(stored);
  await assert.rejects(check(bundleId), /did not pass recovery verification/);
});

test('refuses altered receipt metadata, wrong signer, missing objects and unindexed staging', async t => {
  const { root, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const config = { root, sourceId, producerPublicKey, storeRoot };
  const check = createExternalBackupRecoveryCheck(config);
  await assert.rejects(check(bundleId), /did not pass recovery verification/);
  const result = await createExternalBackupSealer(config)(await saveManifest());
  const wrongKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  await assert.rejects(createExternalBackupRecoveryCheck({ ...config, producerPublicKey: wrongKey })(bundleId),
    /did not pass recovery verification/);
  const index = join(storeRoot, `${sourceId}.${bundleId}.json`);
  const initial = await readFile(index, 'utf8');
  for (const altered of [{ artifactCount: 2 }, { object: '../outside' }, { restoreTested: true }]) {
    await writeFile(index, JSON.stringify({ ...result, ...altered }));
    await assert.rejects(check(bundleId), /did not pass recovery verification/);
  }
  await writeFile(index, initial);
  await rm(join(storeRoot, result.object), { recursive: true });
  await assert.rejects(check(bundleId), /did not pass recovery verification/);
});

test('an intact object does not count as a backup without its published index', async t => {
  const { root, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const config = { root, sourceId, producerPublicKey, storeRoot };
  const result = await createExternalBackupSealer(config)(await saveManifest());
  await rm(join(storeRoot, `${sourceId}.${bundleId}.json`));
  assert.deepEqual(await readdir(storeRoot), [result.object]);
  await assert.rejects(createExternalBackupRecoveryCheck(config)(bundleId), /did not pass recovery verification/);
});

test('rehearses raw artifact recovery offline and cleans only its disposable copy', async t => {
  const { root, dir, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const rehearsalRoot = await privateStore(t);
  const config = { root, sourceId, producerPublicKey, storeRoot, rehearsalRoot };
  const receipt = await createExternalBackupSealer(config)(await saveManifest());
  await rm(dir, { recursive: true });
  await mkdir(join(rehearsalRoot, '.rehearsal-existing'));
  await writeFile(join(rehearsalRoot, '.rehearsal-existing', 'keep'), 'untouched');
  const run = createExternalBackupRecoveryRehearsal(config);
  for (const result of await Promise.all([run(bundleId), run(bundleId)])) {
    assert.equal(result.state, 'artifact-recovery-rehearsal-passed');
    assert.equal(result.artifactCopyTested, true);
    assert.equal(result.restoreTested, false);
    assert.equal(result.totalBytes, archive.length);
  }
  assert.deepEqual(await readdir(rehearsalRoot), ['.rehearsal-existing']);
  assert.equal(await readFile(join(rehearsalRoot, '.rehearsal-existing', 'keep'), 'utf8'), 'untouched');
  const stored = join(storeRoot, receipt.object, sourceId, bundleId, entry.name);
  assert.deepEqual(await readFile(stored), archive);
  await writeFile(stored, Buffer.alloc(archive.length, 23));
  await assert.rejects(run(bundleId), /did not pass recovery verification/);
  assert.deepEqual(await readdir(rehearsalRoot), ['.rehearsal-existing']);
});

test('rejects a rehearsal in the sealed store or an exposed scratch directory', async t => {
  const { root, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const config = { root, sourceId, producerPublicKey, storeRoot };
  await createExternalBackupSealer(config)(await saveManifest());
  await assert.rejects(createExternalBackupRecoveryRehearsal({ ...config, rehearsalRoot: storeRoot })(bundleId),
    /separate from the backup store/);
  const exposed = await privateStore(t);
  await chmod(exposed, 0o755);
  await assert.rejects(createExternalBackupRecoveryRehearsal({ ...config, rehearsalRoot: exposed })(bundleId),
    /private rehearsal root/);
  assert.deepEqual(await readdir(exposed), []);
});

test('local operator CLI verifies, seals, checks and rehearses with a restricted config', async t => {
  const { root, dir, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const rehearsalRoot = await privateStore(t);
  const configDir = await privateStore(t);
  const configFile = join(configDir, 'external-backups.json');
  const conf = { version: 1, root, storeRoot, rehearsalRoot, sourceId, producerPublicKey };
  await writeFile(configFile, JSON.stringify(conf), { mode: 0o600 });
  const cli = fileURLToPath(new URL('../scripts/external-backup.mjs', import.meta.url));
  const run = (command, { input, args = [], file = configFile } = {}) =>
    spawnSync(process.execPath, [cli, file, command, ...args], {
      input: input === undefined ? '' : JSON.stringify(input), encoding: 'utf8', timeout: 5000,
    });
  const state = (result, expected) => {
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.state, expected);
    assert.equal(Object.hasOwn(summary, 'proof'), false);
    assert.equal(Object.hasOwn(summary, 'object'), false);
  };
  const proof = await saveManifest();
  await truncate(join(dir, entry.name), archive.length - 1);
  assert.equal(run('seal', { input: proof }).status, 1);
  assert.deepEqual(await readdir(storeRoot), []);
  await writeFile(join(dir, entry.name), archive);
  assert.equal(run('seal', { input: { ...proof, storeRoot: root } }).status, 1);
  assert.equal(run('seal', { input: 'x'.repeat(4096) }).status, 1);
  state(run('verify', { input: proof }), 'producer-and-checksums-verified');
  state(run('seal', { input: proof }), 'sealed-and-verified');
  assert.equal(run('seal', { input: proof }).status, 1);
  await rm(dir, { recursive: true });
  state(run('check', { args: [bundleId] }), 'sealed-copy-reverified');
  state(run('rehearse', { args: [bundleId] }), 'artifact-recovery-rehearsal-passed');
  assert.deepEqual(await readdir(rehearsalRoot), []);
  const symlinkConfig = join(configDir, 'alias');
  await symlink(configFile, symlinkConfig);
  assert.equal(run('check', { args: [bundleId], file: symlinkConfig }).status, 1);
  await chmod(configFile, 0o640);
  assert.equal(run('check', { args: [bundleId] }).status, 1);
});

test('producer command prepares a fresh signed export that the NAS can seal and rehearse without the key', async t => {
  const input = await privateStore(t);
  const outputRoot = await privateStore(t);
  const keyRoot = await privateStore(t);
  const storeRoot = await privateStore(t);
  const rehearsalRoot = await privateStore(t);
  const root = await privateStore(t);
  const keyPath = join(keyRoot, 'producer.pem');
  await writeFile(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const run = (key = keyPath) => spawnSync(process.execPath, [
    fileURLToPath(new URL('../scripts/prepare-external-backup.mjs', import.meta.url)), sourceId, input, outputRoot, key,
  ], { encoding: 'utf8', timeout: 5000 });
  await writeFile(join(input, 'backup.tar'), archive);
  await symlink(keyPath, join(input, 'not-an-artifact'));
  assert.equal(run().status, 1);
  assert.deepEqual(await readdir(outputRoot), []);
  await rm(join(input, 'not-an-artifact'));
  await chmod(keyPath, 0o644);
  assert.equal(run().status, 1);
  await chmod(keyPath, 0o600);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const { bundleDirectory, proof } = JSON.parse(result.stdout);
  assert.deepEqual((await readdir(bundleDirectory)).sort(), ['backup.tar', 'manifest.json']);
  assert.match(proof.bundleId, /^[a-f0-9-]{36}$/);
  await mkdir(join(root, sourceId));
  await cp(bundleDirectory, join(root, sourceId, proof.bundleId), { recursive: true, errorOnExist: true, force: false });
  await rm(keyPath);
  const config = { root, sourceId, producerPublicKey, storeRoot, rehearsalRoot };
  assert.equal((await createExternalBackupSealer(config)(proof)).state, 'sealed-and-verified');
  assert.equal((await createExternalBackupRecoveryRehearsal(config)(proof.bundleId)).artifactCopyTested, true);
  assert.deepEqual(await readdir(rehearsalRoot), []);
});

test('operator exports a verified recovery copy while the incoming machine is unavailable', async t => {
  const { root, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const rehearsalRoot = await privateStore(t);
  const exportRoot = await privateStore(t);
  const configRoot = await privateStore(t);
  const config = { version:1,root,storeRoot,rehearsalRoot,exportRoot,sourceId,producerPublicKey };
  const configPath = join(configRoot,'operator.json');
  await writeFile(configPath,JSON.stringify(config),{mode:0o600});
  const proof = await saveManifest();
  await createExternalBackupSealer(config)(proof);
  await rm(root,{recursive:true,force:true});
  const cli = fileURLToPath(new URL('../scripts/external-backup.mjs',import.meta.url));
  const result = spawnSync(process.execPath,[cli,configPath,'export',bundleId],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const exported = JSON.parse(result.stdout);
  assert.equal(exported.state,'artifact-export-verified');
  assert.equal(exported.restoreTested,false);
  assert.equal(exported.proof,undefined);
  const receipt = JSON.parse(await readFile(join(exported.exportDirectory,'export.json'),'utf8'));
  assert.deepEqual(receipt.proof,proof);
  const raw = await readFile(join(exported.exportDirectory,receipt.artifactDirectory,entry.name));
  assert.deepEqual(raw,archive);
  assert.equal((await createExternalBackupIntake({
    root:exported.exportDirectory,sourceId,producerPublicKey,
  })(receipt.proof)).manifestSha256,proof.manifestSha256);

  const repeat = await createExternalBackupRecoveryExport(config)(bundleId);
  assert.notEqual(repeat.exportDirectory,exported.exportDirectory);
  assert.deepEqual(await readFile(join(exported.exportDirectory,receipt.artifactDirectory,entry.name)),archive);
  assert.equal((await readdir(exportRoot)).length,2);
});

test('backup export refuses unsafe target overlap and removes an incomplete corrupt export', async t => {
  const { root, saveManifest } = await fixture(t);
  const storeRoot = await privateStore(t);
  const rehearsalRoot = await privateStore(t);
  const exportRoot = await privateStore(t);
  const config = {root,storeRoot,rehearsalRoot,exportRoot,sourceId,producerPublicKey};
  const receipt = await createExternalBackupSealer(config)(await saveManifest());
  await assert.rejects(createExternalBackupRecoveryExport({...config,exportRoot:storeRoot})(bundleId),/separate/);
  await writeFile(join(storeRoot,receipt.object,sourceId,bundleId,entry.name),'wrong sealed bytes');
  await assert.rejects(createExternalBackupRecoveryExport(config)(bundleId),/did not pass recovery verification/);
  assert.deepEqual(await readdir(exportRoot),[]);
});

test('portable export rechecks on a separate directory with no original roots or changes', async t=>{
  const {root,saveManifest}=await fixture(t);
  const base=await mkdtemp(join(tmpdir(),'lightnas-export-transport-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const storeRoot=join(base,'sealed'),exportRoot=join(base,'exports'),rehearsalRoot=join(base,'rehearse');
  await Promise.all([storeRoot,exportRoot,rehearsalRoot].map(d=>mkdir(d,{mode:0o700})));
  const config={root,storeRoot,exportRoot,rehearsalRoot,sourceId,producerPublicKey};
  await createExternalBackupSealer(config)(await saveManifest());
  const published=await createExternalBackupRecoveryExport(config)(bundleId);
  const portable=join(base,'remote-copy');
  await cp(published.exportDirectory,portable,{recursive:true,dereference:false,errorOnExist:true,force:false});
  await Promise.all([root,storeRoot,exportRoot,rehearsalRoot].map(d=>rm(d,{recursive:true,force:true})));
  const tool=fileURLToPath(new URL('../scripts/check-external-backup-export.mjs',import.meta.url));
  const trust={sourceId,bundleId,producerPublicKey};
  const run=(data=trust,dir=portable)=>spawnSync(process.execPath,[tool,dir],{encoding:'utf8',input:JSON.stringify(data),timeout:5000});
  const receiptPath=join(portable,'export.json');
  const contents=await readFile(receiptPath,'utf8');
  const artifact=join(portable,sourceId,bundleId,entry.name);
  const clean=run();
  assert.equal(clean.status,0,clean.stderr);
  const evidence=JSON.parse(clean.stdout);
  assert.deepEqual([evidence.state,evidence.restoreTested,evidence.artifactCount,evidence.totalBytes],
    ['export-bytes-reverified',false,1,archive.length]);
  assert.ok(!clean.stdout.includes(portable)&&!clean.stdout.includes('signature'));
  assert.equal((await readFile(receiptPath,'utf8')),contents);
  assert.deepEqual(await readFile(artifact),archive);
  const wrong=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});
  assert.equal(run({...trust,producerPublicKey:wrong}).status,1);
  assert.equal(run({...trust,bundleId:'572405a3-07ec-4690-bb99-84329243a0e1'}).status,1);
  await writeFile(receiptPath,JSON.stringify({...JSON.parse(contents),artifactDirectory:'other'}));
  assert.equal(run().status,1);
  await writeFile(receiptPath,contents);
  await writeFile(artifact,Buffer.alloc(archive.length,7));
  assert.equal(run().status,1);
  await writeFile(artifact,archive);
  await rm(receiptPath);
  assert.equal(run().status,1);
  const outside=join(base,'outside.json');
  await writeFile(outside,contents);
  await symlink(outside,receiptPath);
  assert.equal(run().status,1);
  assert.equal(await readFile(outside,'utf8'),contents);
});

test('rehearses a signed portable SQLite snapshot after original storage is removed', async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {verifyExternalBackupExport}=await import('../src/external-backup-intake.mjs');
  const base=await mkdtemp(join(tmpdir(),'lightnas-sqlite-export-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,'source'), storeRoot=join(base,'sealed'),
    rehearsalRoot=join(base,'rehearsal'), exportRoot=join(base,'export'),
    restore=join(base,'private-restore'), portable=join(base,'portable');
  await Promise.all([root,storeRoot,rehearsalRoot,exportRoot,restore].map(path=>mkdir(path,{mode:0o700})));
  const dir=join(root,sourceId,bundleId);
  await mkdir(dir,{recursive:true,mode:0o700});
  const name='application.sqlite', original=join(dir,name);
  const db=new DatabaseSync(original);
  try {
    db.exec('PRAGMA journal_mode=DELETE; CREATE TABLE tickets(id INTEGER PRIMARY KEY,status TEXT NOT NULL,title TEXT NOT NULL)');
    db.prepare('INSERT INTO tickets VALUES (?,?,?)').run(42,'closed','Synthetic recovery record');
  } finally {db.close();}
  assert.deepEqual(await readdir(dir),[name]);
  const bytes=await readFile(original);
  const manifest=Buffer.from(JSON.stringify({version:1,sourceId,bundleId,artifacts:[
    {name,size:bytes.length,sha256:hash(bytes)},
  ]}));
  await writeFile(join(dir,'manifest.json'),manifest,{mode:0o600});
  const proof=signed({manifestSha256:hash(manifest)});
  const config={root,storeRoot,rehearsalRoot,exportRoot,sourceId,producerPublicKey};
  await createExternalBackupSealer(config)(proof);
  const exported=await createExternalBackupRecoveryExport(config)(bundleId);
  await cp(exported.exportDirectory,portable,{recursive:true,errorOnExist:true,force:false});
  await Promise.all([root,storeRoot,rehearsalRoot,exportRoot].map(path=>rm(path,{recursive:true,force:true})));
  const verified=await verifyExternalBackupExport({exportDirectory:portable,sourceId,bundleId,producerPublicKey});
  assert.equal(verified.restoreTested,false);
  assert.equal(verified.manifestSha256,hash(manifest));
  const exportedBytes=await readFile(join(portable,sourceId,bundleId,name));
  assert.equal(hash(exportedBytes),hash(bytes));
  const target=join(restore,name);
  // Fixture-only restoration. Never unpack arbitrary archives, open network
  // resources, run hooks, or replace anything already present.
  await writeFile(target,exportedBytes,{mode:0o600,flag:'wx'});
  await assert.rejects(writeFile(target,exportedBytes,{flag:'wx'}),{code:'EEXIST'});
  const restored=new DatabaseSync(target,{readOnly:true});
  try {
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.deepEqual({...restored.prepare('SELECT id,status,title FROM tickets WHERE id=42').get()},
      {id:42,status:'closed',title:'Synthetic recovery record'});
  } finally {restored.close();}
  assert.deepEqual(await readdir(restore),[name]);
  assert.equal(hash(await readFile(join(portable,sourceId,bundleId,name))),hash(bytes));
});
