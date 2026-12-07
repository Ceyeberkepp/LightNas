import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ldsStatus, observedLdsMounts} from '../src/lds-status.mjs';

test('only LDS FUSE snapshot mounts are reported, with decoded paths and flags', () => {
  const input = [
    '34 22 0:45 / /mnt/lds\\040test ro,nosuid - fuse lds-snapshot ro',
    '35 22 0:46 / /mnt/unrelated rw - fuse other rw',
    '36 22 8:1 / /data rw - ext4 lds-snapshot rw',
    '37 22 0:47 / /mnt/other rw - fuse.lds-snapshot lds-snapshot rw'
  ].join('\n');
  assert.deepEqual(observedLdsMounts(input), [{mountPoint:'/mnt/lds test',readOnly:true},{mountPoint:'/mnt/other',readOnly:false}]);
});

test('absence and probe failure never present LDS as ready', async () => {
  const status = await ldsStatus({readMountInfo:async()=>{throw new Error('denied');},
    probeFuse:async()=>{throw Object.assign(new Error('missing'),{code:'ENOENT'});}});
  assert.equal(status.fuseDevice,'absent');
  assert.equal(status.mountInventoryAvailable,false);
  assert.equal(status.nativeWriteMount,'not-integrated');
  assert.equal(status.management,'not-configurable');
  assert.deepEqual(status.mounts,[]);
});

test('sidebar, route and protected status API are wired', async () => {
  const [html,app,server] = await Promise.all(['public/index.html','public/app.js','src/server.mjs'].map(path => readFile(new URL('../'+path,import.meta.url),'utf8')));
  assert.match(html,/href="#lds" data-view="lds"/);
  assert.match(app,/state\.view === 'lds' \? ldsView\(\)/);
  assert.match(app,/request\('\/api\/lds\/status'\)/);
  assert.match(server,/url\.pathname === '\/api\/lds\/status'\) \{\s*if \(!requirePermission\(res, permissions, 'storage.view'\)\) return;/);
});
