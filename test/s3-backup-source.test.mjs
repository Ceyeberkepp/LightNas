import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, symlink, truncate, link, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createS3BackupSource } from '../src/s3-backup-source.mjs';
import { S3_MANIFEST_FILE_LIMIT, S3_STAGED_FILE_LIMIT } from '../src/s3-backup-manifest.mjs';
import { createS3FileBackupJob } from '../src/s3-backup-file-job.mjs';
import { createS3BackupCatalog } from '../src/s3-backup-catalog.mjs';

const fixture = async t => {
  const parent = await mkdtemp(join(tmpdir(), 'lightnas-s3-source-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'source');
  await mkdir(root);
  await mkdir(join(root, 'files'));
  return { parent, root, source: createS3BackupSource(root), path: 'files/notes.txt' };
};

test('the reviewed regular file is read and backed up to the verified job using only its relative path', async t => {
  const { parent, root, source, path } = await fixture(t);
  const data = Buffer.from('approved input fixture');
  await writeFile(join(root, path), data);
  const review = await source.preview(path);
  assert.deepEqual(Object.keys(review), ['path', 'size', 'revision']);
  assert.equal(review.size, data.length);
  assert.deepEqual(await source.readReviewed(path, review.revision), data);
  const dir = join(parent, 'catalog');
  await mkdir(dir, { mode: 0o700 });
  const catalog = createS3BackupCatalog(dir);
  const stored = new Map();
  const job = createS3FileBackupJob({
    catalog,
    destination: { bucket: 'fixture-backup', region: 'lab-1', prefix: 'test/source' },
    credentials: { accessKeyId: 'test-id', secretAccessKey: 'fixture-secret' },
    configuredEndpoint: 'https://fixture.invalid',
    fetchImpl: async (url, options) => {
      if (options.method === 'PUT') { stored.set(url, Buffer.from(options.body)); return new Response(null); }
      return stored.has(url) ? new Response(stored.get(url)) : new Response(null, { status: 404 });
    },
  });
  const point = await source.backupReviewed(job, review);
  assert.deepEqual(await job.restore({ id: point.id, path }), data);
});

test('an edited or replaced file is refused before any backup write', async t => {
  const { root, source, path } = await fixture(t);
  const file = join(root, path);
  await writeFile(file, 'old');
  const old = await source.preview(path);
  await writeFile(file, 'changed');
  const job = { backup: () => assert.fail('No backup after the source changed') };
  await assert.rejects(source.backupReviewed(job, old), /source changed/);
  const current = await source.preview(path);
  await writeFile(join(root, 'replacement'), 'changed');
  await rename(join(root, 'replacement'), file);
  await assert.rejects(source.backupReviewed(job, current), /source changed/);
});

test('the source rejects symlinks, traversal, hard links, and oversized files', async t => {
  const { parent, root, source, path } = await fixture(t);
  const outside = join(parent, 'outside');
  await writeFile(outside, 'not approved');
  await symlink(outside, join(root, path));
  await symlink(parent, join(root, 'dir-link'));
  await link(outside, join(root, 'hard-link'));
  await assert.rejects(source.preview('../outside'), /manifest/i);
  await assert.rejects(source.preview(path), /regular/);
  await assert.rejects(source.preview('dir-link/outside'), error => ['ELOOP', 'ENOTDIR'].includes(error.code));
  await assert.rejects(source.preview('hard-link'), /regular, unlinked/);
  const oversized = join(root, 'too-large');
  await writeFile(oversized, '');
  await truncate(oversized, S3_MANIFEST_FILE_LIMIT + 1);
  await assert.rejects(source.preview('too-large'), /32 MiB/);
});

test('approved upload uses an anonymous spool, keeps the reviewed bytes, and reads them in bounded objects',async t=>{
 const { parent, root, path }=await fixture(t);
 const spoolRoot=join(parent,'private-catalog');
 await mkdir(spoolRoot,{mode:0o700});
 const catalog=createS3BackupCatalog(spoolRoot);
 const source=createS3BackupSource(root,{spoolRoot});
 const sourceFile=join(root,path);
 const data=Buffer.concat([Buffer.alloc(8*1024*1024,17),Buffer.from('second chunk')]);
 await writeFile(sourceFile,data);
 const stale=await source.preview(path);
 await writeFile(sourceFile,'edited before backup');
 await assert.rejects(source.backupReviewed({backupStaged:()=>assert.fail('Do not send stale source')},stale),/source changed/);
 assert.deepEqual(await readdir(spoolRoot),[]);
 await writeFile(sourceFile,data);
 const selected=await source.preview(path);
 const objects=new Map(),lengths=[];
 const job=createS3FileBackupJob({catalog,configuredEndpoint:'https://fixture.invalid',
  destination:{bucket:'fixture-backup', region:'lab-1', prefix:'test/source'},credentials:{accessKeyId:'test-id',secretAccessKey:'fixture-secret'},
  fetchImpl:async(url,request)=>{
   if(request.method==='PUT'){lengths.push(request.body.length);objects.set(url,Buffer.from(request.body));return new Response(null);}
   return objects.has(url)?new Response(objects.get(url)):new Response(null,{status:404});
  },
 });
 const point=await source.backupReviewed({backupStaged:async options=>{
  assert.deepEqual(await readdir(spoolRoot),[]);
  assert.equal((await options.handle.stat()).nlink,0);
  await writeFile(sourceFile,'edited after a checked private copy was made');
  return job.backupStaged(options);
 }},selected);
 assert.deepEqual(lengths.slice(0,2),[8*1024*1024,12]);
 assert.deepEqual(await job.restore({id:point.id,path}),data);
 assert.deepEqual(await readdir(spoolRoot),[point.id+'.json']);
});

test('large opt-in stages and verifies a file above 32 MiB without opening the buffered download path',async t=>{
 const {parent,root,path}=await fixture(t);
 const spoolRoot=join(parent,'catalog'),stagingRoot=join(parent,'recovery');
 await mkdir(spoolRoot,{mode:0o700});
 await mkdir(stagingRoot,{mode:0o700});
 const size=S3_MANIFEST_FILE_LIMIT+1024;
 const data=Buffer.alloc(size,91);
 await writeFile(join(root,path),data);
 await assert.rejects(createS3BackupSource(root,{spoolRoot}).preview(path),/32 MiB/);
 await assert.rejects(createS3BackupSource(root,{largeFiles:true}).preview(path),/32 MiB/);
 const enabled=createS3BackupSource(root,{spoolRoot,largeFiles:true});
 const catalog=createS3BackupCatalog(spoolRoot);
 const objects=new Map();
 const job=createS3FileBackupJob({catalog,stagingRoot,largeFiles:true,configuredEndpoint:'https://fixture.invalid',
  destination:{bucket:'fixture-backup',region:'lab-1',prefix:'test/large'},credentials:{accessKeyId:'test-id',secretAccessKey:'fixture-secret'},
  fetchImpl:async(url,request)=>{
   if(request.method==='PUT'){objects.set(url,Buffer.from(request.body));return new Response(null);}
   return objects.has(url)?new Response(objects.get(url)):new Response(null,{status:404});
  }});
 const review=await enabled.preview(path);
 const {id}=await enabled.backupReviewed(job,review);
 await assert.rejects(job.restore({id,path}),/over 32 MiB/);
 assert.deepEqual(await job.verifyFile({id,path}),{state:'file-verified',id,path,size});
 assert.deepEqual(await job.restoreToStaging({id,path,name:'recovered.bin'}),{name:'recovered.bin',size});
 assert.deepEqual(await readFile(join(stagingRoot,'recovered.bin')),data);
 await truncate(join(root,path),S3_STAGED_FILE_LIMIT+1);
 await assert.rejects(enabled.preview(path),/128 MiB/);
});

test('space preflight rejects insufficient or unreadable spool capacity before sending any data',async t=>{
 const {parent,root,path}=await fixture(t);
 const spoolRoot=join(parent,'catalog');
 await mkdir(spoolRoot,{mode:0o700});
 await writeFile(join(root,path),'finished file');
 for (const inspectSpace of [
  async()=>({bavail:1n,bsize:4096n}),
  async()=>({bavail:999999999,bsize:4096}),
  async()=>{throw new Error('capacity not available');},
 ]) {
  const source=createS3BackupSource(root,{spoolRoot,inspectSpace});
  await assert.rejects(source.backupReviewed({backupStaged:()=>assert.fail('No upload on insufficient capacity')},
   await source.preview(path)),{code:'S3_SPOOL_CAPACITY'});
  assert.deepEqual(await readdir(spoolRoot),[]);
 }
});
