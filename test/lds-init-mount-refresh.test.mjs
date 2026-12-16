import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { renderLdsClusterOverview } from '../public/lds-workspace.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('async function loadLdsCluster('), app.indexOf('function poolsView()'));

function fixture({ fail = false, stale = false, mountState } = {}) {
  let initialized = false;
  let settle;
  const calls = [];
  const errors = [];
  const button = { isConnected:true };
  const form = { elements:{confirmed:{checked:true}}, querySelector:() => button };
  const mount = { isConnected:true, querySelector:() => null };
  const cluster = { isConnected:true, querySelector:() => initialized ? null : form };
  const sandbox = vm.createContext({
    $: selector => ({'#lds-refresh':button, '#lds-cluster':cluster, '#lds-live-mount':mount}[selector]),
    renderLdsClusterOverview,
    escapeHtml: String,
    toast: msg => errors.push(msg),
    async request(path, options) {
      calls.push([path, options?.method ?? 'GET']);
      if (path === '/api/lds/status') return {};
      if (path === '/api/lds/cluster') {
        if (options?.method === 'POST') {
          assert.deepEqual(JSON.parse(options.body), { confirm:true, binding:'lab-binding' });
          if (fail) throw new Error('Initialization rejected');
          initialized = true;
        }
        return { phase: initialized ? 'initialized' : 'ready-to-configure', canInitialize:!initialized, binding:'lab-binding' };
      }
      if (path === '/api/lds/mount' && stale && !initialized) return new Promise(resolve => { settle = resolve; });
      return mountState ?? { available:true, state:'unmounted', canMount:initialized };
    }
  });
  vm.runInContext(source, sandbox);
  return { cluster, mount, form, button, calls, errors,
    start:() => sandbox.loadLdsStatus({isConnected:true}),
    resolveOld:() => settle({ available:true, state:'unmounted', canMount:false }) };
}

test('successful initialization refreshes both panels without submitting a mount', async () => {
  const lds = fixture();
  await lds.start();
  assert.doesNotMatch(lds.mount.innerHTML, /Mount LDS/);
  await lds.form.onsubmit({preventDefault(){}});
  assert.match(lds.cluster.innerHTML, /Namespace initialized/);
  assert.match(lds.mount.innerHTML, /Mount LDS/);
  assert.equal(lds.calls.filter(([path]) => path === '/api/lds/mount').length, 2);
  assert.deepEqual(lds.calls.filter(([,method]) => method === 'POST'), [['/api/lds/cluster','POST']]);
});

test('late pre-initialization mount status cannot overwrite the ready state', async () => {
  const lds = fixture({stale:true});
  const first = lds.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof lds.form.onsubmit, 'function');
  await lds.form.onsubmit({preventDefault(){}});
  lds.resolveOld();
  await first;
  assert.match(lds.mount.innerHTML, /Mount LDS/);
});

test('failed initialization preserves the unmounted state and reports the error', async () => {
  const lds = fixture({fail:true});
  await lds.start();
  await lds.form.onsubmit({preventDefault(){}});
  assert.deepEqual(lds.errors, ['Initialization rejected']);
  assert.doesNotMatch(lds.mount.innerHTML, /Mount LDS/);
  assert.equal(lds.calls.filter(([path]) => path === '/api/lds/mount').length, 1);
});

test('a mounted LDS remains visible after licensing locks both actions', async () => {
  const locked = fixture({mountState:{locked:true,state:'mounted',mountPoint:'/mnt/fixture',canMount:true}});
  await locked.start();
  assert.match(locked.mount.innerHTML, /Mounted at \/mnt\/fixture/);
  assert.match(locked.mount.innerHTML, /Mount and unmount require an Enterprise license/);
  assert.doesNotMatch(locked.mount.innerHTML, /id="lds-mount-action"/);
  assert.ok(locked.calls.every(([,method]) => method === 'GET'));
  const licensed = fixture({mountState:{locked:false,state:'mounted',mountPoint:'/mnt/fixture'}});
  await licensed.start();
  assert.match(licensed.mount.innerHTML, /Unmount LDS/);
});
