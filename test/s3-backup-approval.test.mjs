import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostS3BackupApproval, createS3BackupApproval } from '../src/s3-backup-approval.mjs';
import { createNativeS3BackupFlow } from '../public/s3-backup-ui.js';
import { createS3BackupCatalog } from '../src/s3-backup-catalog.mjs';

test('approval is session-bound, expiring, exact and consumed before concurrent submits', async () => {
  let clock = Date.parse('2026-12-13T02:00:00Z'), runs = 0, finish;
  const source = { preview: async path => ({ path, size: 5, revision: 'fixture' }),
    backupReviewed: (_job, review) => { runs++; assert.equal(review.path, 'scope/approved'); return new Promise(resolve => { finish = resolve; }); } };
  const approvals = createS3BackupApproval({ source, job: {}, destination: { bucket: 'fixture' }, now: () => clock });
  const owner = {}, other = {};
  const preview = await approvals.preview(owner, { path: 'scope/approved' });
  const input = { approvalId: preview.body.approvalId, confirmed: true };
  assert.equal((await approvals.execute(other, input)).status, 409);
  assert.equal((await approvals.execute(owner, { ...input, path: 'scope/different' })).status, 400);
  assert.equal((await approvals.execute(owner, { ...input, confirmed: false })).status, 400);
  assert.equal(runs, 0);
  const started = approvals.execute(owner, input);
  assert.equal((await approvals.execute(owner, input)).status, 409);
  finish({ id: 'fixture-point', createdAt: '2026-12-13T02:00:00.000Z' });
  assert.equal((await started).status, 201);
  assert.equal(runs, 1);
  const later = await approvals.preview(owner, { path: 'scope/approved' });
  clock += 120_000;
  assert.equal((await approvals.execute(owner, { approvalId: later.body.approvalId, confirmed: true })).status, 409);
});

test('opt-in is required and overlapping host roots are rejected', () => {
  assert.equal(createHostS3BackupApproval({ env: {} }), null);
  assert.equal(createHostS3BackupApproval({ env: {
    LIGHTNAS_S3_BACKUP_ENABLE_FILE_JOBS: '1', LIGHTNAS_S3_BACKUP_SOURCE_ROOT: '/tmp/fixture',
    LIGHTNAS_S3_BACKUP_CATALOG_ROOT: '/tmp/fixture/catalog',
  } }), null);
});

