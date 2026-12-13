import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeS3BackupDestination, probeS3BackupDestination } from '../src/s3-backup-destination.mjs';

const destination = { region: 'us-east-1', bucket: 'test-bucket.example', ownerAccountId: '123456789012', prefix: 'lightnas/appliance-1' };
const credentials = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', sessionToken: 'fixture-token' };
const now = new Date('2013-05-24T00:00:00Z');
const reply = (status, headers) => new Response(null, { status, headers });

test('normalizes only destination fields and drops untrusted endpoints or secret fields', () => {
  assert.deepEqual(normalizeS3BackupDestination({ ...destination, endpoint: 'https://elsewhere.invalid', ...credentials }), destination);
});

test('rejects malformed and non-general-purpose bucket, region and prefix values', () => {
  for (const region of ['cn-north-1', 'us-gov-east-1', 'us-east-1.evil.test', 'us-east-1\n', undefined]) {
    assert.throws(() => normalizeS3BackupDestination({ ...destination, region }), /region/);
  }
  for (const bucket of ['a', '1.2.3.4', 'demo--x-s3', 'demo.mrap', 'bucket..demo', 'bucket/other', 'bucket\n']) {
    assert.throws(() => normalizeS3BackupDestination({ ...destination, bucket }), /bucket/);
  }
  for (const prefix of ['', '/', 'backup//root', 'backup/../root', '/backup', 'backup/', 'x%2Fy', 'x\\y', 'backup/\n']) {
    assert.throws(() => normalizeS3BackupDestination({ ...destination, prefix }), /prefix/);
  }
  assert.throws(() => normalizeS3BackupDestination({ ...destination, ownerAccountId: 123456789012 }), /owner/);
});

test('sends only a signed HEAD with bucket owner and temporary token to the regional Amazon endpoint', async () => {
  let calls = 0;
  const result = await probeS3BackupDestination({ ...destination, endpoint: 'http://alternate.invalid' }, credentials, {
    now,
    fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://s3.us-east-1.amazonaws.com/test-bucket.example');
      assert.equal(options.method, 'HEAD');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.body, undefined);
      assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.headers['x-amz-expected-bucket-owner'], '123456789012');
      assert.equal(options.headers['x-amz-security-token'], 'fixture-token');
      assert.equal(options.headers['x-amz-date'], '20130524T000000Z');
      assert.match(options.headers.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-expected-bucket-owner;x-amz-security-token,/);
      // Fixed HEAD signature computed with an independent Python HMAC implementation.
      assert.match(options.headers.authorization, /Signature=a6e439795a1c080dd7b3762fbeb7e7eb88e0c54d342d11100941b439280b00f5$/);
      return reply(200, { 'x-amz-bucket-region': 'us-east-1' });
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { state: 'reachable', region: 'us-east-1' });
});

test('can sign without a session token and does not forward malformed credentials', async () => {
  const noToken = { accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey };
  assert.deepEqual(await probeS3BackupDestination(destination, noToken, {
    now,
    fetchImpl: async (_, { headers }) => {
      assert.equal(headers['x-amz-security-token'], undefined);
      assert.doesNotMatch(headers.authorization, /security-token/);
      return reply(200);
    },
  }), { state: 'reachable', region: 'us-east-1' });
  let called = false;
  await assert.rejects(probeS3BackupDestination(destination, { ...credentials, sessionToken: 'bad\nline' }, {
    now, fetchImpl: async () => { called = true; },
  }), /signing credentials/);
  assert.equal(called, false);
});

test('reports region mismatch without following the redirect', async () => {
  let calls = 0;
  const result = await probeS3BackupDestination(destination, credentials, {
    now,
    fetchImpl: async () => {
      calls++;
      return reply(301, { location: 'https://untrusted.invalid', 'x-amz-bucket-region': 'us-west-2' });
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { state: 'region-mismatch', region: 'us-west-2' });
});

test('does not confuse access denial with a missing bucket or leak credentials from transport errors', async () => {
  for (const status of [400, 403, 404]) {
    const result = await probeS3BackupDestination(destination, credentials, { now, fetchImpl: async () => reply(status) });
    assert.deepEqual(result, { state: 'access-unverified' });
  }
  const result = await probeS3BackupDestination(destination, credentials, {
    now,
    fetchImpl: async () => { throw Error(credentials.secretAccessKey); },
  });
  assert.deepEqual(result, { state: 'unreachable' });
});

test('does not reflect untrusted location or region headers', async () => {
  const result = await probeS3BackupDestination(destination, credentials, {
    now, fetchImpl: async () => reply(302, { location: 'https://untrusted.invalid', 'x-amz-bucket-region': 'untrusted.invalid' }),
  });
  assert.deepEqual(result, { state: 'unexpected-response' });
});

test('supports a self-hosted S3 service with shorter service credentials and no AWS account', async () => {
  const compatible = { bucket: 'lab-backups', region: 'lab-local-1', prefix: 'appliance/backup', endpoint: 'https://untrusted.invalid' };
  const result = await probeS3BackupDestination(compatible, { accessKeyId: 'lab-backup', secretAccessKey: 'fake-local-secret' }, {
    now,
    configuredEndpoint: 'https://objects.lab.example:9443/',
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://objects.lab.example:9443/lab-backups');
      assert.equal(options.method, 'HEAD');
      assert.equal(options.headers.host, 'objects.lab.example:9443');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers['x-amz-expected-bucket-owner'], undefined);
      assert.match(options.headers.authorization, /Credential=lab-backup\/20130524\/lab-local-1\/s3\/aws4_request,/);
      return reply(200);
    },
  });
  assert.deepEqual(result, { state: 'reachable', region: 'lab-local-1' });
});

test('rejects invalid configured endpoints and does not make an AWS ownership claim for an S3-compatible service', () => {
  const { ownerAccountId, ...compatible } = destination;
  for (const configuredEndpoint of ['http://objects.lab', 'https://user@objects.lab', 'https://objects.lab/tenant',
    'https://objects.lab/tenant/..', 'https://objects.lab#fragment', 'https://objects.lab?x=1', 'https://objects.lab\\other']) {
    assert.throws(() => normalizeS3BackupDestination(compatible, { configuredEndpoint }), /bare HTTPS origin/);
  }
  assert.throws(() => normalizeS3BackupDestination(destination, { configuredEndpoint: 'https://objects.lab' }), /owner checks are unavailable/);
  assert.throws(() => normalizeS3BackupDestination({ ...compatible, endpoint: 'https://objects.lab' }), /expected 12-digit/);
});
