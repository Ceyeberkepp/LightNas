import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { getVerifiedS3BackupObject, NATIVE_S3_OBJECT_LIMIT, putS3BackupObject } from '../src/s3-backup-destination.mjs';

const destination = { bucket: 'test-backups', region: 'local-1', prefix: 'lab/backup' };
const credentials = { accessKeyId: 'fixture-id', secretAccessKey: 'disposable-test-secret' };
const opts = { configuredEndpoint: 'https://objects.fixture.invalid:9443' };
const payload = Buffer.from('Test backup bytes with \0 and \n');
const digest = createHash('sha256').update(payload).digest('hex');
const receipt = { sha256: digest, size: payload.length };
const key = '/test-backups/lab/backup/objects/sha256/' + digest.slice(0, 2) + '/' + digest;

test('uploads once to the digest key, refuses to overwrite, and restores verified bytes over the loopback fixture', async t => {
  const objects = new Map();
  const operations = [];
  const server = createServer(async (req, res) => {
    operations.push([req.method, req.url, req.headers]);
    if (req.method === 'PUT' && req.headers['if-none-match'] === '*') {
      if (objects.has(req.url)) { req.resume(); res.writeHead(412).end(); return; }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const content = Buffer.concat(chunks);
      if (createHash('sha256').update(content).digest('base64') !== req.headers['x-amz-checksum-sha256']) {
        res.writeHead(400).end(); return;
      }
      objects.set(req.url, content);
      res.writeHead(200).end();
      return;
    }
    if (req.method === 'GET' && objects.has(req.url)) {
      const content = objects.get(req.url);
      res.writeHead(200, { 'Content-Length': content.length }).end(content);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const fetchImpl = (url, request) => {
    // Remap the request only in tests. No DNS, credentials or data reach a real S3 service.
    assert.equal(url, 'https://objects.fixture.invalid:9443' + key);
    assert.equal(request.redirect, 'manual');
    assert.match(request.headers.authorization, /SignedHeaders=.*host;.*x-amz-content-sha256/);
    return fetch('http://127.0.0.1:' + server.address().port + key, request);
  };
  const options = { ...opts, fetchImpl };
  assert.deepEqual(await putS3BackupObject(destination, credentials, payload, options), { state: 'uploaded', receipt });
  assert.deepEqual(await putS3BackupObject(destination, credentials, payload, options), { state: 'already-present', receipt });
  assert.deepEqual(await getVerifiedS3BackupObject(destination, credentials, receipt, options), payload);
  assert.deepEqual(operations.map(op => op.slice(0, 2)), [['PUT', key], ['PUT', key], ['GET', key]]);
  assert.equal(operations[0][2]['x-amz-content-sha256'], digest);
  assert.match(operations[0][2].authorization, /SignedHeaders=content-type;host;if-none-match;x-amz-checksum-sha256;/);
  assert.equal(objects.size, 1);
});

test('rejects same-length corrupted bytes and incomplete streams without returning any data', async () => {
  const corrupt = Buffer.from(payload);
  corrupt[0] ^= 1;
  for (const body of [corrupt, payload.subarray(0, payload.length - 1)]) {
    await assert.rejects(getVerifiedS3BackupObject(destination, credentials, receipt, {
      ...opts, fetchImpl: async () => new Response(body),
    }), /integrity verification/);
  }
  const emptyReceipt = { size: 0, sha256: createHash('sha256').update('').digest('hex') };
  assert.deepEqual(await getVerifiedS3BackupObject(destination, credentials, emptyReceipt, {
    ...opts, fetchImpl: async () => new Response(new Uint8Array()),
  }), Buffer.alloc(0));
});

test('bounds downloaded bytes even without Content-Length and cancels on overflow', async () => {
  let cancelled = 0;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.concat([payload, Buffer.from('excess')])); },
    cancel() { cancelled++; },
  });
  await assert.rejects(getVerifiedS3BackupObject(destination, credentials, receipt, {
    ...opts, fetchImpl: async () => new Response(stream),
  }), /exceeded its receipt length/);
  assert.equal(cancelled, 1);
});

test('rejects invalid receipts and oversized uploads before network, and never follows redirects', async () => {
  const noNetwork = { ...opts, fetchImpl: async () => assert.fail('No request expected') };
  await assert.rejects(putS3BackupObject(destination, credentials, new Uint8Array(NATIVE_S3_OBJECT_LIMIT + 1), noNetwork), /at most/);
  for (const bad of [{ ...receipt, size: -1 }, { ...receipt, sha256: '../unsafe' }, { ...receipt, size: NATIVE_S3_OBJECT_LIMIT + 1 }]) {
    await assert.rejects(getVerifiedS3BackupObject(destination, credentials, bad, noNetwork), /valid S3 backup receipt/);
  }
  let calls = 0;
  const redirect = { ...opts, fetchImpl: async (_, options) => {
    calls++;
    assert.equal(options.redirect, 'manual');
    return new Response(null, { status: 307, headers: { location: 'https://untrusted.invalid' } });
  } };
  await assert.rejects(putS3BackupObject(destination, credentials, payload, redirect), /conditional upload/);
  await assert.rejects(getVerifiedS3BackupObject(destination, credentials, receipt, redirect), /did not return/);
  assert.equal(calls, 2);
});
