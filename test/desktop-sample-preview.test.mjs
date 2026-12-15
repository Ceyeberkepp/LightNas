import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdir,mkdtemp,rm,realpath,rename,chmod,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDesktopPairingProof} from '../desktop/pairing-proof.mjs';
import {redeemDesktopPairing} from '../desktop/pairing-client.mjs';
import {runDesktopSyncPass} from '../desktop/sync-pull-pass.mjs';
import {configureDesktopSamplePreview} from '../src/desktop-preview-config.mjs';

test('sample policy never enables without explicit HTTPS opt-in and rejects non-private folders',async t=>{
 const d=await realpath(await mkdtemp(join(tmpdir(),'ln-preview-policy-')));
 t.after(()=>rm(d,{recursive:true,force:true}));
 const env={NAS_DATA_FILE:join(d,'state.json'),LIGHTNAS_DESKTOP_SAMPLE_ORIGIN:'https://127.0.0.1:3080'};
 assert.equal(await configureDesktopSamplePreview({env,tls:true,isOwner:()=>true}),undefined);
 env.LIGHTNAS_DESKTOP_SAMPLE_PREVIEW='1';
 assert.equal(await configureDesktopSamplePreview({env,tls:false,isOwner:()=>true}),undefined);
 const base=join(d,'desktop-sample-preview');
 const root=join(base,'sample-share'),grants=join(base,'private-grants');
 for (const p of [base,root,grants]) await mkdir(p,{mode:0o700});
 await chmod(root,0o755);
 await assert.rejects(configureDesktopSamplePreview({env,tls:true,isOwner:()=>true}),/private/);
 await chmod(root,0o700);
 env.LIGHTNAS_DESKTOP_SAMPLE_NEW_FILE_UPLOADS='1';
 await assert.rejects(configureDesktopSamplePreview({env,tls:true,isOwner:()=>true}),{code:'ENOENT'});
 delete env.LIGHTNAS_DESKTOP_SAMPLE_NEW_FILE_UPLOADS;
 const policy=await configureDesktopSamplePreview({env,tls:true,isOwner:owner=>owner==='owner'});
 assert.equal((await policy.listScopes('owner')).length,1);
 assert.deepEqual(await policy.listScopes('reader'),[]);
 assert.equal(await policy.lookupScope('owner','other-share'),null);
 await rename(root,join(base,'previous'));
 await mkdir(root,{mode:0o700});
 assert.equal(await policy.lookupScope('owner','desktop-sample'),null);
});

import {setupDesktopSampleHost} from '../test-support/desktop-sample-host.mjs';

test('appliance entry point boots a read-only trial and syncs only the disposable sample', {timeout:20000}, async t=>{
 const {origin,cert,sample,call,start,stop,ownerSession}=await setupDesktopSampleHost(fn=>t.after(fn));
 await start('1');
 const browser=await ownerSession();
 const catalog=await call('/api/desktop-sync/approved-shares',{headers:browser});
 assert.equal(catalog.status,200,catalog.text);
 const shares=JSON.parse(catalog.text).shares;
 assert.equal(shares.length,1);
 assert.equal(shares[0].id,'desktop-sample');
 const {challenge,verifier}=createDesktopPairingProof();
 const approve=await call('/api/desktop-sync/pair/approve',{headers:browser,
   body:{shareId:shares[0].id,deviceId:'desktop-fixture',challenge,allowUploads:false}});
 assert.equal(approve.status,201,approve.text);
 const client=await redeemDesktopPairing({origin,ca:cert,expectedIdentity:shares[0].identity,expectedDeviceId:'desktop-fixture',
    allowUploads:false,approvalId:JSON.parse(approve.text).id,verifier});
 assert.equal(client.createToken,undefined);
 const headers={Authorization:'Bearer '+client.token};
 const inventory=await call('/api/desktop-sync/inventory',{headers});
 assert.match(inventory.text,/sample\.txt/);
 assert.doesNotMatch(inventory.text,/outside\.txt|private-grants|state\.json/);
 const download='/api/desktop-sync/download?path=sample.txt';
 assert.equal((await call(download,{headers})).text,sample);
 await stop();
 await start('0');
 assert.equal((await call(download,{headers})).status,404);
});

test('standard appliance syncs new files both ways and catches up after a service outage',
 {skip:process.platform!=='linux',timeout:20000},async t=>{
  const host=await setupDesktopSampleHost(fn=>t.after(fn));
  const {dir,root,origin,cert,call,start,stop,ownerSession}=host;
  const localRoot=join(dir,'desktop-folder'),stateDirectory=join(dir,'desktop-state'),stagingDirectory=join(dir,'desktop-stage');
  await Promise.all([localRoot,stateDirectory,stagingDirectory].map(path=>mkdir(path,{mode:0o700})));
  await start('1',{uploads:true});
  const headers=await ownerSession();
  const {shares:[share]}=JSON.parse((await call('/api/desktop-sync/approved-shares',{headers})).text);
  assert.equal(share.newFileUploads,true);
  const proof=createDesktopPairingProof();
  const deviceId='offline-test-desktop';
  const approval=await call('/api/desktop-sync/pair/approve',{headers,body:{
    shareId:share.id,deviceId,challenge:proof.challenge,allowUploads:true,
  }});
  assert.equal(approval.status,201,approval.text);
  const client=await redeemDesktopPairing({origin,ca:cert,expectedIdentity:share.identity,expectedDeviceId:deviceId,
    allowUploads:true,approvalId:JSON.parse(approval.text).id,verifier:proof.verifier});
  const config={client,localRoot,stateDirectory,stagingDirectory,uploadEnabled:true};
  await writeFile(join(localRoot,'initial.txt'),'desktop first pass');
  const first=await runDesktopSyncPass(config);
  assert.equal(first.transfers.upload?.status,'created');
  assert.equal(first.transfers.download?.status,'copied');
  assert.equal(await readFile(join(localRoot,'sample.txt'),'utf8'),host.sample);
  await stop();
  await writeFile(join(localRoot,'offline.txt'),'created while the server was offline');
  await writeFile(join(root,'nas-side.txt'),'created on the NAS');
  await assert.rejects(runDesktopSyncPass(config),{code:'ECONNREFUSED'});
  await start('1',{uploads:true});
  const recovered=await runDesktopSyncPass(config);
  assert.equal(recovered.transfers.upload?.status,'created');
  assert.equal(recovered.transfers.download?.status,'copied');
  assert.equal(await readFile(join(root,'offline.txt'),'utf8'),'created while the server was offline');
  assert.equal(await readFile(join(localRoot,'nas-side.txt'),'utf8'),'created on the NAS');
  await stop();
  await start('1');
  await writeFile(join(localRoot,'now-blocked.txt'),'uploads disabled');
  assert.notEqual((await runDesktopSyncPass(config)).transfers.upload?.status,'created');
  await assert.rejects(readFile(join(root,'now-blocked.txt')),{code:'ENOENT'});
  assert.equal(await readFile(join(root,'initial.txt'),'utf8'),'desktop first pass');
 });
