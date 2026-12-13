import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createS3BackupCatalog } from '../src/s3-backup-catalog.mjs';
import { encodeS3BackupManifest, reconstructS3BackupFile } from '../src/s3-backup-manifest.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const points = ['09e0e740-b81c-4109-83c0-cc7ec7446ae3', '697b74d0-8018-4977-bd5a-a6a3f862dc38'];
const target = hash('fixture backup profile');
const chunk = Buffer.from('verified recovery-point file');
const receipt = { sha256: hash(chunk), size: chunk.length };
const manifest = encodeS3BackupManifest([{ path: 'files/test.txt', ...receipt, objects: [receipt] }]);
const value = { id: points[0], destinationId: target, manifest: manifest.receipt, createdAt: '2026-12-13T02:00:00.000Z' };
const fixture = async t => {
  const parent = await mkdtemp(join(tmpdir(), 'lightnas-s3-catalog-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'catalog');
  await mkdir(root, { mode: 0o700 });
  return { parent, root, catalog: createS3BackupCatalog(root) };
};

test('published recovery points persist across catalog instances and reconstruct the selected file', async t => {
  const { root, catalog } = await fixture(t);
  const created = await catalog.publish(value);
  const newer = await catalog.publish({ ...value, id: points[1], createdAt: '2026-12-13T03:00:00.000Z' });
  const reloaded = createS3BackupCatalog(root);
  assert.deepEqual(await reloaded.read(value.id), created);
  assert.deepEqual(await reloaded.list({ limit: 1 }), [newer]);
  assert.deepEqual(await reloaded.list(), [newer, created]);
  assert.deepEqual(await reconstructS3BackupFile(manifest.bytes, created.manifest, 'files/test.txt', async () => chunk), chunk);
  const mode = (await stat(join(root, value.id + '.json'))).mode;
  assert.equal(mode & 0o777, constants.S_IRUSR | constants.S_IWUSR);
});

test('parallel publication cannot replace a point or leave temporary files visible', async t => {
  const { root, catalog } = await fixture(t);
  const other = { ...value, destinationId: hash('other target') };
  const result = await Promise.allSettled([catalog.publish(value), catalog.publish(other)]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(result.find(r => r.status === 'rejected').reason.code, 'EEXIST');
  const winner = result.find(r => r.status === 'fulfilled').value;
  assert.deepEqual(await catalog.read(value.id), winner);
  assert.deepEqual(await readdir(root), [value.id + '.json']);
});

test('refuses malformed receipts, swapped records, symlinks, and non-private catalog directories', async t => {
  const { parent, root, catalog } = await fixture(t);
  await assert.rejects(catalog.publish({ ...value, id: '../not-owned' }), /invalid/i);
  await assert.rejects(catalog.publish({ ...value, manifest: { ...value.manifest, url: 'https://fixture.invalid' } }), /invalid/i);
  await assert.rejects(catalog.read(value.id), { code: 'ENOENT' });
  const path = join(root, value.id + '.json');
  const foreign = join(parent, 'foreign');
  await writeFile(foreign, 'untouched', { mode: 0o600 });
  await symlink(foreign, path);
  await assert.rejects(catalog.read(value.id), { code: 'ELOOP' });
  await assert.rejects(catalog.publish(value), { code: 'EEXIST' });
  assert.equal(await readFile(foreign, 'utf8'), 'untouched');
  await catalog.publish({ ...value, id: points[1] });
  const saved = await readFile(join(root, points[1] + '.json'));
  await writeFile(join(root, '38938c24-e780-4d5d-bdd4-969bf4ce8dc9.json'), saved, { mode: 0o600 });
  await assert.rejects(catalog.read('38938c24-e780-4d5d-bdd4-969bf4ce8dc9'), /invalid/i);
  await chmod(root, 0o750);
  await assert.rejects(catalog.list(), /directory must be private/);
});
