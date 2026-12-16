import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const installer = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
const start = installer.indexOf('report_lds_install_readiness() {');
const end = installer.indexOf('echo "[6/6]', start);
assert.ok(start >= 0 && end > start);
// Map only the three read-only prerequisite probes to test inputs. No
// installer, system services, namespace operations or real devices are used.
const helper = installer.slice(start, end)
 .replace('! -c /dev/fuse', '$DEVICE != yes')
 .replace('! -x /usr/bin/fusermount3', '$TOOLS != yes')
 .replace('! -x /usr/local/bin/lds-mount', '$CLIENT != yes');
function report(overrides = {}) {
 return execFileSync('bash', ['-c', helper + `
systemd-detect-virt() { [[ "$CONTAINER" == yes ]]; }
systemctl() {
  [[ "$*" == 'show lightnas-lds-live.service -p LoadState --value' ]] || return 99
  printf '%s\\n' "$UNIT_STATE"
  return "$UNIT_RC"
}
report_lds_install_readiness
`], { encoding:'utf8', env: {PATH: process.env.PATH, DEVICE:'yes', TOOLS:'yes', CLIENT:'yes',
  CONTAINER:'no', UNIT_STATE:'loaded', UNIT_RC:'0', LIGHTNAS_ARCH:'amd64', lds_client_install:'ok',
  lds_unit_install:'ok', ...overrides} });
}

test('bare metal and containers report different missing device causes', () => {
 assert.match(report({DEVICE:'no'}), /running Linux kernel/);
 assert.match(report({DEVICE:'no', CONTAINER:'yes'}), /container host/);
 assert.doesNotMatch(report({DEVICE:'no'}), /Proxmox/);
});
test('native packaging, tool, client and service failures are distinct', () => {
 assert.match(report({LIGHTNAS_ARCH:'arm64'}), /not packaged for arm64/);
 assert.match(report({TOOLS:'no'}), /fusermount3 is missing/);
 assert.match(report({CLIENT:'no'}), /client was not verified/);
 assert.match(report({lds_client_install:'failed'}), /client was not verified/);
 assert.match(report({UNIT_STATE:'not-found'}), /service was not verified/);
 assert.match(report({UNIT_RC:'1'}), /service was not verified/);
 assert.match(report({lds_unit_install:'failed'}), /service was not verified/);
});
test('the installer reports detection only after its HTTPS health check', () => {
 assert.match(report(), /prerequisites detected.*mount permission was not tested/);
 const summary = installer.slice(end);
 assert.match(summary, /--cacert[\s\S]*?LightNAS installation completed[\s\S]*?\n\s+report_lds_install_readiness/);
 assert.doesNotMatch(helper,/systemctl\s+(?:start|enable|restart)|mount\s+--/);
});
