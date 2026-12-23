// Separate Electron entry point; never loaded by the app.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { app } from 'electron';
delete process.env.LIGHTNAS_DESKTOP_ORIGIN;
void (async()=>{
  const {desktopReady}=await import('./main.mjs');
  const window=await desktopReady;
  assert.equal(window.getTitle(),'LightNAS Desktop');
  const deadline=Date.now()+5000;
  let ready;
  do {
    ready=await window.webContents.executeJavaScript(`(async()=>({
      logo:document.querySelector('header img').naturalWidth>0,
      status:document.querySelector('#status').textContent,
      disabled:[...document.querySelectorAll('button')].filter(button=>button.id!=='configure').every(button=>button.disabled),
      canConfigure:!document.getElementById('setup').hidden && !document.getElementById('configure').disabled,
      requireType:typeof globalThis.require,
      bridge:await globalThis.lightnasDesktop.status(),
    }))()`);
    if (!ready.logo || ready.status.startsWith("Checking")) await delay(25);
  } while ((!ready.logo || ready.status.startsWith("Checking")) && Date.now()<deadline);
  assert.equal(ready.logo,true);
  assert.equal(ready.status,'Choose a LightNAS address to get started.');
  assert.equal(ready.disabled,true);
  assert.equal(ready.canConfigure,true);
  assert.equal(ready.requireType,'undefined');
  assert.deepEqual(ready.bridge,{value:{unconfigured:true}});
  console.log('LightNAS Desktop window smoke passed');
  app.exit(0);
})().catch(error=>{
  console.error(error);
  app.exit(1);
});
