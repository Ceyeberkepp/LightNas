import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { encodeS3BackupManifest, readS3BackupManifest, reconstructS3BackupFile } from '../src/s3-backup-manifest.mjs';
import { getVerifiedS3BackupObject, putS3BackupObject } from '../src/s3-backup-destination.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const makeReceipt = bytes => ({ size: bytes.length, sha256: sha256(bytes) });
const file = (path, chunks = []) => ({ path, ...makeReceipt(Buffer.concat(chunks)), objects: chunks.map(makeReceipt) });
const first = Buffer.from('First chunk.\n');
const second = Buffer.from('Second chunk.\n');

test('puts object chunks and reconstructs the original file using separately retained manifest receipt', async () => {
  const bucket = new Map();
  const destination = { bucket: 'fixture-backups', region: 'test-1', prefix: 'lab/native' };
  const credentials = { accessKeyId: 'fixture-id', secretAccessKey: 'test-only-secret' };
  const opts = { configuredEndpoint: 'https://fixture.invalid', fetchImpl: async (url, request) => {
    if (request.method === 'PUT') {
      if (bucket.has(url)) return new Response(null, { status: 412 });
      bucket.set(url, Buffer.from(request.body));
      return new Response(null);
    }
    if (request.method === 'GET' && bucket.has(url)) return new Response(bucket.get(url));
    return new Response(null, { status: 404 });
  } };
  const objects = [];
  for (const chunk of [first, second, first]) {
    const stored = await putS3BackupObject(destination, credentials, chunk, opts);
    objects.push(stored.receipt);
  }
  const entry = { ...file('docs/notes.txt', [first, second, first]), objects };
  const { bytes, receipt } = encodeS3BackupManifest([entry, file('docs/blank.txt')]);
  const savedManifest = await putS3BackupObject(destination, credentials, bytes, opts);
  assert.deepEqual(savedManifest.receipt, receipt);
  const manifestBytes = await getVerifiedS3BackupObject(destination, credentials, receipt, opts);
  const restore = path => reconstructS3BackupFile(manifestBytes, receipt, path,
    object => getVerifiedS3BackupObject(destination, credentials, object, opts));
  assert.deepEqual(await restore('docs/notes.txt'), Buffer.concat([first, second, first]));
  assert.deepEqual(await restore('docs/blank.txt'), Buffer.alloc(0));
  assert.equal(bucket.size, 3, 'Repeated content reuses the same object');
  await assert.rejects(restore('docs/absent.txt'), /not in the selected backup/);
});

test('canonically sorts unambiguous relative paths and rejects path confusion', () => {
  const entries = [file('Zed/readme'), file('a/á.txt'), file('Zed/file')];
  const a = encodeS3BackupManifest(entries);
  const b = encodeS3BackupManifest([...entries].reverse());
  assert.deepEqual(a, b);
  assert.deepEqual(readS3BackupManifest(a.bytes, a.receipt).files.map(entry => entry.path),
    ['Zed/file', 'Zed/readme', 'a/á.txt']);
  for (const paths of [['../escape'], ['/absolute'], ['C:drive/file'], ['a\\file'], ['a//b'], ['x/..'],
    ['x/NUL.txt'], ['a/a\0b'], ['a/a\u0301.txt'], ['a/trailing.'], ['a/one', 'a/one'],
    ['a/one', 'A/two'], ['a', 'a/inside']]) {
    assert.throws(() => encodeS3BackupManifest(paths.map(path => file(path))), /manifest/);
  }
});

test('rejects corrupt, unsupported or noncanonical manifests before fetching an object', async () => {
  const saved = encodeS3BackupManifest([file('file.txt', [first])]);
  const modified = Buffer.from(saved.bytes);
  modified[5] ^= 1;
  const read = () => assert.fail('No object requests should occur');
  await assert.rejects(reconstructS3BackupFile(modified, saved.receipt, 'file.txt', read), /manifest failed integrity/);
  for (const text of ['{"version":2,"files":[]}', '{"version":1,"version":1,"files":[]}', '{"version":1,"files":[],"url":"https://fixture.invalid"}']) {
    const bytes = Buffer.from(text);
    assert.throws(() => readS3BackupManifest(bytes, makeReceipt(bytes)), /invalid or unsupported/i);
  }
  const entry = file('file.txt', [first]);
  assert.throws(() => encodeS3BackupManifest([{ ...entry, size: entry.size + 1 }]), /manifest/);
  assert.throws(() => encodeS3BackupManifest([{ ...entry, objects: [{ ...entry.objects[0], url: 'https://fixture.invalid' }] }]), /manifest/);
});

test('rejects a corrupt chunk and a valid set of chunks in the wrong order', async () => {
  const entry = file('file.txt', [first, second]);
  const valid = encodeS3BackupManifest([entry]);
  let reads = 0;
  await assert.rejects(reconstructS3BackupFile(valid.bytes, valid.receipt, entry.path, async () => {
    reads++;
    return Buffer.alloc(first.length, 120);
  }), /backup object failed integrity/);
  assert.equal(reads, 1);
  const reversed = encodeS3BackupManifest([{ ...entry, objects: [...entry.objects].reverse() }]);
  const read = object => object.sha256 === sha256(first) ? first : second;
  await assert.rejects(reconstructS3BackupFile(reversed.bytes, reversed.receipt, entry.path, read), /restored file failed integrity/);
});
