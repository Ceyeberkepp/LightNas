import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('profile and media responses apply session-aware cache policy', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lightnas-private-cache-'));
  process.env.NAS_DATA_FILE = join(root, 'state.json');
  const { createServer } = await import('../src/server.mjs');
  const server = createServer();
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = (path, options = {}) => fetch(origin + path, {
    ...options, headers: { 'X-LightNAS-Request': '1', ...options.headers }
  });
  const setup = await api('/api/setup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName: 'cache-fixture', username: 'owner', password: 'DisposableCacheFixture1', timezone: 'UTC' })
  });
  assert.equal(setup.status, 201);
  const auth = { Cookie: setup.headers.get('set-cookie').split(';')[0] };
  await setup.arrayBuffer();

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/F64AAAAASUVORK5CYII=', 'base64');
  const stored = await api('/api/profile/avatar', {
    method: 'PUT', headers: { ...auth, 'Content-Type': 'image/png' }, body: png
  });
  assert.equal(stored.status, 200);
  await stored.arrayBuffer();
  const avatar = await api('/api/profile/avatar', { headers: auth });
  assert.equal(avatar.status, 200);
  assert.match(avatar.headers.get('cache-control'), /(?:^|,\s*)no-store(?:,|$)/);
  assert.deepEqual(Buffer.from(await avatar.arrayBuffer()), png);

  const files = join(root, 'files');
  await mkdir(files, { recursive: true });
  const audio = Buffer.from('RIFF\u0024\0\0\0WAVEfmt \u0010\0\0\0\u0001\0\u0001\0\u0040\u001f\0\0\u0040\u001f\0\0\u0001\0\b\0data\0\0\0\0', 'binary');
  await writeFile(join(files, 'sample.wav'), audio);
  for (const range of ['', 'bytes=0-3']) {
    const reply = await api('/api/files/download?path=sample.wav', {
      headers: { ...auth, ...(range ? { Range: range } : {}) }
    });
    assert.equal(reply.status, range ? 206 : 200);
    assert.match(reply.headers.get('cache-control'), /^private,/);
    assert.deepEqual(reply.headers.get('vary').toLowerCase().split(/,\s*/), ['cookie', 'authorization']);
    assert.deepEqual(Buffer.from(await reply.arrayBuffer()), range ? audio.subarray(0, 4) : audio);
  }
  const shell = await fetch(origin + '/');
  assert.equal(shell.status, 200);
  assert.equal(shell.headers.get('vary'), null);
  await shell.arrayBuffer();
});
