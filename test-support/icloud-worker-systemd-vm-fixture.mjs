// Disposable Linux VM acceptance fixture. Never deploy or run this on an appliance.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {copyFile,chmod,mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {userInfo} from 'node:os';
import {createICloudPhotoImporter} from '../src/icloud-photo-import.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {probeSupervisorLoopback} from './icloud-worker-loopback-probe.mjs';

const root=await mkdtemp('/tmp/ln-icloud-vm-');
const server=createServer(socket=>socket.end());
try {
  await chmod(root,0o755);
  const probe=join(root,'icloud-worker-loopback-probe.mjs');
  await copyFile(new URL('./icloud-worker-loopback-probe.mjs',import.meta.url),probe);
  await chmod(probe,0o644);
  await once(server.listen(0,'127.0.0.1'),'listening');
  const port=server.address().port;
  assert.equal(await probeSupervisorLoopback(port),'reachable','negative control before worker');
  const {stdout}=await promisify(execFile)('sudo',['-n','systemd-run','--quiet','--wait','--pipe','--collect',
    '-p','User=nobody','-p','PrivateNetwork=yes','-p','NoNewPrivileges=yes','-p','RuntimeMaxSec=5s',
    process.execPath,probe,String(port)],{timeout:15000});
  assert.equal(stdout.trim(),'unreachable','isolated worker must not reach supervisor loopback');
  assert.equal(await probeSupervisorLoopback(port),'reachable','supervisor listener stayed live');
  console.log('PASS: disposable systemd worker cannot reach live supervisor loopback.');
  const destination=join(root,'destination'), session=join(root,'session'), unrelated=join(root,'unrelated');
  // All three fixture paths intentionally allow Unix writes by nobody. The
  // test therefore exercises mount confinement, not ordinary mode bits.
  for(const dir of [destination,session,unrelated]) { await mkdir(dir); await chmod(dir,0o777); }
  const sentinel=join(unrelated,'sentinel');
  await writeFile(sentinel,'fixture-only');
  await chmod(sentinel,0o644);
  const fixture=String.raw`
    import assert from 'node:assert/strict';
    import {readFile,writeFile} from 'node:fs/promises';
    import {join} from 'node:path';
    const [destination, session, unrelated]=process.argv.slice(1);
    assert.notEqual(process.getuid(),0);
    await writeFile(join(destination,'evidence'),'destination-only');
    await writeFile(join(session,'evidence'),'session-only');
    for (const attempt of [
      () => readFile(join(unrelated,'sentinel')),
      () => writeFile(join(unrelated,'should-not-exist'),'blocked'),
    ]) await assert.rejects(attempt(), error=>['EACCES','EPERM','ENOENT','EROFS'].includes(error.code));
    console.log('filesystem-confined');
  `;
  const {stdout:fsOutput}=await promisify(execFile)('sudo',['-n','systemd-run','--quiet','--wait','--pipe','--collect',
    '-p','User=nobody','-p','PrivateNetwork=yes','-p','NoNewPrivileges=yes','-p','RuntimeMaxSec=5s',
    '-p','ProtectSystem=strict','-p','ReadWritePaths='+destination+' '+session,'-p','InaccessiblePaths='+unrelated,
    process.execPath,'--input-type=module','-e',fixture,destination,session,unrelated],{timeout:15000});
  assert.equal(fsOutput.trim(),'filesystem-confined');
  assert.equal(await readFile(join(destination,'evidence'),'utf8'),'destination-only');
  assert.equal(await readFile(join(session,'evidence'),'utf8'),'session-only');
  assert.equal(await readFile(sentinel,'utf8'),'fixture-only');
  await assert.rejects(readFile(join(unrelated,'should-not-exist')), {code:'ENOENT'});
  console.log('PASS: disposable non-root worker writes only to destination/session and cannot read unrelated fixture.');
  const pool=join(root,'pool'), photos=join(pool,'photos'), appleSession=join(root,'apple-session');
  for(const dir of [pool,photos,appleSession]) { await mkdir(dir); await chmod(dir,0o700); }
  const syntheticProvider=join(root,'synthetic-provider');
  await writeFile(syntheticProvider, `#!/bin/sh
set -eu
test "$(id -u)" -ne 0
test "$#" -eq 10
test "$1" = --username
test "$2" = fixture@example.test
test "$3" = --directory
test "$5" = --cookie-directory
test "$7" = --size
test "$8" = original
test "$9" = --recent
test "$\{10}" = 20
test ! -r "${root}/unrelated/sentinel"
if (printf forbidden >"${root}/unrelated/should-not-exist") 2>/dev/null; then exit 77; fi
printf fixture-original >"$4/IMG_0001.JPG"
printf fixture-session >"$6/provider-marker"
`, {mode:0o700});
  const workerUser=userInfo().username;
  assert.notEqual(process.getuid(),0);
  const importer=await createICloudPhotoImporter({
    executable:syntheticProvider,account:'fixture@example.test',poolRoot:pool,destination:photos,privateSession:appleSession,
    launchConfined:async spec=>{
      assert.equal(spec.executable,syntheticProvider);
      assert.equal(spec.destination,photos);
      assert.equal(spec.privateSession,appleSession);
      await promisify(execFile)('sudo',['-n','systemd-run','--quiet','--wait','--pipe','--collect',
        '-p','User='+workerUser,'-p','PrivateNetwork=yes','-p','NoNewPrivileges=yes','-p','RuntimeMaxSec=5s',
        '-p','ProtectSystem=strict','-p','ReadWritePaths='+photos+' '+appleSession,'-p','InaccessiblePaths='+unrelated,
        spec.executable,...spec.args],{timeout:15000});
      return 0;
    },
  });
  assert.deepEqual(await importer.run('trial'),{status:'provider-finished'});
  assert.equal(await readFile(join(photos,'IMG_0001.JPG'),'utf8'),'fixture-original');
  assert.equal(await readFile(join(appleSession,'provider-marker'),'utf8'),'fixture-session');
  await assert.rejects(readFile(join(unrelated,'should-not-exist')), {code:'ENOENT'});
  console.log('PASS: real iCloud importer ran the synthetic provider in a confined worker through its broker.');
  // Verify the real unit's deadline covers children, not just the importer
  // promise. The child records that it ran, then attempts a delayed write.
  const slowProvider=join(root,'slow-provider');
  await writeFile(slowProvider,`#!/bin/sh
set -eu
/bin/sh -c 'printf inherited > "$1/child-started"; sleep 5; printf escaped > "$1/child-survived"' provider-child "$4" &
wait
`,{mode:0o700});
  const unit='ln-icloud-fixture-'+process.pid+'.service';
  const exec=promisify(execFile);
  const timed=await createICloudPhotoImporter({
    executable:slowProvider,account:'fixture@example.test',poolRoot:pool,destination:photos,privateSession:appleSession,
    launchConfined:async spec=>{
      try {
        await exec('sudo',['-n','systemd-run','--quiet','--wait','--pipe','--unit='+unit,
          '-p','User='+workerUser,'-p','PrivateNetwork=yes','-p','NoNewPrivileges=yes',
          '-p','ProtectSystem=strict','-p','ReadWritePaths='+photos+' '+appleSession,
          '-p','InaccessiblePaths='+unrelated,'-p','RuntimeMaxSec=2s','-p','TimeoutStopSec=1s',
          '-p','KillMode=control-group',spec.executable,...spec.args],{timeout:10000});
        return 0;
      } catch {
        return 1;
      }
    },
  });
  try {
    assert.deepEqual(await timed.run('trial'),{status:'needs-review'});
    assert.equal(await readFile(join(photos,'child-started'),'utf8'),'inherited');
    const {stdout:result}=await exec('systemctl',['show','--property=Result','--value',unit]);
    assert.equal(result.trim(),'timeout');
    await delay(5500);
    await assert.rejects(readFile(join(photos,'child-survived')), {code:'ENOENT'});
    console.log('PASS: real systemd timeout stopped the worker and its child before a delayed write.');
  } finally {
    await exec('sudo',['-n','systemctl','stop',unit]).catch(()=>{});
    await exec('sudo',['-n','systemctl','reset-failed',unit]).catch(()=>{});
  }
  // Independently verify an explicit user abort instead of the systemd
  // runtime deadline. Wait until the synthetic descendant really started.
  await rm(join(photos,'child-started'));
  const cancelUnit='ln-icloud-cancel-'+process.pid+'.service';
  const stop=()=>exec('sudo',['-n','systemctl','stop',cancelUnit]);
  const controller=new AbortController();
  let stopping;
  const cancelImporter=await createICloudPhotoImporter({
    executable:slowProvider,account:'fixture@example.test',poolRoot:pool,destination:photos,privateSession:appleSession,
    launchConfined:async spec=>{
      const onAbort=()=>{stopping=stop().then(()=>true,()=>false);};
      spec.signal.addEventListener('abort',onAbort,{once:true});
      try{
        await exec('sudo',['-n','systemd-run','--quiet','--wait','--pipe','--unit='+cancelUnit,
          '-p','User='+workerUser,'-p','PrivateNetwork=yes','-p','NoNewPrivileges=yes',
          '-p','ProtectSystem=strict','-p','ReadWritePaths='+photos+' '+appleSession,
          '-p','InaccessiblePaths='+unrelated,'-p','RuntimeMaxSec=10s','-p','TimeoutStopSec=1s',
          '-p','KillMode=control-group',spec.executable,...spec.args],{timeout:15000});
        return 0;
      } catch {
        return 1;
      } finally {
        spec.signal.removeEventListener('abort',onAbort);
        await stopping;
      }
    },
  });
  const trial=cancelImporter.run('trial',{signal:controller.signal});
  try {
    const marker=join(photos,'child-started');
    let started=false;
    for(let i=0;i<30;i++){
      try { started=(await readFile(marker,'utf8'))==='inherited'; } catch(e){ if(e.code!=='ENOENT') throw e; }
      if(started) break;
      await delay(100);
    }
    assert.equal(started,true,'descendant must run before cancellation');
    controller.abort();
    assert.deepEqual(await trial,{status:'stopped'});
    assert.equal(await stopping,true,'real systemd stop must complete');
    const {stdout:active}=await exec('systemctl',['show','--property=ActiveState','--value',cancelUnit]);
    assert.equal(active.trim(),'inactive');
    await delay(5500);
    await assert.rejects(readFile(join(photos,'child-survived')), {code:'ENOENT'});
    await assert.rejects(cancelImporter.run('full',{confirmedTrial:true}),/small import trial/);
    console.log('PASS: explicit cancellation stopped the real confined unit and its child without a late write.');
  } finally {
    await stop().catch(()=>{});
    await trial.catch(()=>{});
    await exec('sudo',['-n','systemctl','reset-failed',cancelUnit]).catch(()=>{});
  }
} finally {
  await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true});
}
