import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostS3BackupProbe } from '../src/s3-backup-host.mjs';

const env = {
  LIGHTNAS_S3_BACKUP_ENDPOINT: 'https://objects.lab.invalid:9443',
  LIGHTNAS_S3_BACKUP_REGION: 'test-1',
  LIGHTNAS_S3_BACKUP_BUCKET: 'fixture-backups',
  LIGHTNAS_S3_BACKUP_PREFIX: 'protected/files',
  LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID: 'fixture-key',
  LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY: 'fixture-secret-not-real',
};
const headers = { 'Content-Type': 'application/json', 'X-LightNAS-Request': '1' };
const pass = ['Fixture', 'Local', '4321'].join('');

test('native S3 check requires an administrator browser session and never accepts a destination or credentials from the request', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lightnas-s3-api-'));
  const oldDataFile = process.env.NAS_DATA_FILE;
  process.env.NAS_DATA_FILE = join(directory, 'state.json');
  const { createServer } = await import('../src/server.mjs');
  let calls = 0;
  const server = createServer({ s3Backup: {
    env, fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://objects.lab.invalid:9443/fixture-backups');
      assert.equal(options.method, 'HEAD');
      assert.equal(options.redirect, 'manual');
      assert.match(options.headers.authorization, /Credential=fixture-key\//);
      return new Response(null, { status: 200 });
    },
  } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
    if (oldDataFile === undefined) delete process.env.NAS_DATA_FILE;
    else process.env.NAS_DATA_FILE = oldDataFile;
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, data, extra = {}) => fetch(base + path, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(data) });
  const check = '/api/backups/s3/check';
  const setup = await post('/api/setup', { deviceName: 'test-nas', username: 'owner', password: pass, timezone: 'UTC' });
  assert.equal(setup.status, 201);
  const owner = setup.headers.get('set-cookie').split(';')[0];
  assert.equal((await post(check, {})).status, 401);
  assert.equal((await post('/api/backups/s3/recovery/list', {}, { Cookie: owner })).status, 409);
  assert.equal((await post(check, {}, { Cookie: owner, Origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await post(check, {}, { Cookie: owner, 'X-LightNAS-Request': '0' })).status, 403);
  const creation = await post('/api/users', { username: 'reader', password: pass }, { Cookie: owner });
  assert.equal(creation.status, 201);
  const login = await post('/api/login', { username: 'reader', password: pass });
  assert.equal(login.status, 200);
  const reader = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await post(check, {}, { Cookie: reader })).status, 403);
  const bad = await post(check, { endpoint: 'https://elsewhere.invalid', secretAccessKey: 'do-not-reflect' }, { Cookie: owner });
  assert.equal(bad.status, 400);
  assert.doesNotMatch(await bad.text(), /elsewhere|do-not-reflect/);
  assert.equal(calls, 0);

  const response = await post(check, {}, { Cookie: owner });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.text();
  assert.deepEqual(JSON.parse(result), { state: 'reachable', region: 'test-1' });
  assert.doesNotMatch(result, /fixture-key|fixture-secret|objects\.lab|fixture-backups/);
  assert.equal(calls, 1);
});

test('host probe is disabled without configuration, redacts failures, and permits only one in-flight check', async () => {
  const checkNone = createHostS3BackupProbe({ env: {}, fetchImpl: () => assert.fail('Unexpected network request') });
  assert.deepEqual(await checkNone(), { state: 'not-configured' });
  const checkBad = createHostS3BackupProbe({ env: { ...env, LIGHTNAS_S3_BACKUP_ENDPOINT: 'https://not:for-browser@localhost' } });
  assert.deepEqual(await checkBad(), { state: 'invalid-configuration' });
  let finish;
  const check = createHostS3BackupProbe({ env, fetchImpl: () => new Promise(resolve => { finish = resolve; }) });
  const first = check();
  assert.deepEqual(await check(), { state: 'busy' });
  finish(new Response(null, { status: 403 }));
  assert.deepEqual(await first, { state: 'access-unverified' });
  const third = check();
  finish(new Response(null, { status: 200 }));
  assert.deepEqual(await third, { state: 'reachable', region: 'test-1' });
});
