import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeS3BackupFlow, createNativeS3RecoveryFlow, nativeS3BackupVisible, nativeS3RecoveryVisible } from '../public/s3-backup-ui.js';

const approvalId = '67ace829-28f2-48a7-ac3d-efc57e5f2229';
const pointId = 'ab1d34d0-de47-4b40-9d70-161901be9c6f';
const path = 'files/test.txt';
const destination = { endpoint: 'https://s3.fixture.invalid', bucket: 'test-bucket', prefix: 'appliance/backup', region: 'fixture-1' };
const preview = { approvalId, operation: 'native-s3.backup-file', path, destination, size: 12, expiresAt: '2026-12-13T03:30:00Z' };

function fixture({ selected = path, accept = true, response = preview, active = () => true, run = { recoveryPointId: pointId } } = {}) {
  const calls = [], reviews = [], completed = [];
  const open = createNativeS3BackupFlow({
    active, selectSource: async () => selected,
    request: async (url, data) => {
      calls.push([url, data]);
      return url.endsWith('/preview') ? response : run;
    },
    reviewBackup: async review => { reviews.push(review); return typeof accept === 'function' ? accept() : accept; },
    showComplete: async result => completed.push(result),
  });
  return { open, calls, reviews, completed };
}

test('the Backups button is shown only to administrators when enabled by the host', () => {
  assert.equal(nativeS3BackupVisible({ role: 'administrator', nativeS3FileJobs: true }), true);
  assert.equal(nativeS3BackupVisible({ role: 'administrator' }), false);
  assert.equal(nativeS3BackupVisible({ role: 'user', nativeS3FileJobs: true }), false);
  assert.equal(nativeS3BackupVisible(null), false);
});

test('shows the exact source and destination and sends only the selected path and confirmed approval', async () => {
  const f = fixture({ response: { ...preview, unrelated: 'not a form value', destination: { ...destination, secret: 'never copy' } } });
  await f.open();
  assert.deepEqual(f.reviews, [{ path, size: 12, expiresAt: preview.expiresAt, destination }]);
  assert.deepEqual(f.calls, [['/api/backups/s3/preview', { path }], ['/api/backups/s3/run', { approvalId, confirmed: true }]]);
  assert.deepEqual(f.completed, [{ recoveryPointId: pointId }]);
});

test('cancel, window changes, and malformed previews never issue a run', async () => {
  const chooseCancel = fixture({ selected: '' });
  const reviewCancel = fixture({ accept: false });
  let active = true;
  const switched = fixture({ active: () => active, accept: () => { active = false; return true; } });
  const misbound = fixture({ response: { ...preview, path: 'different' } });
  await chooseCancel.open();
  await reviewCancel.open();
  await switched.open();
  await assert.rejects(misbound.open(), /preview could not be verified/);
  assert.equal(chooseCancel.calls.length, 0);
  for (const f of [reviewCancel, switched, misbound]) {
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.completed, []);
  }
});

test('a second click during review does not rerun the flow, and failure is not shown as success', async () => {
  let finish;
  const f = fixture({ accept: () => new Promise(resolve => { finish = resolve; }), run: {} });
  const first = f.open();
  await new Promise(resolve => setImmediate(resolve));
  await f.open();
  assert.equal(f.reviews.length, 1);
  finish(true);
  await assert.rejects(first, /no verified recovery point/);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.completed, []);
});


test('recovery browser downloads only the chosen manifest file and rejects an incomplete body', async () => {
  const calls = [], saved = [];
  let select = path, incomplete = false;
  const recovery = createNativeS3RecoveryFlow({
    active: () => true, choosePoint: async () => pointId, chooseFile: async () => select,
    showEmpty: () => assert.fail('Expected a recovery point'),
    saveFile: async (blob, name) => saved.push([await blob.text(), name]),
    request: async (route, data, type) => {
      calls.push([route, data, type]);
      if (route.endsWith('/list')) return { recoveryPoints: [{ id: pointId }] };
      if (route.endsWith('/details')) return { id: pointId, files: [{ path, size: 3 }] };
      assert.equal(type, 'blob');
      return new Blob([incomplete ? 'no' : 'yes']);
    },
  });
  await recovery();
  assert.deepEqual(saved, [['yes', 'test.txt']]);
  assert.deepEqual(calls.at(-1), ['/api/backups/s3/recovery/download', { id: pointId, path }, 'blob']);
  select = undefined;
  await recovery();
  assert.match(calls.at(-1)[0], /details$/);
  select = 'other.txt';
  await assert.rejects(recovery(), /Choose a verified file/);
  select = path;
  incomplete = true;
  await assert.rejects(recovery(), /file length did not match/);
  assert.equal(saved.length, 1);
});

test('Verify only requests integrity metadata, never a download', async()=>{
 const id='a84f971b-a868-4f81-879b-43270eeda981';
 const file={path:'data/save.bin',size:7};
 const requests=[];
 let shown=null;
 const flow=createNativeS3RecoveryFlow({
  request:async(route,fields,mode)=>{
   requests.push([route,fields,mode]);
   if(route.endsWith('/list'))return {recoveryPoints:[{id}]};
   if(route.endsWith('/details'))return {id,files:[file]};
   return {state:'file-verified',id,...file};
  }, choosePoint:async()=>id,chooseFile:async()=>({path:file.path,mode:'verify'}),
  showVerified:async value=>{shown=value;},saveFile:()=>assert.fail('No browser download'),
  showEmpty:()=>assert.fail('Recovery point exists'),active:()=>true,
 });
 await flow();
 assert.deepEqual(requests.map(([route])=>route.split('/').at(-1)),['list','details','verify']);
 assert.deepEqual(requests[2].slice(1),[{id,path:file.path},undefined]);
 assert.deepEqual(shown,file);
});

test('a recovery-only appliance shows recovery without a backup action',()=>{
  const appliance={role:'administrator',nativeS3Recovery:true};
  assert.equal(nativeS3RecoveryVisible(appliance),true);
  assert.equal(nativeS3BackupVisible(appliance),false);
  assert.equal(nativeS3RecoveryVisible({...appliance,role:'viewer'}),false);
});
