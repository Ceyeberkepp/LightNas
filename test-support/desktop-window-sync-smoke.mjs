// Separate Electron entry point. Runs only with a disposable loopback test NAS.
import assert from 'node:assert/strict';
import { mkdir,realpath,rename,readFile,writeFile } from 'node:fs/promises';
import { isAbsolute,join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { app } from 'electron';
import { desktopPairApprovePath } from '../src/desktop-pairing-route.mjs';

import { setup,pairCall } from './desktop-nas-fixture.mjs';

async function until(check) {
  const deadline=Date.now()+6500;
  do {
    const result=await check();
    if (result) return result;
    await delay(40);
  } while (Date.now()<deadline);
  throw new Error('Timed out waiting for the desktop window.');
}

const cleanup=[];
const uploads=process.argv.includes('--test-upload-opt-in');
const firstRun=process.argv.includes('--test-first-run');
const reviewStatusPreview=process.argv.includes('--test-manual-review-status');
const fixtureDevice='desktop-gui-fixture';
void app.whenReady().then(async()=>{
  const packagedApp=process.env.LIGHTNAS_TEST_PACKAGED_DESKTOP_APP;
  if (packagedApp && !isAbsolute(packagedApp)) throw new Error('Use an absolute packaged app directory.');
  const entry=packagedApp ? pathToFileURL(join(packagedApp,'desktop','window','open-window.mjs'))
    : new URL('../desktop/window/open-window.mjs',import.meta.url);
  const {openDesktopWindow}=await import(entry.href);
  const portable=process.argv.includes('--portable-fixture');
  const f=await setup({after:cb=>cleanup.push(cb)},{portable});
  const folder=join(f.dir,'desktop-folder');
  const storageRoot=join(f.dir,'desktop-private');
  const reviewFolder=join(f.dir,'review-copy');
  await mkdir(reviewFolder,{mode:0o700});
  await mkdir(folder,{mode:0o700});
  await writeFile(join(folder,'local-only.txt'),'new local file');
  if (!firstRun) {
    process.env.LIGHTNAS_DESKTOP_ORIGIN=f.client.origin;
    process.env.LIGHTNAS_DESKTOP_SHARE=f.client.identity;
    process.env.LIGHTNAS_DESKTOP_DEVICE=fixtureDevice;
    process.env.LIGHTNAS_DESKTOP_CA=join(f.dir,'cert');
  }
  const expectedProfile={origin:f.client.origin,expectedIdentity:f.client.identity};
  let setupPrompts=0, selectedPublicCertificate=false;
  let localPrompts=0;
  const opened=[];
  let reviewPrompts=0;
  const win=await openDesktopWindow({storageRoot,pickDirectory:async()=>folder,
    previewManualReviewStatus:reviewStatusPreview,
    pickReviewDirectory:async()=>++reviewPrompts===1?null:reviewFolder,
    revealDirectory:async path=>opened.push(path),
    confirmUploads:async()=>++localPrompts>1,
    ...(firstRun?{
      pickConnectionCertificate:async()=>join(f.dir,selectedPublicCertificate?'cert':'key'),
      confirmConnection:async (profile,fingerprint)=>{
        assert.match(fingerprint,/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/);
        assert.deepEqual(profile,expectedProfile);
        return ++setupPrompts>1;
      },
    }:{}),
  });
  const read=script=>win.webContents.executeJavaScript(script);
  const click=async id=>{
    const button=`document.getElementById(${JSON.stringify(id)})`;
    await until(()=>read(`!${button}.disabled`));
    await read(`${button}.click()`);
  };
  const status=()=>read("document.querySelector('#status').textContent");
  const statusPreview=()=>read("!document.getElementById('manualReviewStatus').hidden");
  assert.equal(await statusPreview(),false);
  assert.equal(await read("document.getElementById('openFolder').disabled"),true);
  assert.ok((await read("window.lightnasDesktop.openFolder()")).error);
  if (firstRun) {
    await until(()=>read("!document.getElementById('configure').disabled"));
    await read(`document.getElementById('nasAddress').value=${JSON.stringify(expectedProfile.origin)};
      document.getElementById('nasShare').value=${JSON.stringify(expectedProfile.expectedIdentity)};
      document.getElementById('nasCertificate').checked=true;`);
    await click('configure');
    await until(async()=>(await read("document.querySelector('#notice').textContent")).includes('selected public certificate'));
    assert.equal(setupPrompts,0);
    selectedPublicCertificate=true;
    await click('configure');
    await until(()=>setupPrompts===1);
    assert.equal(await read("document.getElementById('begin').disabled"),true);
    await click('configure');
    await until(async()=>await status()==='Ready to pair with LightNAS.');
    assert.equal(await read("document.getElementById('setup').hidden"),true);
    console.log('First-run setup accepted a confirmed HTTPS connection without environment settings.');
  }
  if (uploads) {
    await until(()=>read("!document.getElementById('uploads').disabled"));
    await read("document.getElementById('uploads').click()");
    await click('begin');
    await until(()=>localPrompts===1);
    await until(()=>read("!document.getElementById('begin').disabled"));
    assert.equal(await read("document.querySelector('#request').textContent"),'');
  }
  await click('begin');
  const [renderedId,challenge]=(await until(()=>read("document.querySelector('#request').textContent")))
    .split('\n').map(s=>s.split(': ')[1]);
  if (firstRun) assert.match(renderedId,/^[a-f0-9-]{36}$/);
  else assert.equal(renderedId,fixtureDevice);
  const deviceId=renderedId;
  assert.match(challenge,/^[0-9a-f]{64}$/);
  assert.equal(localPrompts,uploads?2:0);
  const approval=await pairCall(f,desktopPairApprovePath,{shareId:'share',deviceId,challenge,allowUploads:uploads},{
    Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof',
  });
  assert.equal(approval.status,201);
  await read(`document.querySelector('#approval').value=${JSON.stringify(approval.body.id)}`);
  await click('approve');
  await click('folder');
  await until(async()=>await status()==='Folder selected. Sync is stopped.');
  const visible=await read('window.lightnasDesktop.status()');
  assert.equal(visible.value.paired,true);
  assert.equal(visible.value.uploads,uploads);
  assert.equal(Object.hasOwn(visible.value,'token'),false);
  assert.equal(JSON.stringify(visible).includes(folder),false);
  await click('openFolder');
  await until(()=>opened.length===1);
  assert.deepEqual(opened,[await realpath(folder)]);
  await assert.rejects(readFile(join(folder,'approved.txt')),{code:'ENOENT'});
  await click('start');
  await until(async()=>(await status()).startsWith('Checked.'));
  assert.equal(await readFile(join(folder,'approved.txt'),'utf8'),'sample');
  if (uploads) assert.equal(await readFile(join(f.root,'local-only.txt'),'utf8'),'new local file');
  else await assert.rejects(readFile(join(f.root,'local-only.txt')),{code:'ENOENT'});
  await click('stop');
  await until(async()=>await status()==='Folder selected. Sync is stopped.');

  await writeFile(join(folder,'approved.txt'),'local offline edit');
  await writeFile(join(f.root,'approved.txt'),'different NAS edit');
  if (uploads) await writeFile(join(f.root,'local-only.txt'),'NAS-only edit');
  await click('start');
  await until(async()=>(await status()).includes('1 with changes on both sides. Both copies kept.'));
  if (uploads) {
    assert.match(await status(),/1 with edits to existing files/);
    assert.equal(await readFile(join(folder,'local-only.txt'),'utf8'),'new local file');
    assert.equal(await readFile(join(f.root,'local-only.txt'),'utf8'),'NAS-only edit');
  }
  assert.equal(await readFile(join(folder,'approved.txt'),'utf8'),'local offline edit');
  assert.equal(await readFile(join(f.root,'approved.txt'),'utf8'),'different NAS edit');
  await click('stop');
  await until(async()=>await status()==='Folder selected. Sync is stopped.');
  assert.ok((await read("window.lightnasDesktop.review('11111111-1111-1111-1111-111111111111')")).error);
  assert.equal(reviewPrompts,0);
  await click('review');
  await until(()=>reviewPrompts===1);
  await assert.rejects(readFile(join(reviewFolder,'approved.txt')),{code:'ENOENT'});
  await click('review');
  await until(async()=>(await read("document.querySelector('#notice').textContent")).startsWith('NAS copy saved.'));
  assert.equal(await readFile(join(reviewFolder,'approved.txt'),'utf8'),'different NAS edit');
  assert.equal(await readFile(join(folder,'approved.txt'),'utf8'),'local offline edit');
  assert.equal(await readFile(join(f.root,'approved.txt'),'utf8'),'different NAS edit');
  // Save the held computer version into that same review folder. Its
  // distinct name must preserve the NAS export and both original files.
  assert.equal(await statusPreview(),false,'saving a NAS copy does not claim a computer copy');
  const computerCopy=join(reviewFolder,'Computer copy - approved.txt');
  await assert.rejects(readFile(computerCopy),{code:'ENOENT'});
  await click('reviewLocal');
  await until(async()=>(await read("document.querySelector('#notice').textContent")).startsWith('Computer copy saved.'));
  assert.equal(await readFile(computerCopy,'utf8'),'local offline edit');
  assert.equal(await readFile(join(reviewFolder,'approved.txt'),'utf8'),'different NAS edit');
  assert.equal(await readFile(join(folder,'approved.txt'),'utf8'),'local offline edit');
  assert.equal(await readFile(join(f.root,'approved.txt'),'utf8'),'different NAS edit');
  await click('reviewLocal');
  await until(async()=>(await read("document.querySelector('#notice').textContent")).includes('already has a file with this name'));
  assert.equal(await readFile(computerCopy,'utf8'),'local offline edit');
  if (reviewStatusPreview) await until(statusPreview);
  assert.equal(await statusPreview(),reviewStatusPreview);
  const reported=await read('window.lightnasDesktop.status()');
  assert.equal(reported.value.manualReviewStatus,reviewStatusPreview?'computer-copy-saved-this-session':undefined);
  console.log('Desktop manual review status '+(reviewStatusPreview?'shown after successful explicit save':'hidden by default')+'.');
  console.log('Desktop review saved both held versions separately and refused replacement.');
  console.log('Existing-file edits and conflicts: visible after sync restart, both versions preserved.');

  await f.desktopStore.revokeDeviceGrants('gus',deviceId);
  await writeFile(join(f.root,'after-revoke.txt'),'should not sync');
  await writeFile(join(folder,'after-revoke-local.txt'),'should not upload');
  await click('start');
  await until(async()=>(await status()).startsWith('Sync paused.'));
  assert.equal(await statusPreview(),false,'new run clears the status');
  await assert.rejects(readFile(join(f.root,'after-revoke-local.txt')),{code:'ENOENT'});
  await assert.rejects(readFile(join(folder,'after-revoke.txt')),{code:'ENOENT'});
  await rename(folder,join(f.dir,'moved-desktop-folder'));
  await click('openFolder');
  await until(()=>read("document.getElementById('notice').textContent"));
  assert.equal(opened.length,1);
  if (!portable) console.log('Transfer backend: Linux NAS routes and on-disk grants.');
  console.log('Open folder passed: selected directory only, missing folder rejected.');
  console.log('LightNAS Desktop window:',uploads?'opt-in new-file upload and download':'default download only','passed including revocation.');
}).then(()=>finish(0),error=>{console.error(error);return finish(1);});

async function finish(code) {
  for (const fn of cleanup.reverse()) {
    try { await fn(); } catch(error) { console.error(error);code=1; }
  }
  app.exit(code);
}
