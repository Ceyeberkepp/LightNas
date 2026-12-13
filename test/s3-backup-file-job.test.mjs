import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createS3BackupCatalog } from '../src/s3-backup-catalog.mjs';
import { createS3FileBackupJob } from '../src/s3-backup-file-job.mjs';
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
