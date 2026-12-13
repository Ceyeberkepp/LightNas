import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const helper = fileURLToPath(new URL('../scripts/setup-lds-managed-mount.sh',import.meta.url));

test('LDS unit is unprivileged, isolated and never enabled at boot', () => {
  const body = execFileSync('bash',[helper,'--render-unit'],{encoding:'utf8'});
  assert.match(body,/^User=lightnas$/m);
  assert.match(body,/^Group=lightnas$/m);
  assert.match(body,/^EnvironmentFile=\/run\/lightnas-lds-live-request\.env$/m);
  assert.match(body,/^RuntimeDirectoryMode=0700$/m);
  assert.match(body,/^ExecStart=\/bin\/bash \/[\w./-]+\/scripts\/lds-live-mount\.sh$/m);
  assert.doesNotMatch(body,/^\[Install\]/m);
});
test('renderer refuses checkout paths that cannot safely be inserted in systemd', () => {
  const root = mkdtempSync(join(tmpdir(),'lds upgrade '));
  try {
    const scripts = join(root,'scripts');
    mkdirSync(scripts);
    const copied = join(scripts,'setup-lds-managed-mount.sh');
    copyFileSync(helper,copied);
    assert.throws(() => execFileSync('bash',[copied,'--render-unit'],{stdio:'pipe'}), /unsupported characters/);
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});
