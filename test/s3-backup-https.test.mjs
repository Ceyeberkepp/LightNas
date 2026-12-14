import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const digest = (input, encoding = 'hex') => createHash('sha256').update(input).digest(encoding);
const hmac = (key, input) => createHmac('sha256', key).update(input).digest();
const fixtureKey = 'loopback-only-not-a-real-secret';
const accessKey = 'fixture-id';
const payload = 'Backup authenticated over real loopback TLS.';

function validWireSignature(req, hash) {
  const authorization = req.headers.authorization ?? '';
  const match = /^AWS4-HMAC-SHA256 Credential=([^,]+),SignedHeaders=([a-z0-9;-]+),Signature=([a-f0-9]{64})$/.exec(authorization);
  const stamp = req.headers['x-amz-date'] ?? '';
  if (!/^\d{8}T\d{6}Z$/.test(stamp)) return false;
  const date = stamp.slice(0, 8);
  const scope = date + '/fixture-1/s3/aws4_request';
  if (!match || match[1] !== accessKey + '/' + scope ||
      req.headers['x-amz-content-sha256'] !== hash) return false;
  const expected = req.method === 'PUT'
    ? 'content-type;host;if-none-match;x-amz-checksum-sha256;x-amz-content-sha256;x-amz-date'
    : 'host;x-amz-content-sha256;x-amz-date';
  if (match[2] !== expected) return false;
  const headers = expected.split(';').map(name => name + ':' + req.headers[name]).join('\n') + '\n';
  const request = [req.method, req.url, '', headers, expected, hash].join('\n');
  const key = [date, 'fixture-1', 's3', 'aws4_request'].reduce((k, v) => hmac(k, v), 'AWS4' + fixtureKey);
  return hmac(key, ['AWS4-HMAC-SHA256', stamp, scope, digest(request)].join('\n')).toString('hex') === match[3];
}

