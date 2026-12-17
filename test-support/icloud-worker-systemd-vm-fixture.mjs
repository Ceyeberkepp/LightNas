// Disposable Linux VM acceptance fixture. Never deploy or run this on an appliance.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {copyFile,chmod,mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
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
} finally {
  await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true});
}
