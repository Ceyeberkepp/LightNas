// Linux only. The Electron window comes from the packaged app. Its appliance
// is the normal server entry point on loopback, using disposable state.
import assert from 'node:assert/strict';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {app} from 'electron';
import {setupDesktopSampleHost} from './desktop-sample-host.mjs';

async function until(check) {
  const deadline=Date.now()+10500;
  do {const value=await check();if (value) return value;await sleep(40);} while (Date.now()<deadline);
  throw new Error('Timed out waiting for the packaged desktop.');
}
const cleanups=[];
const uploads=process.argv.includes('--test-upload-opt-in');
const result=app.whenReady().then(async()=>{
  const packagedApp=process.env.LIGHTNAS_TEST_PACKAGED_DESKTOP_APP;
  assert.ok(process.platform==='linux' && packagedApp && isAbsolute(packagedApp));
  for (const name of ['ORIGIN','SHARE','DEVICE','CA']) delete process.env['LIGHTNAS_DESKTOP_'+name];
  const {openDesktopWindow}=await import(pathToFileURL(join(packagedApp,'desktop/window/open-window.mjs')).href);
  const host=await setupDesktopSampleHost(fn=>cleanups.push(fn));
  await host.start('1',{uploads});
  const headers=await host.ownerSession();
  const catalog=await host.call('/api/desktop-sync/approved-shares',{headers});
  assert.equal(catalog.status,200);
  const [share]=JSON.parse(catalog.text).shares;
  assert.equal(share.id,'desktop-sample');
  assert.equal(share.newFileUploads===true,uploads);
  const local=join(host.dir,'local-folder');
  await mkdir(local,{mode:0o700});
  await writeFile(join(local,'local-only.txt'),'private test upload');
  let uploadPrompts=0;
  const win=await openDesktopWindow({
    confirmUploads:async()=>++uploadPrompts>1,
    storageRoot:join(host.dir,'desktop-state'),pickDirectory:async()=>local,
    pickConnectionCertificate:async()=>host.certFile,
    confirmConnection:async (profile,fingerprint)=>{
      assert.deepEqual(profile,{origin:host.origin,expectedIdentity:share.identity});
      assert.match(fingerprint,/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/);
      return true;
    },
  });
  const read=expression=>win.webContents.executeJavaScript(expression);
  const byId=id=>`document.getElementById(${JSON.stringify(id)})`;
  const setValue=(id,value)=>read(`${byId(id)}.value=${JSON.stringify(value)}`);
  const click=async id=>{await until(()=>read(`!${byId(id)}.disabled`));await read(`${byId(id)}.click()`);};
  const status=()=>read(`${byId('status')}.textContent`);
  await setValue('nasAddress',host.origin);
  await setValue('nasShare',share.identity);
  await read(`${byId('nasCertificate')}.checked=true`);
  await click('configure');
  if (uploads) {
    await click('uploads');
    await click('begin');
    await until(()=>uploadPrompts===1);
    assert.equal(await read(`${byId('request')}.textContent`),'');
  }
  await click('begin');
  const pairingRequest=await until(()=>read(`${byId('request')}.textContent`));
  assert.equal(uploadPrompts,uploads?2:0);
  assert.ok(pairingRequest.endsWith(uploads?'Mode: New files both ways':'Mode: Downloads only'));
  await click('selectRequest');
  assert.equal(await read("window.getSelection().toString()"),pairingRequest);
  const [deviceId,challenge]=pairingRequest.split('\n').map(row=>row.split(': ')[1]);
  const approval=await host.call('/api/desktop-sync/pair/approve',{headers,
    body:{shareId:share.id,deviceId,challenge,allowUploads:uploads}});
  assert.equal(approval.status,201,approval.text);
  await setValue('approval',JSON.parse(approval.text).id);
  await click('approve');
  await click('folder');
  await click('start');
  await until(async()=>(await status()).startsWith('Checked.'));
  assert.equal(await readFile(join(local,'sample.txt'),'utf8'),host.sample);
  await assert.rejects(readFile(join(local,'outside.txt')),{code:'ENOENT'});
  if (uploads) assert.equal(await readFile(join(host.root,'local-only.txt'),'utf8'),'private test upload');
  else await assert.rejects(readFile(join(host.root,'local-only.txt')),{code:'ENOENT'});
  await click('stop');
  await until(async()=>await status()==='Folder selected. Sync is stopped.');
  const devices='/api/desktop-sync/devices';
  const paired=await host.call(devices,{headers});
  assert.deepEqual(JSON.parse(paired.text).devices.map(entry=>entry.deviceId),[deviceId]);
  const removed=await host.call(devices,{headers,body:{deviceId,confirm:true}});
  assert.deepEqual(JSON.parse(removed.text),{revoked:uploads?2:1});
  await writeFile(join(host.root,'after-opt-out.txt'),'not approved');
  await writeFile(join(local,'cannot-upload.txt'),'revoked');
  await click('start');
  await until(async()=>(await status()).startsWith('Sync paused.'));
  await assert.rejects(readFile(join(local,'after-opt-out.txt')),{code:'ENOENT'});
  assert.equal(await readFile(join(local,'sample.txt'),'utf8'),host.sample);
  assert.equal(await read(`${byId('stop')}.disabled`),true);
  await assert.rejects(readFile(join(host.root,'cannot-upload.txt')),{code:'ENOENT'});
  console.log(uploads
    ? 'Packaged Desktop exchanged new files with the standard NAS and lost both permissions on revocation.'
    : 'Packaged Desktop paired with the standard NAS, copied only the sample, and lost access when the owner revoked the device.');
});
result.then(async()=>{
  for (const cleanup of cleanups.reverse()) await cleanup();
  app.exit(0);
}).catch(async error=>{
  console.error(error);
  for (const cleanup of cleanups.reverse()) await cleanup().catch(()=>{});
  app.exit(1);
});
