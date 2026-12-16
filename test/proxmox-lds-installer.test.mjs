import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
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
  assert.match(wrapper,/if \[ ! -c \/dev\/fuse \]; then/);
  assert.match(wrapper,/pct shutdown "\$ctid" --timeout 60 --forceStop 0/);
  assert.doesNotMatch(wrapper,/\bpct stop "\$ctid"/);
  assert.match(installer,/kmod fuse3/);
  assert.match(installer,/systemd-detect-virt --container --quiet/);
});


test('post-install LDS report distinguishes the missing guest device from missing FUSE tools', () => {
  const start=wrapper.indexOf('report_guest_lds_fuse() {');
  const end=wrapper.indexOf('# Preserve all operator-selected flags',start);
  assert.ok(start>=0&&end>start);
  const check=wrapper.slice(start,end);
  assert.ok(wrapper.lastIndexOf('report_guest_lds_fuse')>wrapper.indexOf('LIGHTNAS_ENABLE_NESTED_RUNTIMES=1'));
  const run=(value,code=0)=>spawnSync('bash',['-c',check+`
    ctid=182
    pct() {
      [[ "$1 $2 $3 $4 $5" == "exec 182 -- sh -c" ]] || return 99
      printf '%s\n' "$RESULT"
      return "$EXIT_CODE"
    }
    report_guest_lds_fuse
  `],{encoding:'utf8',env:{...process.env,RESULT:value,EXIT_CODE:String(code)}});
  const detected=run('detected');
  assert.equal(detected.status,0);
  assert.match(detected.stdout,/Mount permission has not been tested/);
  assert.equal(detected.stderr,'');
  assert.match(run('missing-device').stderr,/fuse=1/);
  assert.match(run('missing-tools').stderr,/Repair the guest's fuse3 package/);
  assert.match(run('detected',1).stderr,/could not be verified/);
  assert.match(run('unrecognized').stderr,/could not be verified/);
});
