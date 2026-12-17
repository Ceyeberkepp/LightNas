import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createICloudPhotoImporter } from '../src/icloud-photo-import.mjs';

async function setup(t, exit = 0) {
  const base = await mkdtemp(join(tmpdir(), 'ln-icloud-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const poolRoot = join(base, 'pool'), destination = join(poolRoot, 'Photos'), privateSession = join(base, 'session');
  await mkdir(destination, { recursive: true });
  await mkdir(privateSession, { mode: 0o700 });
  const executable = join(base, 'fixture');
  await writeFile(executable, '#!/bin/sh\nprintf "%s\\n" "$@" > args\nexit ' + exit + '\n', { mode: 0o700 });
  // Runs only the synthetic shell fixture under this test's temporary folder.
  const launchConfined = spec => new Promise((done, fail) => {
    const child = spawn(spec.executable, spec.args, {cwd:spec.privateSession,
      signal:spec.signal, timeout:spec.timeoutMs, stdio:'ignore'});
    child.on('error', fail);
    child.once('close', done);
  });
  return { executable, account: 'fixture@example.test', poolRoot, destination, privateSession, launchConfined };
}

test('fixed original-only trial and full import use the same pool directory and private session', async t => {
  const config = await setup(t);
  const importer = await createICloudPhotoImporter({...config, advancedDataProtection:true});
  const args = join(config.privateSession, 'args');
  await assert.rejects(importer.run('full'), /trial/);
  await assert.rejects(importer.run('--auto-delete'), /Choose an import/);
  assert.deepEqual(await importer.run('trial'), {status:'provider-finished'});
  const expected = ['--username', config.account, '--directory', config.destination, '--cookie-directory',
    config.privateSession, '--size', 'original', '--adp-web-access'];
  assert.deepEqual((await readFile(args, 'utf8')).trimEnd().split('\n'), [...expected, '--recent', '20']);
  await assert.rejects(importer.run('full'), /Verify the trial media/);
  assert.deepEqual(await importer.run('full', {confirmedTrial:true}), {status:'provider-finished'});
  assert.deepEqual((await readFile(args, 'utf8')).trimEnd().split('\n'), expected);
});

test('failed trial does not start a full import, and provider output is not returned', async t => {
  const config = await setup(t, 4);
  const importer = await createICloudPhotoImporter(config);
  const operation = importer.run('trial');
  await assert.rejects(importer.run('trial'), /already running/);
  assert.deepEqual(await operation, {status:'needs-review'});
  await assert.rejects(importer.run('full'), /trial/);
});

test('rejects the pool root, external or symlinked destination, and shared session', async t => {
  const config = await setup(t);
  const alias = join(config.poolRoot, 'alias');
  await symlink(config.destination, alias);
  await assert.rejects(createICloudPhotoImporter({...config, destination:config.poolRoot}), /approved pool/);
  await assert.rejects(createICloudPhotoImporter({...config, destination:config.privateSession}), /approved pool/);
  await assert.rejects(createICloudPhotoImporter({...config, destination:alias}), /without symlinks/);
  await assert.rejects(createICloudPhotoImporter({...config, privateSession:config.destination}), /private/);
});

test('cancelled run never permits a full import', async t => {
  const config = await setup(t);
  const importer = await createICloudPhotoImporter(config);
  assert.deepEqual(await importer.run('trial', { signal:AbortSignal.abort() }), {status:'stopped'});
  await assert.rejects(importer.run('full'), /trial/);
});


test('a cancelled replacement trial invalidates the previous result', async t => {
  const importer = await createICloudPhotoImporter(await setup(t));
  assert.deepEqual(await importer.run('trial'), {status:'provider-finished'});
  assert.deepEqual(await importer.run('trial', {signal:AbortSignal.abort()}), {status:'stopped'});
  await assert.rejects(importer.run('full', {confirmedTrial:true}), /trial/);
});

test('a replaced destination refuses full import before starting the provider', async t => {
  const config = await setup(t);
  const importer = await createICloudPhotoImporter(config);
  await importer.run('trial');
  const received = join(config.privateSession, 'args');
  const trialArgs = await readFile(received, 'utf8');
  await rename(config.destination, config.destination + '-original');
  await mkdir(config.destination);
  assert.deepEqual(await importer.run('full', {confirmedTrial:true}), {status:'needs-review'});
  assert.equal(await readFile(received, 'utf8'), trialArgs);
  await assert.rejects(importer.run('full', {confirmedTrial:true}), /trial/);
});

test('private Apple session permissions are rechecked before the provider starts', async t => {
  const config = await setup(t);
  const importer = await createICloudPhotoImporter(config);
  await chmod(config.privateSession, 0o755);
  assert.deepEqual(await importer.run('trial'), {status:'needs-review'});
  await assert.rejects(readFile(join(config.privateSession, 'args')), {code:'ENOENT'});
});

test('no launcher means no provider can execute', async t => {
  const {launchConfined, ...config} = await setup(t);
  await assert.rejects(createICloudPhotoImporter(config), /confined iCloud worker/);
  await assert.rejects(readFile(join(config.privateSession, 'args')), {code:'ENOENT'});
});

test('a broker refusal stays private and does not authorize a full job', async t => {
  const config = await setup(t);
  const requests = [];
  const importer = await createICloudPhotoImporter({...config, launchConfined: async spec => {
    requests.push(spec);
    throw new Error('private fixture account details');
  }});
  assert.deepEqual(await importer.run('trial'), {status:'needs-review'});
  assert.equal(requests.length, 1);
  assert.equal(requests[0].destination, config.destination);
  assert.equal(requests[0].privateSession, config.privateSession);
  assert.equal(requests[0].timeoutMs, 900000);
  assert.ok(Object.isFrozen(requests[0].args));
  await assert.rejects(importer.run('full', {confirmedTrial:true}), /trial/);
});

test('cancelling keeps the slot occupied until broker teardown', {timeout:3000}, async t => {
  const config = await setup(t);
  const abort = new AbortController();
  let notify, finish, launchSignal;
  const started = new Promise(resolve => { notify = resolve; });
  const importer = await createICloudPhotoImporter({...config, launchConfined: spec => {
    launchSignal = spec.signal;
    return new Promise(resolve => { finish = resolve; notify(); });
  }});
  const job = importer.run('trial', {signal:abort.signal});
  // Fail promptly rather than hang if the broker is never called.
  assert.equal(await Promise.race([started.then(() => true), job.then(() => false)]), true);
  try {
    assert.equal(launchSignal,abort.signal);
    abort.abort();
    await assert.rejects(importer.run('trial'), /already running/);
  } finally {
    finish(0);
  }
  assert.deepEqual(await job, {status:'stopped'});
  await assert.rejects(importer.run('full', {confirmedTrial:true}), /small import trial/);
});
