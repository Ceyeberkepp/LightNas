import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const wrapper = readFileSync(new URL('../scripts/proxmox-lxc-install.sh',import.meta.url),'utf8');
const installer = readFileSync(new URL('../install.sh',import.meta.url),'utf8');
const start = wrapper.indexOf('enable_container_features() {');
const end = wrapper.indexOf('# LXC cannot load',start);
const helper = wrapper.slice(start,end);
function features(config,...keys) {
  return execFileSync('bash',['-c',helper+'\nenable_container_features "$@"','test',config,...keys],{encoding:'utf8'}).trim();
}
test('Proxmox feature generation turns on FUSE without removing unrelated flags', () => {
  assert.equal(features('nesting=1,mount=nfs;cifs,fuse=0,force_rw_sys=0','fuse'),'nesting=1,mount=nfs;cifs,fuse=1,force_rw_sys=0');
  assert.equal(features('','nesting','keyctl','mknod','fuse'),'nesting=1,keyctl=1,mknod=1,fuse=1');
  assert.equal(features('fuse=1,keyctl=1','fuse'),'fuse=1,keyctl=1');
});
test('host path checks the actual device in the selected container and avoids a forced stop', () => {
  assert.match(wrapper,/if \[\[ -c \/dev\/fuse \]\]; then\s+lds_fuse=1/);
  assert.match(wrapper,/pct exec "\$ctid" -- test -c \/dev\/fuse/);
  assert.match(wrapper,/pct shutdown "\$ctid" --timeout 60 --forceStop 0/);
  assert.doesNotMatch(wrapper,/\bpct stop "\$ctid"/);
  assert.match(installer,/kmod fuse3/);
  assert.match(installer,/systemd-detect-virt --container --quiet/);
});