test('native S3 backup and verified recovery run over trusted HTTPS with SigV4 checked on the wire', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lightnas-s3-https-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalogRoot = join(root, 'catalog');
  await mkdir(catalogRoot, { mode: 0o700 });
  const exportRoot = join(root, 'export');
  const stage = join(root, 'stage');
  await mkdir(exportRoot, { mode: 0o700 });
  await mkdir(stage, { mode: 0o700 });
  const certPath = join(root, 'loopback.pem');
  const keyPath = join(root, 'loopback.key');
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=LightNAS S3 Loopback Fixture',
      '-addext', 'subjectAltName=IP:127.0.0.1',
      '-addext', 'basicConstraints=critical,CA:TRUE',
      '-keyout', keyPath, '-out', certPath], { stdio: 'pipe' });
  } catch (error) {
    if (error.code === 'ENOENT') { t.skip('OpenSSL CLI is unavailable'); return; }
    throw error;
  }
  const objects = new Map();
  const requests = [];
  const errors = [];
  let ignoreConditionalWrites = false;
  const server = createServer({ key: await readFile(keyPath), cert: await readFile(certPath) }, async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      assert.equal(req.socket.encrypted, true);
      assert.ok(validWireSignature(req, digest(body)));
      requests.push(req.method);
      if (req.method === 'HEAD') { res.writeHead(200).end(); return; }
      if (req.method === 'PUT') {
        assert.equal(req.headers['if-none-match'], '*');
        assert.equal(req.headers['x-amz-checksum-sha256'], digest(body, 'base64'));
        assert.match(req.url, new RegExp('/' + digest(body) + '$'));
        if (objects.has(req.url) && !ignoreConditionalWrites) { res.writeHead(412).end(); return; }
        objects.set(req.url, body);
        res.writeHead(200).end();
        return;
      }
      assert.equal(req.method, 'GET');
      assert.ok(objects.has(req.url));
      const bytes = objects.get(req.url);
      res.writeHead(200, { 'content-length': bytes.length }).end(bytes);
    } catch (error) {
      errors.push(error);
      res.writeHead(400).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'https://127.0.0.1:' + server.address().port;
  const child = `
    import assert from 'node:assert/strict';
    import { createS3BackupCatalog } from './src/s3-backup-catalog.mjs';
    import { createS3FileBackupJob } from './src/s3-backup-file-job.mjs';
    import { probeS3BackupDestination } from './src/s3-backup-destination.mjs';
    const destination = { bucket: 'fixture-bucket', region: 'fixture-1', prefix: 'loopback/backup' };
    const credentials = { accessKeyId: ${JSON.stringify(accessKey)}, secretAccessKey: ${JSON.stringify(fixtureKey)} };
    const options = { configuredEndpoint: ${JSON.stringify(endpoint)}, now: new Date('2026-12-13T03:20:00Z') };
    const probe = await probeS3BackupDestination(destination, credentials, options);
    if (process.argv[1] === 'no-trust') { assert.equal(probe.state, 'unreachable'); }
    else {
      assert.equal(probe.state, 'reachable');
      const catalog = createS3BackupCatalog(${JSON.stringify(catalogRoot)});
      const job = createS3FileBackupJob({ catalog, destination, credentials, ...options });
      const path = 'fixture/backup.txt';
      const bytes = Buffer.from(${JSON.stringify(payload)});
      const point = await job.backup({ path, bytes });
      await job.backup({ path, bytes });
      assert.deepEqual(await job.restore({ id: point.id, path }), bytes);
      const index = await catalog.exportTo({outputRoot: ${JSON.stringify(exportRoot)}, name: 'index.json'});
      process.stdout.write(JSON.stringify({id:point.id,sha256:index.sha256,path}));

    }
  `;
  const env = { PATH: process.env.PATH };
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  await exec(process.execPath, ['--input-type=module', '-e', child, 'no-trust'], { env, cwd, timeout: 8000 });
  assert.deepEqual(requests, []);
  const checked = await exec(process.execPath, ['--input-type=module', '-e', child, 'trusted'], {
    env: { ...env, NODE_EXTRA_CA_CERTS: certPath }, cwd, timeout: 10000,
  });
  const { id, sha256, path } = JSON.parse(checked.stdout);
  const recoveryEnv = { ...env, NODE_EXTRA_CA_CERTS: certPath, LIGHTNAS_S3_BACKUP_ENDPOINT: endpoint,
    LIGHTNAS_S3_BACKUP_BUCKET: 'fixture-bucket', LIGHTNAS_S3_BACKUP_REGION: 'fixture-1', LIGHTNAS_S3_BACKUP_PREFIX: 'loopback/backup',
    LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID: accessKey, LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY: fixtureKey };
  const browse = ['scripts/browse-s3-recovery-index.mjs', exportRoot, 'index.json', sha256];
  const beforeList = requests.length;
  const listing = await exec(process.execPath, [...browse, 'list'], { env, cwd, timeout: 8000 });
  assert.equal(JSON.parse(listing.stdout).count, 2);
  assert.ok(JSON.parse(listing.stdout).recoveryPoints.some(point => point.id === id));
  assert.equal(requests.length, beforeList);
  const files = await exec(process.execPath, [...browse, 'files', id], { env: recoveryEnv, cwd, timeout: 8000 });
  assert.deepEqual(JSON.parse(files.stdout).files, [{path,size: Buffer.byteLength(payload)}]);
  assert.deepEqual(requests.slice(beforeList), ['GET']);
  const recovered = await exec(process.execPath, ['scripts/stage-s3-recovery-file.mjs', exportRoot, 'index.json', sha256, stage, id, path, 'recovery.txt'], {
    env: recoveryEnv, cwd, timeout: 8000,
  });
  assert.equal(JSON.parse(recovered.stdout).state, 'file-staged-and-verified');
  assert.equal(await readFile(join(stage,'recovery.txt'),'utf8'), payload);
  assert.deepEqual(errors, []);
  assert.equal(objects.size, 2);
  assert.deepEqual(requests, ['HEAD', 'PUT', 'GET', 'PUT', 'GET', 'PUT', 'GET', 'PUT', 'GET', 'GET', 'GET', 'GET', 'GET', 'GET']);
  const beforeSmoke = requests.length;
  const smoke = await exec(process.execPath, ['scripts/qa-native-s3-provider.mjs'], {
    env: { ...recoveryEnv, LIGHTNAS_S3_PROVIDER_SMOKE: '1' }, cwd, timeout: 8000,
  });
  const smokeResult = JSON.parse(smoke.stdout);
  assert.equal(smokeResult.state, 'provider-smoke-passed');
  assert.equal(smokeResult.recovery, 'staged-from-export');
  assert.ok(smokeResult.recoveredBytes > 8 * 1024 * 1024);
  assert.deepEqual(requests.slice(beforeSmoke), [
    'HEAD', 'PUT', 'PUT', 'PUT', 'PUT', 'PUT', 'GET', 'PUT', 'GET', 'PUT', 'GET', 'GET', 'GET', 'GET',
  ]);
  assert.equal(objects.size, 5);
  ignoreConditionalWrites = true;
  const beforeRejected = requests.length;
  await assert.rejects(exec(process.execPath, ['scripts/qa-native-s3-provider.mjs'], {
    env: { ...recoveryEnv, LIGHTNAS_S3_PROVIDER_SMOKE: '1' }, cwd, timeout: 8000,
  }), error => error.code === 1 && error.stdout === '' && /sequential conditional write/.test(error.stderr));
  assert.deepEqual(requests.slice(beforeRejected), ['HEAD', 'PUT', 'PUT']);
  assert.deepEqual(errors, []);

});