test('real LightNAS routes publish exactly the approved file to the host destination with no request override', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lightnas-s3-approval-'));
  const source = join(root, 'source'), catalog = join(root, 'catalog');
  await mkdir(source); await mkdir(catalog, { mode: 0o700 });
  await writeFile(join(source, 'sample.txt'), 'test backup');
  process.env.NAS_DATA_FILE = join(root, 'state.json');
  const s3Calls = [], objects = new Map();
  const env = {
    LIGHTNAS_S3_BACKUP_ENABLE_FILE_JOBS: '1',
    LIGHTNAS_S3_BACKUP_SOURCE_ROOT: source, LIGHTNAS_S3_BACKUP_CATALOG_ROOT: catalog,
    LIGHTNAS_S3_BACKUP_ENDPOINT: 'https://s3.fixture.invalid:9443', LIGHTNAS_S3_BACKUP_REGION: 'local',
    LIGHTNAS_S3_BACKUP_BUCKET: 'test-fixture', LIGHTNAS_S3_BACKUP_PREFIX: 'test/approved',
    LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID: 'test-id', LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY: 'not-a-real-key',
  };
  const { createServer } = await import('../src/server.mjs');
  const server = createServer({ s3Backup: { env, fetchImpl: async (url, options) => {
    assert.ok(url.startsWith('https://s3.fixture.invalid:9443/test-fixture/test/approved/objects/sha256/'));
    s3Calls.push(options.method);
    if (options.method === 'PUT') {
      if (objects.has(url)) return new Response(null, { status: 412 });
      objects.set(url, Buffer.from(options.body));
      return new Response(null);
    }
    return objects.has(url) ? new Response(objects.get(url)) : new Response(null, { status: 404 });
  } } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
    delete process.env.NAS_DATA_FILE;
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, input, cookie, origin) => fetch(base + url, { method: 'POST', body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json', 'X-LightNAS-Request': '1', ...(cookie && { Cookie: cookie }), ...(origin && { Origin: origin }) } });
  const preview = '/api/backups/s3/preview', run = '/api/backups/s3/run';
  const password = ['Fixture', 'Local', '4321'].join('');
  const setup = await post('/api/setup', { deviceName: 'test-nas', username: 'owner', password, timezone: 'UTC' });
  const owner = setup.headers.get('set-cookie').split(';')[0];
  const alternate = (await post('/api/login', { username: 'owner', password })).headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/api/users', { username: 'reader', password }, owner)).status, 201);
  const reader = (await post('/api/login', { username: 'reader', password })).headers.get('set-cookie').split(';')[0];
  const overview = async cookie => (await fetch(base + '/api/overview', { headers: { Cookie: cookie } })).json();
  assert.equal((await overview(owner)).appliance.nativeS3FileJobs, true);
  assert.equal((await overview(owner)).appliance.nativeS3Recovery, true);
  assert.equal((await overview(reader)).appliance.nativeS3FileJobs, undefined);
  assert.equal((await post(preview, { path: 'sample.txt' })).status, 401);
  assert.equal((await post(preview, { path: 'sample.txt' }, reader)).status, 403);
  assert.equal((await post(preview, { path: 'sample.txt' }, owner, 'https://elsewhere.invalid')).status, 403);
  assert.equal((await post(preview, { path: 'sample.txt', endpoint: 'https://elsewhere.invalid' }, owner)).status, 400);
  const shown = await post(preview, { path: 'sample.txt' }, owner);
  assert.equal(shown.status, 200);
  const shownText = await shown.text();
  assert.doesNotMatch(shownText, /not-a-real-key|test-id|lightnas-s3-approval|revision/);
  const selected = JSON.parse(shownText);
  assert.deepEqual(selected.destination, { endpoint: 'https://s3.fixture.invalid:9443', bucket: 'test-fixture', prefix: 'test/approved', region: 'local' });
  const approval = { approvalId: selected.approvalId, confirmed: true };
  assert.equal((await post(run, approval, alternate)).status, 409);
  assert.equal((await post(run, { ...approval, accessKeyId: 'do-not-use' }, owner)).status, 400);
  assert.deepEqual(s3Calls, []);
  let recoveryPointId, consumedApproval;
  const open = createNativeS3BackupFlow({ active: () => true, selectSource: async () => 'sample.txt',
    request: async (route, fields) => {
      if (route.endsWith('/run')) consumedApproval = fields;
      const response = await post(route, fields, owner);
      assert.equal(response.status, route.endsWith('/preview') ? 200 : 201);
      return response.json();
    },
    reviewBackup: async view => { assert.deepEqual(view.destination, selected.destination); return true; },
    showComplete: async result => { recoveryPointId = result.recoveryPointId; },
  });
  await open();
  assert.equal((await createS3BackupCatalog(catalog).list())[0].id, recoveryPointId);
  assert.deepEqual(s3Calls, ['PUT', 'GET', 'PUT', 'GET']);
  assert.equal((await post(run, consumedApproval, owner)).status, 409);
  const stale = await (await post(preview, { path: 'sample.txt' }, owner)).json();
  await writeFile(join(source, 'sample.txt'), 'changed after review');
  assert.equal((await post(run, { approvalId: stale.approvalId, confirmed: true }, owner)).status, 422);
  assert.equal(s3Calls.length, 4);
  assert.equal((await createS3BackupCatalog(catalog).list()).length, 1);
  const local = createS3BackupCatalog(catalog);
  const point = await local.read(recoveryPointId);
  const foreign = await local.publish({ destinationId: '0'.repeat(64), manifest: point.manifest });
  const recovery = '/api/backups/s3/recovery/';
  assert.equal((await post(recovery + 'list', {}, reader)).status, 403);
  assert.equal((await post(recovery + 'download', { id: point.id, path: 'sample.txt' }, reader)).status, 403);
  assert.deepEqual((await (await post(recovery + 'list', {}, owner)).json()).recoveryPoints,
    [{ id: point.id, createdAt: point.createdAt }]);
  assert.equal((await post(recovery + 'details', { id: foreign.id }, owner)).status, 422);
  assert.deepEqual(await (await post(recovery + 'details', { id: point.id }, owner)).json(),
    { id: point.id, createdAt: point.createdAt, files: [{ path: 'sample.txt', size: 11 }] });
  assert.equal((await post(recovery + 'download', { id: point.id, path: '/etc/shadow' }, owner)).status, 422);
  assert.equal((await post(recovery + 'download', { id: point.id, path: 'sample.txt', destination: '/tmp/unsafe' }, owner)).status, 400);
  const verify = { id: point.id, path: 'sample.txt' };
  assert.equal((await post(recovery + 'verify', verify, reader)).status, 403);
  assert.equal((await post(recovery + 'verify', { ...verify, target: 'other' }, owner)).status, 400);
  const beforeVerify = s3Calls.length;
  const checked = await post(recovery + 'verify', verify, owner);
  assert.equal(checked.status, 200);
  assert.equal(checked.headers.get('content-disposition'), null);
  assert.deepEqual(await checked.json(), { state: 'file-verified', ...verify, size: 11 });
  assert.deepEqual(s3Calls.slice(beforeVerify), ['GET', 'GET']);
  const download = await post(recovery + 'download', { id: point.id, path: 'sample.txt' }, owner);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('cache-control'), 'no-store');
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.match(download.headers.get('content-disposition'), /^attachment;.*filename\*=UTF-8''sample\.txt$/);
  assert.equal(await download.text(), 'test backup');
  const manifestUrl = [...objects.keys()].find(url => url.endsWith('/' + point.manifest.sha256));
  const recoveryEnv = { ...env, LIGHTNAS_S3_BACKUP_ENABLE_RECOVERY: '1' };
  delete recoveryEnv.LIGHTNAS_S3_BACKUP_ENABLE_FILE_JOBS;
  delete recoveryEnv.LIGHTNAS_S3_BACKUP_SOURCE_ROOT;
  const readOnlyMethods = [];
  const recoveryServer = createServer({s3Backup:{env:recoveryEnv,fetchImpl:async (url, options)=>{
    readOnlyMethods.push(options.method);
    if (options.method !== 'GET') return new Response(null, {status:403});
    return objects.has(url) ? new Response(objects.get(url)) : new Response(null, {status:404});
  }}});
  await new Promise(resolve=>recoveryServer.listen(0,'127.0.0.1',resolve));
  try {
    const roBase = 'http://127.0.0.1:' + recoveryServer.address().port;
    const readAs = (url, input, cookie) => fetch(roBase + url, {method:'POST',body:JSON.stringify(input),
      headers:{'Content-Type':'application/json','X-LightNAS-Request':'1',Cookie:cookie}});
    const status = async cookie => (await (await fetch(roBase + '/api/overview',{headers:{Cookie:cookie}})).json()).appliance;
    assert.equal((await status(owner)).nativeS3Recovery,true);
    assert.equal((await status(owner)).nativeS3FileJobs,undefined);
    assert.equal((await status(reader)).nativeS3Recovery,undefined);
    assert.equal((await readAs(preview,{path:'sample.txt'},owner)).status,409);
    assert.equal((await readAs(run,consumedApproval,owner)).status,409);
    assert.equal((await readAs(recovery+'list',{},reader)).status,403);
    assert.deepEqual((await (await readAs(recovery+'list',{},owner)).json()).recoveryPoints,
      [{id:point.id,createdAt:point.createdAt}]);
    const readonlyDownload = await readAs(recovery+'download',verify,owner);
    assert.equal(readonlyDownload.status,200);
    assert.equal(await readonlyDownload.text(),'test backup');
    assert.deepEqual(readOnlyMethods,['GET','GET']);
  } finally { await new Promise(resolve=>recoveryServer.close(resolve)); }

  objects.set(manifestUrl, Buffer.alloc(point.manifest.size, 65));
  assert.equal((await post(recovery + 'verify', verify, owner)).status, 422);
  const corrupt = await post(recovery + 'download', { id: point.id, path: 'sample.txt' }, owner);
  assert.equal(corrupt.status, 422);
  assert.equal(corrupt.headers.get('content-disposition'), null);
  assert.doesNotMatch(await corrupt.text(), /fixture|secret|test backup/);

});

test('staging capacity failure is reported without private paths and consumes the reviewed attempt',async()=>{
 const source={preview:async path=>({path,size:12,revision:'fixture'}),backupReviewed:async()=>{
  throw Object.assign(new Error('/private/catalog'),{code:'S3_SPOOL_CAPACITY'});
 }};
 const approval=createS3BackupApproval({source,job:{},destination:{bucket:'fixture'}});
 const session={};
 const preview=await approval.preview(session,{path:'files/backup'});
 const expected={approvalId:preview.body.approvalId,confirmed:true};
 const failed=await approval.execute(session,expected);
 assert.equal(failed.status,507);
 assert.match(failed.body.error,/staging space/);
 assert.doesNotMatch(failed.body.error,/\/private\/catalog/);
 assert.equal((await approval.execute(session,expected)).status,409);
});

test('host file jobs require canonical, separate roots and stop when a configured root is replaced', async t => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'lightnas-s3-roots-')));
  t.after(() => rm(temp, {recursive:true,force:true}));
  const source = join(temp,'data'), catalog = join(temp,'catalog'), alias = join(temp,'alias');
  await mkdir(source);
  await mkdir(catalog,{mode:0o700});
  await writeFile(join(source,'fixture.txt'),'disposable data');
  await symlink(temp,alias);
  const env = {
    LIGHTNAS_S3_BACKUP_ENABLE_FILE_JOBS:'1',
    LIGHTNAS_S3_BACKUP_SOURCE_ROOT:source, LIGHTNAS_S3_BACKUP_CATALOG_ROOT:catalog,
    LIGHTNAS_S3_BACKUP_ENDPOINT:'https://storage.fixture.invalid', LIGHTNAS_S3_BACKUP_REGION:'local',
    LIGHTNAS_S3_BACKUP_BUCKET:'test-fixture', LIGHTNAS_S3_BACKUP_PREFIX:'backup',
    LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID:'test-id', LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY:'fixture',
  };
  const calls = [];
  const fetchImpl = (...args) => { calls.push(args); throw new Error('No provider operations expected'); };
  assert.equal(createHostS3BackupApproval({env:{...env,LIGHTNAS_S3_BACKUP_CATALOG_ROOT:join(alias,'catalog')},fetchImpl}),null);
  const approvals = createHostS3BackupApproval({env,fetchImpl});
  assert.ok(approvals);
  const session = {};
  const preview = await approvals.preview(session,{path:'fixture.txt'});
  assert.equal(preview.status,200);
  await rename(catalog,join(temp,'previous-catalog'));
  await mkdir(catalog,{mode:0o700});
  assert.equal((await approvals.execute(session,{approvalId:preview.body.approvalId,confirmed:true})).status,422);
  assert.equal((await approvals.preview(session,{path:'fixture.txt'})).status,422);
  assert.deepEqual(calls,[]);
});
