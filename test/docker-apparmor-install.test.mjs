import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dockerRuntimeError } from '../src/docker-runtime-error.mjs';

test('profile denial is specific; unrelated permission errors keep their original diagnostic', () => {
  const unrelated = 'open /config: permission denied';
  assert.equal(dockerRuntimeError(unrelated).message, 'Docker: ' + unrelated);
  assert.equal(dockerRuntimeError('apparmor_parser: Access denied. You need policy admin privileges to manage profiles.').code,
    'DOCKER_APPARMOR_DENIED');
});

test('App Store install surfaces AppArmor denial without retrying with weaker options', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lightnas-docker-profile-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const env = {PATH:`${root}:${process.env.PATH}`, NAS_DATA_FILE:join(root,'state.json'),
    LIGHTNAS_DOCKER_ENABLED:'1', LIGHTNAS_SKIP_APP_READINESS:'1', TEST_DOCKER_LOG:join(root,'docker-args')};
  for (const [name,value] of Object.entries(env)) {
    const old = process.env[name]; process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  await writeFile(join(root,'dpkg'),'#!/bin/sh\necho amd64\n',{mode:0o755});
  await writeFile(join(root,'docker'), `#!/bin/sh
printf '%s\\n' "$*" >>"$TEST_DOCKER_LOG"
case "$1" in
  ps) ;;
  pull) echo pulled ;;
  run)
    if [ ! -f "$TEST_DOCKER_LOG.ready" ]; then
      echo 'docker: Error response from daemon: AppArmor enabled, but docker-default profile could not be loaded: apparmor_parser: Access denied.' >&2
      exit 125
    fi
    echo simulated-container-id ;;
  port) echo 0.0.0.0:8096 ;;
  *) exit 2 ;;
esac
`,{mode:0o755});
  const {installCatalogApp} = await import('../src/runtimes-next.mjs');
  await assert.rejects(installCatalogApp('jellyfin'), {code:'DOCKER_APPARMOR_DENIED',status:409,message:/host administrator/});
  const rejected = (await readFile(env.TEST_DOCKER_LOG,'utf8')).split('\n');
  assert.equal(rejected.filter(line=>line.startsWith('run ')).length,1);
  assert.equal(rejected.some(line=>line.includes('unconfined') || line.startsWith('rm ')),false);
  await writeFile(env.TEST_DOCKER_LOG+'.ready','ok');
  const ready = await installCatalogApp('jellyfin');
  assert.equal(ready.containerId,'simulated-container-id');
  assert.equal(ready.port,8096);
});
