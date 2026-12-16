import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('the sign-in page serves branded shortcut icons without a login', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lightnas-shortcut-test-'));
  process.env.NAS_DATA_FILE = join(directory, 'state.json');
  const { createServer } = await import('../src/server.mjs');
  const server = createServer();
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const http = path => {
    assert.ok(path.startsWith('/') && !path.startsWith('//'));
    return fetch(origin + path);
  };
  const html = await (await http('/')).text();
  const apple = html.match(/rel="apple-touch-icon" sizes="180x180" href="([^"]+)"/)?.[1];
  const manifestPath = html.match(/rel="manifest" href="([^"]+)"/)?.[1];
  assert.match(html, /rel="icon" href="\/api\/branding\/favicon"/);
  const response = await http(manifestPath);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/manifest\+json/);
  const manifest = await response.json();
  assert.equal(manifest.short_name, 'LightNAS');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'browser');
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
  for (const [path, size] of [[apple, 180], ...manifest.icons.map(icon => [icon.src, parseInt(icon.sizes, 10)])]) {
    const icon = await http(path);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');
    const image = Buffer.from(await icon.arrayBuffer());
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(image.readUInt32BE(16), size);
    assert.equal(image.readUInt32BE(20), size);
  }
});
