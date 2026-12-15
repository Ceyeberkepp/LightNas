// Disposable native CI only. Never touch a user's desktop profile or NAS.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { app, safeStorage } from 'electron';
import { fingerprintDesktopRoot } from '../desktop/sync-scan.mjs';

const {LIGHTNAS_TEST_VAULT_ROOT:root,LIGHTNAS_TEST_VAULT_ID:id,LIGHTNAS_TEST_VAULT_PHASE:phase}=process.env;
async function check() {
  assert.ok(root && isAbsolute(root) && /^lightnas-native-vault-[\w-]+$/.test(root.split(/[\\/]/).at(-1)));
  assert.match(id??'',/^[a-f0-9-]{36}$/);
  assert.ok(['save','reopen'].includes(phase));
  assert.ok(process.env.CI==='true' && process.env.GITHUB_ACTIONS==='true');
  assert.ok(['win32','darwin'].includes(process.platform));
  app.setName('LightNAS Disposable Vault QA');
  const profile=join(root,'profile'), selectedFolder=join(root,'approved-folder');
  await Promise.all([profile,selectedFolder].map(path=>mkdir(path,{recursive:true,mode:0o700})));
  app.setPath('userData',profile);
  await app.whenReady();

  const packaged=process.env.LIGHTNAS_TEST_PACKAGED_DESKTOP_APP;
  assert.ok(!packaged || isAbsolute(packaged));
  const entry=file=>packaged?pathToFileURL(join(packaged,'desktop',file)):new URL('../desktop/'+file,import.meta.url);
  const {openDesktopWindow}=await import(entry('window/open-window.mjs').href);
  const {createDesktopPairingVault}=await import(entry('pairing-vault.mjs').href);
  const storageRoot=await realpath(profile), chosen=await realpath(selectedFolder);
  const protectedDirectory=join(storageRoot,'remembered-connection');
  await mkdir(protectedDirectory,{recursive:true,mode:0o700});
  const directory=await realpath(protectedDirectory);
  const origin='https://fixture.invalid', identity='native-vault-test', deviceId='qa-'+id;
  const secret=createHash('sha256').update(id).digest('base64url');
  const token='lnsync1.'+id+'.'+secret;
  const vault=createDesktopPairingVault({directory,origin,identity,deviceId,safeStorage,discoverable:true});
  if (phase==='save') {
    assert.equal(await vault.load(),null);
    await vault.save({origin,identity,deviceId,token});
    await vault.saveFolder({path:chosen,fingerprint:await fingerprintDesktopRoot(chosen)});
    assert.ok(!(await readFile(join(directory,'desktop-pairing.sealed'))).includes(token));
  } else {
    const pairing=await vault.load();
    assert.ok(pairing?.token===token && pairing.deviceId===deviceId && pairing.origin===origin);
    // A separate process must reopen the ordinary app workspace with no
    // injected NAS address, share, certificate or prebuilt controller.
    assert.ok(!Object.keys(process.env).some(key=>key.startsWith('LIGHTNAS_DESKTOP_')));
    const win=await openDesktopWindow({storageRoot});
    const end=Date.now()+5000;
    let displayed;
    do {
      displayed=await win.webContents.executeJavaScript(
        "document.getElementById('status').textContent");
      if (displayed==='Folder selected. Sync is stopped.') break;
      await delay(40);
    } while (Date.now()<end);
    assert.equal(displayed,'Folder selected. Sync is stopped.');
    const status=await win.webContents.executeJavaScript('window.lightnasDesktop.status()');
    assert.equal(status.value?.remembered,true);
    assert.equal(status.value?.paired,true);
    assert.equal(status.value?.sync?.status,'stopped');
    assert.equal(status.value?.folderSelected,true);
    assert.ok(!JSON.stringify(status).includes(chosen));
    assert.ok(!JSON.stringify(status).includes(token));
    await vault.forget();
    assert.equal(await vault.load(),null);
  }
  console.log('Native protected pairing: '+phase+' passed');
}
void check().then(()=>app.exit(0),error=>{
  // The receipt is synthetic, but still never log token values.
  console.error('Native protected pairing failed:',error.code??error.name);
  app.exit(1);
});
