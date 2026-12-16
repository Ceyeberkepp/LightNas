// Runs on the target desktop OS. Supply a trusted, unpacked Electron binary.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const binary=process.argv[2] && resolve(process.argv[2]);
if (!binary || !existsSync(binary)) throw new Error('Supply the path to the extracted Electron executable.');

const env={...process.env};
for (const key of Object.keys(env)) {
  if (key.startsWith('LIGHTNAS_DESKTOP_') ||
      ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'].includes(key)) delete env[key];
}
function run(args,options) {
  const result=spawnSync(binary,args,{env,encoding:'utf8',timeout:60_000,maxBuffer:2*1024*1024,...options});
  process.stdout.write(result.stdout??'');
  process.stderr.write(result.stderr??'');
  if (result.error) throw result.error;
  if (result.status!==0) throw new Error('Desktop check exited with '+(result.status??result.signal));
  return result.stdout;
}

const flags=['--disable-gpu',...(process.platform==='linux'?['--ozone-platform=headless']:[])];
const startup=run([...flags,
  'desktop/window/smoke.mjs']);
if (!startup.includes('LightNAS Desktop window smoke passed')) throw new Error('No verified desktop-window startup.');

run(['--test','test/desktop-sync-plan.test.mjs','test/desktop-sync-state.test.mjs',
  'test/desktop-sync-create.test.mjs','test/desktop-window.test.mjs','test/desktop-two-device.test.mjs',
  'test/desktop-offline-reconnect.test.mjs','test/desktop-pairing-vault.test.mjs'],{
  env:{...env,ELECTRON_RUN_AS_NODE:'1'},
});

// The appliance's Linux file handlers verify open descriptors through procfs.
const transfer=run([...flags,'test-support/desktop-window-sync-smoke.mjs',
  ...(process.platform==='linux'?[]:['--portable-fixture']),'--test-upload-opt-in']);
if (process.platform==='linux' && !transfer.includes('Transfer backend: Linux NAS routes and on-disk grants.')) {
  throw new Error('No verification against the Linux NAS file handlers.');
}
if (!transfer.includes('opt-in new-file upload and download passed including revocation')) {
  throw new Error('No verified desktop pairing, transfers or revocation.');
}

const setup=run([...flags,'test-support/desktop-window-sync-smoke.mjs',
  ...(process.platform==='linux'?[]:['--portable-fixture']),'--test-first-run']);
if (!setup.includes('First-run setup accepted a confirmed HTTPS connection without environment settings.') ||
    !setup.includes('default download only passed including revocation')) {
  throw new Error('No verified first-run setup and read-only transfer.');
}

// Separate app processes, real OS encryption, and no plaintext fallback.
// Restrict this to disposable GitHub-hosted profiles: Keychain/DPAPI state is
// owned by the current login beyond the lifetime of an Electron data folder.
if (['win32','darwin'].includes(process.platform) && env.CI==='true' && env.GITHUB_ACTIONS==='true') {
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {randomUUID}=await import('node:crypto');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const root=mkdtempSync(join(tmpdir(),'lightnas-native-vault-'));
  const id=randomUUID();
  try {
    for (const phase of ['save','reopen']) {
      const output=run([...flags,'test-support/desktop-native-vault-smoke.mjs'],{
        env:{...env,LIGHTNAS_TEST_VAULT_ROOT:root,LIGHTNAS_TEST_VAULT_ID:id,LIGHTNAS_TEST_VAULT_PHASE:phase},
      });
      if (!output.includes('Native protected pairing: '+phase+' passed')) throw new Error('No real OS vault result.');
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
}
