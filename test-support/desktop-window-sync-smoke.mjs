// Separate Electron entry point. Runs only with a disposable loopback test NAS.
import assert from 'node:assert/strict';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app } from 'electron';
import { desktopPairApprovePath } from '../src/desktop-pairing-route.mjs';
import { openDesktopWindow } from '../desktop/window/open-window.mjs';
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
const deviceId='desktop-gui-fixture';
void app.whenReady().then(async()=>{
  const f=await setup({after:cb=>cleanup.push(cb)});
  const folder=join(f.dir,'desktop-folder');
  const storageRoot=join(f.dir,'desktop-private');
  await mkdir(folder,{mode:0o700});
  await writeFile(join(folder,'local-only.txt'),'leave on computer');
  process.env.LIGHTNAS_DESKTOP_ORIGIN=f.client.origin;
  process.env.LIGHTNAS_DESKTOP_SHARE=f.client.identity;
  process.env.LIGHTNAS_DESKTOP_DEVICE=deviceId;
  process.env.LIGHTNAS_DESKTOP_CA=join(f.dir,'cert');
  const win=await openDesktopWindow({storageRoot,pickDirectory:async()=>folder});
  const read=script=>win.webContents.executeJavaScript(script);
  const click=async id=>{
    const button=`document.getElementById(${JSON.stringify(id)})`;
    await until(()=>read(`!${button}.disabled`));
    await read(`${button}.click()`);
  };
  const status=()=>read("document.querySelector('#status').textContent");
  await click('begin');
  const [renderedId,challenge]=(await until(()=>read("document.querySelector('#request').textContent")))
    .split('\n').map(s=>s.split(': ')[1]);
  assert.equal(renderedId,deviceId);
  assert.match(challenge,/^[0-9a-f]{64}$/);
  const approval=await pairCall(f,desktopPairApprovePath,{shareId:'share',deviceId,challenge},{
    Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof',
  });
  assert.equal(approval.status,201);
  await read(`document.querySelector('#approval').value=${JSON.stringify(approval.body.id)}`);
  await click('approve');
  await click('folder');
  await until(async()=>await status()==='Folder selected. Sync is stopped.');
  const visible=await read('window.lightnasDesktop.status()');
  assert.equal(visible.value.paired,true);
  assert.equal(visible.value.uploads,false);
  assert.equal(Object.hasOwn(visible.value,'token'),false);
  assert.equal(JSON.stringify(visible).includes(folder),false);
  await assert.rejects(readFile(join(folder,'approved.txt')),{code:'ENOENT'});
  await click('start');
  await until(async()=>(await status()).startsWith('Checked.'));
  assert.equal(await readFile(join(folder,'approved.txt'),'utf8'),'sample');
  await assert.rejects(readFile(join(f.root,'local-only.txt')),{code:'ENOENT'});
  await click('stop');
  await until(async()=>await status()==='Folder selected. Sync is stopped.');

  await f.desktopStore.revokeDeviceGrants('gus',deviceId);
  await writeFile(join(f.root,'after-revoke.txt'),'should not sync');
  await click('start');
  await until(async()=>(await status()).startsWith('Sync paused.'));
  await assert.rejects(readFile(join(folder,'after-revoke.txt')),{code:'ENOENT'});
  console.log('LightNAS Desktop window paired, synced a file, stopped, and respected NAS revocation.');
}).then(()=>finish(0),error=>{console.error(error);return finish(1);});

async function finish(code) {
  for (const fn of cleanup.reverse()) {
    try { await fn(); } catch(error) { console.error(error);code=1; }
  }
  app.exit(code);
}
