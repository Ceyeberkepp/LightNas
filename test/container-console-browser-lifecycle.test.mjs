import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const script = await readFile(new URL('../public/container-console.js', import.meta.url), 'utf8');

function launchConsole() {
  const sockets = [], frames = new Map(), timers = new Map();
  const page = new EventTarget();
  const elements = new Map(['#title', '#status', '#terminal'].map(name => [name, Object.assign(new EventTarget(), {
    textContent: '', classList: {add() {}, remove() {}}
  })]));
  let next = 0, terminal, observer;
  class ConsoleTerminal {
    constructor() {
      terminal = this;
      this.cols = 80;
      this.rows = 24;
      this.output = [];
      this.disposed = 0;
    }
    open() {}
    loadAddon() {}
    focus() { assert.equal(this.disposed, 0); }
    onData(listener) { this.data = listener; }
    onBinary() {}
    write(data) { this.output.push(data); }
    writeln(data) { this.write(data); }
    dispose() { this.disposed += 1; }
  }
  class ConsoleSocket extends EventTarget {
    static OPEN = 1;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }
    open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
    send(data) { this.sent.push(data); }
    close() { this.deliverClose(1000); }
    deliverClose(code) { this.readyState = 3; this.dispatchEvent(Object.assign(new Event('close'), {code})); }
    message(data) { this.dispatchEvent(new MessageEvent('message', {data})); }
  }
  class ConsoleObserver {
    constructor() { observer = this; this.observed = false; }
    observe() { this.observed = true; }
    disconnect() { this.observed = false; }
  }
  vm.runInNewContext(script, {
    URLSearchParams, location: {search: '?id=test-container', protocol: 'https:', host: 'lightnas.test'},
    window: Object.assign(page, {Terminal: ConsoleTerminal, FitAddon: {FitAddon: class {fit() {}}}}),
    document: {querySelector: selector => elements.get(selector)},
    ResizeObserver: ConsoleObserver,
    WebSocket: ConsoleSocket,
    requestAnimationFrame: fn => (frames.set(++next, fn), next),
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: fn => (timers.set(++next, fn), next),
    clearTimeout: id => timers.delete(id),
  });
  const lifecycle = (name, persisted) => page.dispatchEvent(Object.assign(new Event(name), {persisted}));
  return {sockets, terminal, observer, frames, timers, lifecycle};
}

test('a cached terminal reconnects once on restore and keeps its scrollback', () => {
  const {sockets, terminal, observer, frames, lifecycle} = launchConsole();
  const first = sockets[0];
  first.open();
  first.message('original output');
  terminal.data('before');
  assert.deepEqual(first.sent, ['before']);

  lifecycle('pagehide', true);
  assert.equal(observer.observed, false);
  assert.equal(terminal.disposed, 0);
  assert.equal(first.readyState, 3);
  assert.equal(frames.size, 0);
  terminal.data('while hidden');

  lifecycle('pageshow', true);
  lifecycle('pageshow', true);
  assert.equal(sockets.length, 2);
  assert.equal(observer.observed, true);
  assert.equal(terminal.output[0], 'original output');
  assert.match(terminal.output[1], /new shell session/);
  first.message('late old output');
  first.deliverClose(1006);
  const second = sockets[1];
  second.open();
  terminal.data('after');
  assert.deepEqual(first.sent, ['before']);
  assert.deepEqual(second.sent, ['after']);
  assert.equal(terminal.output.length, 2);
});

test('leaving the page cancels pending retries and disposes an uncached terminal', () => {
  const {sockets, terminal, observer, timers, frames, lifecycle} = launchConsole();
  sockets[0].deliverClose(1006);
  assert.equal(timers.size, 1);
  lifecycle('pagehide', false);
  assert.equal(timers.size, 0);
  assert.equal(frames.size, 0);
  assert.equal(observer.observed, false);
  assert.equal(terminal.disposed, 1);
  assert.equal(sockets.length, 1);
});

test('restoring a cached terminal replaces a pending retry without duplicating connections', () => {
  const {sockets, timers, lifecycle} = launchConsole();
  sockets[0].deliverClose(1006);
  assert.equal(timers.size, 1);
  lifecycle('pagehide', true);
  assert.equal(timers.size, 0);
  lifecycle('pageshow', true);
  assert.equal(sockets.length, 2);
  assert.equal(timers.size, 0);
});
