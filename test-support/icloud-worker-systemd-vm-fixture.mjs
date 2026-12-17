// Disposable Linux VM acceptance fixture. Never deploy or run this on an appliance.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {copyFile,chmod,mkdtemp,rm} from 'node:fs/promises';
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
} finally {
  await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true});
}
