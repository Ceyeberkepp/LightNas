import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createS3BackupCatalog, openExportedS3RecoveryIndex } from '../src/s3-backup-catalog.mjs';
import { createS3FileBackupJob } from '../src/s3-backup-file-job.mjs';
import { stageS3FileFromExport } from '../src/s3-backup-index-recovery.mjs';
import { NATIVE_S3_OBJECT_LIMIT } from '../src/s3-backup-destination.mjs';

const destination = { bucket: 'job-fixture', region: 'lab-1', prefix: 'test/appliance' };
const credentials = { accessKeyId: 'fixture-id', secretAccessKey: 'test-only-secret' };
const path = 'share/saved.txt';
const fixture = async t => {
  const root = await mkdtemp(join(tmpdir(), 'lightnas-s3-job-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalog = createS3BackupCatalog(root);
  const requests = [], objects = new Map();
  const fetchImpl = async (url, request) => {
    requests.push({ url, method: request.method });
    if (request.method === 'PUT') {
      assert.equal(request.headers['if-none-match'], '*');
      if (objects.has(url)) return new Response(null, { status: 412 });
      objects.set(url, Buffer.from(request.body));
      return new Response(null);
    }
    if (request.method === 'GET' && objects.has(url)) return new Response(objects.get(url));
    return new Response(null, { status: 404 });
  };
  const options = { catalog, destination, credentials, configuredEndpoint: 'https://objects.fixture.invalid', fetchImpl };
  return { root, catalog, options, requests, objects, job: createS3FileBackupJob(options) };
};

test('backs up a file spanning chunks, commits the point only after reads, and restores it after reopening the catalog', async t => {
  const { root, options, job, objects, requests } = await fixture(t);
  const bytes = Buffer.concat([Buffer.alloc(NATIVE_S3_OBJECT_LIMIT, 17), Buffer.from('final chunk')]);
  const point = await job.backup({ path, bytes });
  assert.equal(objects.size, 3);
  assert.deepEqual(requests.map(value => value.method), ['PUT', 'GET', 'PUT', 'GET', 'PUT', 'GET']);
  const reopened = createS3BackupCatalog(root);
  assert.deepEqual(await reopened.list(), [point]);
  const reloaded = createS3FileBackupJob({ ...options, catalog: reopened });
  assert.deepEqual(await reloaded.restore({ id: point.id, path }), bytes);
  const count = requests.length;
  const otherTarget = createS3FileBackupJob({ ...options, destination: { ...destination, prefix: 'other/target' } });
  await assert.rejects(otherTarget.restore({ id: point.id, path }), /different S3 destination/);
  assert.equal(requests.length, count);
});

test('failed verification publishes no recovery point, including when PUT reports an existing object', async t => {
  const { options, catalog, requests } = await fixture(t);
  for (const status of [200, 412]) {
    const job = createS3FileBackupJob({ ...options, fetchImpl: async (url, req) => {
      requests.push(req.method);
      return req.method === 'PUT' ? new Response(null, { status }) : new Response(Buffer.from('corrupt'));
    } });
    await assert.rejects(job.backup({ path, bytes: Buffer.from('good') }), /integrity verification|length/);
  }
  assert.deepEqual(requests, ['PUT', 'GET', 'PUT', 'GET']);
  assert.deepEqual(await catalog.list(), []);
});

test('invalid paths cause no writes, and corruption after publication yields no restored bytes', async t => {
  const { job, catalog, requests, objects } = await fixture(t);
  const bytes = Buffer.from('initial verification');
  await assert.rejects(job.backup({ path: '../escape', bytes }), /manifest/);
  assert.deepEqual(requests, []);
  await job.backup({ path, bytes });
  const [point] = await catalog.list();
  const manifestKey = [...objects.keys()].find(key => key.endsWith('/' + point.manifest.sha256));
  objects.set(manifestKey, Buffer.alloc(point.manifest.size, 88));
  await assert.rejects(job.restore({ id: point.id, path }), /integrity verification/);
  assert.deepEqual(await catalog.list(), [point]);
});

test('verified restore stages a new private file and never replaces an existing name or link', async t => {
  const { root, options, job, requests } = await fixture(t);
  const stagingRoot = join(root, 'staging');
  await mkdir(stagingRoot, { mode: 0o700 });
  const bytes = Buffer.from('restored to a distinct path');
  const point = await job.backup({ path, bytes });
  const staged = createS3FileBackupJob({ ...options, stagingRoot });
  const args = { id: point.id, path, name: 'recovered.txt' };
  const before = requests.length;
  await assert.rejects(staged.restoreToStaging({ ...args, name: '../escape' }), /safe single backup output name/);
  assert.equal(requests.length, before);
  const result = await Promise.allSettled([staged.restoreToStaging(args), staged.restoreToStaging(args)]);
  assert.deepEqual(result.find(item => item.status === 'fulfilled').value, { name: args.name, size: bytes.length });
  assert.equal(result.find(item => item.status === 'rejected').reason.code, 'EEXIST');
  const restored = join(stagingRoot, args.name);
  assert.deepEqual(await readFile(restored), bytes);
  assert.equal((await stat(restored)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(stagingRoot), ['recovered.txt']);
  const original = join(root, 'original.txt');
  await writeFile(original, 'untouched');
  await symlink(original, join(stagingRoot, 'alias.txt'));
  await assert.rejects(staged.restoreToStaging({ ...args, name: 'alias.txt' }), { code: 'EEXIST' });
  assert.equal(await readFile(original, 'utf8'), 'untouched');
  const symlinkRoot = join(root, 'alias-directory');
  await symlink(stagingRoot, symlinkRoot);
  const redirected = createS3FileBackupJob({ ...options, stagingRoot: symlinkRoot });
  const count = requests.length;
  await assert.rejects(redirected.restoreToStaging({ ...args, name: 'unsafe.txt' }), error => ['ELOOP', 'ENOTDIR'].includes(error.code));
  assert.equal(requests.length, count);
});

test('failed verification leaves no partial staging output', async t => {
  const { root, options, job, objects } = await fixture(t);
  const stagingRoot = join(root, 'staging');
  await mkdir(stagingRoot, { mode: 0o700 });
  const bytes = Buffer.from('known source bytes');
  const point = await job.backup({ path, bytes });
  const manifestKey = [...objects.keys()].find(key => key.endsWith('/' + point.manifest.sha256));
  objects.set(manifestKey, Buffer.alloc(point.manifest.size, 88));
  const staged = createS3FileBackupJob({ ...options, stagingRoot });
  await assert.rejects(staged.restoreToStaging({ id: point.id, path, name: 'recovered.txt' }), /integrity verification/);
  assert.deepEqual(await readdir(stagingRoot), []);
});

test('reopens a digest-pinned recovery index after local catalog loss and verifies restored bytes', async t => {
  const { root, options, job } = await fixture(t);
  const exportRoot = await mkdtemp(join(tmpdir(), 'lightnas-s3-index-'));
  t.after(() => rm(exportRoot, { recursive: true, force: true }));
  const point = await job.backup({ path, bytes: Buffer.from('recover this from index') });
  const name = 'recovery.json';
  const receipt = await options.catalog.exportTo({ outputRoot: exportRoot, name });
  await rm(root, { recursive: true, force: true });
  const index = { exportRoot, name, expectedSha256: receipt.sha256 };
  const cli = fileURLToPath(new URL('../scripts/check-s3-recovery-index.mjs', import.meta.url));
  const checked = spawnSync(process.execPath, [cli, exportRoot, name, receipt.sha256], { encoding: 'utf8', timeout: 5000 });
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).count, 1);
  const catalog = await openExportedS3RecoveryIndex(index);
  assert.equal(catalog.count, 1);
  assert.equal(catalog.publish, undefined);
  assert.deepEqual(await catalog.read(point.id), point);
  const recovered = createS3FileBackupJob({ ...options, catalog });
  assert.equal((await recovered.restore({ id: point.id, path })).toString(), 'recover this from index');
  await assert.rejects(createS3FileBackupJob({ ...options, catalog, destination: {...destination, prefix:'other/store'} })
    .restore({ id: point.id, path }), /different S3 destination/);
  await assert.rejects(openExportedS3RecoveryIndex({ ...index, expectedSha256: '0'.repeat(64) }), /trusted digest/);
  await writeFile(join(exportRoot, name), 'tampered');
  await assert.rejects(openExportedS3RecoveryIndex(index), /trusted digest/);
  await assert.rejects(stat(root), { code: 'ENOENT' });
});

test('operator recovery stages from a protected index without writing to S3 or replacing existing files',async t=>{
 const { root, catalog, options, job, objects, requests } = await fixture(t);
 const exportRoot=await mkdtemp(join(tmpdir(),'lightnas-index-export-'));
 const stagingRoot=await mkdtemp(join(tmpdir(),'lightnas-index-stage-'));
 t.after(()=>Promise.all([exportRoot,stagingRoot].map(dir=>rm(dir,{recursive:true,force:true}))));
 const bytes=Buffer.from('staged offline catalog recovery');
 const point=await job.backup({path,bytes});
 const indexName='index.json';
 const {sha256:expectedSha256}=await catalog.exportTo({outputRoot:exportRoot,name:indexName});
 await rm(root,{recursive:true});
 const args={exportRoot,indexName,expectedSha256,stagingRoot,id:point.id,path,name:'result.txt'};
 const before=requests.length;
 await assert.rejects(stageS3FileFromExport({...args,stagingRoot:exportRoot},options),/separate/);
 await assert.rejects(stageS3FileFromExport({...args,expectedSha256:'0'.repeat(64)},options),/trusted digest/);
 assert.equal(requests.length,before);
 assert.deepEqual(await stageS3FileFromExport(args,options),{state:'file-staged-and-verified',id:point.id,name:args.name,size:bytes.length});
 assert.deepEqual(await readFile(join(stagingRoot,args.name)),bytes);
 await assert.rejects(stageS3FileFromExport(args,options),/already exists/);
 const blobKey=[...objects.keys()].find(key=>key.endsWith('/'+point.manifest.sha256));
 objects.set(blobKey,Buffer.alloc(point.manifest.size));
 await assert.rejects(stageS3FileFromExport({...args,name:'corrupt.txt'},options),/integrity verification/);
 assert.deepEqual(await readdir(stagingRoot),['result.txt']);
 assert.ok(requests.slice(before).every(request=>request.method==='GET'));
 assert.deepEqual(await readFile(join(stagingRoot,args.name)),bytes);
});

test('stages a multi-chunk file, but a bad final chunk leaves no final or temporary file', async t=>{
 const { root, options, job, objects }=await fixture(t);
 const stagingRoot=join(root,'staging');
 await mkdir(stagingRoot,{mode:0o700});
 const tail=Buffer.from('second object');
 const bytes=Buffer.concat([Buffer.alloc(NATIVE_S3_OBJECT_LIMIT,37),tail]);
 const point=await job.backup({path,bytes});
 const staged=createS3FileBackupJob({...options,stagingRoot});
 assert.deepEqual(await staged.restoreToStaging({id:point.id,path,name:'complete.bin'}),
  {name:'complete.bin',size:bytes.length});
 assert.deepEqual(await readFile(join(stagingRoot,'complete.bin')),bytes);
 const last=[...objects.entries()].find(([,chunk])=>chunk.equals(tail))[0];
 objects.set(last,Buffer.alloc(tail.length,7));
 await assert.rejects(staged.restoreToStaging({id:point.id,path,name:'bad.bin'}), /integrity verification/);
 assert.deepEqual(await readdir(stagingRoot),['complete.bin']);
});

function holdUntilAborted(signal) {
 return new Promise((_,reject)=>{
  const timer=setTimeout(()=>reject(Error('Test transport timeout')),1500);
  const stop=()=>{clearTimeout(timer);reject(signal.reason);};
  if(signal.aborted) stop();
  else signal.addEventListener('abort',stop,{once:true});
 });
}

test('aggregate timeout aborts a stalled readback and never publishes an incomplete backup',async t=>{
 const {options,catalog}=await fixture(t);
 const calls=[];
 const job=createS3FileBackupJob({...options,transferTimeoutMs:40,fetchImpl:async(_,request)=>{
  calls.push(request.method);
  if(request.method==='PUT')return new Response(null);
  return holdUntilAborted(request.signal);
 }});
 await assert.rejects(job.backup({path,bytes:Buffer.from('backup not yet verified')}),{code:'S3_TRANSFER_TIMEOUT'});
 assert.deepEqual(calls,['PUT','GET']);
 assert.deepEqual(await catalog.list(),[]);
});

test('staged recovery timeout discards temporary output even after writing a verified chunk', async t=>{
 const {root,options,job,objects}=await fixture(t);
 const stagingRoot=join(root,'stage');
 await mkdir(stagingRoot,{mode:0o700});
 const end=Buffer.from('stalled tail');
 const point=await job.backup({path,bytes:Buffer.concat([Buffer.alloc(NATIVE_S3_OBJECT_LIMIT,61),end])});
 let stalls=0;
 const bounded=createS3FileBackupJob({...options,stagingRoot,transferTimeoutMs:600,fetchImpl:async(url,request)=>{
  const object=objects.get(url);
  assert.equal(request.method,'GET');
  if(object.equals(end)){stalls++;return holdUntilAborted(request.signal);}
  return new Response(object);
 }});
 await assert.rejects(bounded.restoreToStaging({id:point.id,path,name:'not-complete.bin'}),{code:'S3_TRANSFER_TIMEOUT'});
 assert.equal(stalls,1);
 assert.deepEqual(await readdir(stagingRoot),[]);
});
