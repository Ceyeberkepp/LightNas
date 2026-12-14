import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('function uploadRetryDelay('), source.indexOf('async function ensureUploadDirectories('));
function client(statuses) {
  const delays = []; const urls = [];
  class XMLHttpRequest {
    constructor() { this.listeners = {}; this.upload = { addEventListener() {} }; }
    open(method, url) { urls.push(url); }
    setRequestHeader() {}
    addEventListener(type, callback) { this.listeners[type] = callback; }
    getResponseHeader() { return '60'; }
    send() { this.status = statuses.shift(); this.responseText = '{}'; queueMicrotask(() => this.listeners.load()); }
  }
  const context = vm.createContext({ XMLHttpRequest, setTimeout: (fn, ms) => { delays.push(ms); queueMicrotask(fn); }, crypto: { randomUUID: () => 'test-session-id' } });
  vm.runInContext(functions, context);
  return { context, delays, urls };
}
test('mobile chunk retries respect the server rate-limit window and keep the same chunk identity', async () => {
  const { context, delays, urls } = client([429, 201]);
  await context.chunkUploadRequest('Photos/test.jpg', { size: 10, type: 'image/jpeg', slice: () => ({ size: 10 }) });
  assert.deepEqual(delays, [60000]); assert.equal(urls[0], urls[1]);
});
test('desktop uploads expose retry delay to the batch worker', async () => {
  const { context } = client([429]);
  await assert.rejects(context.uploadRequest('test.txt', {}), e => e.status === 429 && e.retryAfterMs === 60000);
});
test('retry delays handle dates, missing headers and non-rate-limit failures', () => {
  const { context } = client([]);
  const delay = (status, value) => context.uploadRetryDelay({ status, getResponseHeader: () => value }, 500);
  assert.equal(delay(429, null), 60000);
  assert.equal(delay(429, 'invalid'), 60000);
  assert.equal(delay(500, '60'), 500);
  const dateDelay = delay(429, new Date(Date.now() + 60000).toUTCString());
  assert.ok(dateDelay > 58000 && dateDelay <= 60000);
});

test('a silent chunk times out without replaying a possibly committed file', async () => {
  const urls = [];
  class XMLHttpRequest {
    constructor() { this.listeners = {}; this.upload = { addEventListener() {} }; }
    open(method, url) { urls.push(url); }
    setRequestHeader() {}
    addEventListener(type, callback) { this.listeners[type] = callback; }
    send() {
      assert.equal(this.timeout, 180_000);
      queueMicrotask(this.listeners.timeout);
    }
  }
  const context = vm.createContext({ XMLHttpRequest, crypto: { randomUUID: () => 'test-session-id' } });
  vm.runInContext(functions, context);
  await assert.rejects(context.chunkUploadRequest('Photos/stalled.jpg', {
    size: 10, type: 'image/jpeg', slice: () => ({ size: 10 })
  }), error => /did not confirm.*Check the destination/.test(error.message) && !error.retryable);
  assert.equal(urls.length, 1);
});

test('an 18-photo mobile batch moves past a stalled photo and reports it', async () => {
  const sent = [], toasts = [], dialogs = [], meters = [];
  const files = Array.from({length: 18}, (_, i) => ({
    name: `img-${i}.jpg`, size: 42, type: 'image/jpeg', slice: () => ({size: 42})
  }));
  class XMLHttpRequest {
    constructor() { this.listeners = {}; this.upload = { addEventListener: (_, cb) => { this.progress = cb; } }; }
    open(_, url) { this.path = new URL(url,'http://fixture.test').searchParams.get('path'); }
    setRequestHeader() {}
    addEventListener(type, callback) { this.listeners[type] = callback; }
    send() {
      assert.equal(this.timeout, 180_000);
      sent.push(this.path);
      queueMicrotask(() => {
        this.progress({lengthComputable: true, loaded: 42});
        if (this.path === 'Photos/img-10.jpg') this.listeners.timeout();
        else { this.status = 201; this.listeners.load(); }
      });
    }
  }
  const start = source.indexOf('async function uploadFilesWithProgress(');
  const end = source.indexOf('function seriesStats(', start);
  const context = vm.createContext({
    XMLHttpRequest, setTimeout, crypto: { randomUUID: () => 'test-session-id' }, state: { folder: '', view: 'files' },
    matchMedia: () => ({ matches: true }), isSystemImageFile: () => false, libraryCategoryForName: () => 'Photos',
    ensureUploadDirectories: async paths => assert.equal(paths.length, 18), bytes: String, toast: value => toasts.push(value),
    updateMobileUploadTask: patch => meters.push(patch), loadFiles: async () => {},
    window: {LightNASProgress: {open: () => ({update() {}, succeed: () => assert.fail('misreported successful batch'), fail: text => dialogs.push(text)})}}
  });
  vm.runInContext(functions + source.slice(start, end), context);
  await context.uploadFilesWithProgress(files);
  assert.deepEqual(sent, files.map(x => 'Photos/' + x.name));
  assert.deepEqual(toasts, ['17 uploaded · 1 failed']);
  assert.match(dialogs[0], /img-10\.jpg.*did not confirm/);
  assert.equal(meters.filter(patch => patch.active).some(patch => patch.percent >= 100), false);
});
