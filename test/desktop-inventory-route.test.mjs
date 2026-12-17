import { exportDesktopNasReviewCopy } from "../desktop/sync-review-copy.mjs";
import { setup,pairCall } from '../test-support/desktop-nas-fixture.mjs';
import { createDesktopAppController } from "../desktop/app-controller.mjs";
import { setTimeout as delayForApp } from "node:timers/promises";
import { redeemDesktopPairing } from '../desktop/pairing-client.mjs';
import { createDesktopPairingProof } from '../desktop/pairing-proof.mjs';
import { desktopPairApprovePath,desktopPairRedeemPath } from '../src/desktop-pairing-route.mjs';
import { createDesktopSyncWorker } from "../desktop/sync-worker.mjs";
import { uploadMissingDesktopFile } from "../desktop/nas-create.mjs";
import { desktopCreatePath } from "../src/desktop-create-route.mjs";
import { runDesktopPullPass, runDesktopSyncPass } from "../desktop/sync-pull-pass.mjs";
import { scanDesktopFolder } from "../desktop/sync-scan.mjs";
import { downloadMissingDesktopFile } from "../desktop/sync-download-create.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { mkdir, mkdtemp, realpath, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { withVerifiedNasDownload } from '../desktop/nas-download.mjs';
import { desktopDownloadPath } from '../src/desktop-download-route.mjs';
import { join } from 'node:path';
import { desktopInventoryPath } from '../src/desktop-inventory-route.mjs';
import { fetchDesktopNasInventory } from '../desktop/nas-inventory.mjs';
import { planDesktopSync } from '../desktop/sync-plan.mjs';


test('direct HTTPS returns only the enrolled share inventory with no cache',async t=>{
  const f=await setup(t);
  assert.equal((await f.call({bearer:'generic-api-key'})).status,403);
  assert.equal((await f.call({path:desktopInventoryPath+'?share=outside'})).status,400);
  assert.equal((await f.call({method:'PUT'})).status,405);
  const result=await f.call();
  assert.equal(result.status,200);
  assert.equal(result.cache,'no-store');
  assert.equal(result.body.identity,'fixture/share');
  assert.deepEqual(result.body.files.map(f=>f.path),['approved.txt']);
  f.record.revoked=true;
  assert.equal((await f.call()).status,403);
  const plain=await fetch('http://127.0.0.1:'+f.httpPort+desktopInventoryPath);
  assert.equal(plain.status,403);
  await plain.arrayBuffer();
});

test('scope changes during scan and over-budget inventories never return a subset',async t=>{
  const revoked=await setup(t,{revokeDuringScan:true});
  assert.equal((await revoked.call()).status,403);
  const limited=await setup(t,{maxBytes:2});
  const result=await limited.call();
  assert.equal(result.status,422);
  assert.equal(Object.hasOwn(result.body,'files'),false);
  await assert.rejects(fetchDesktopNasInventory(limited.client),{code:'NAS_SYNC_SCAN_LIMIT'});
});

test('desktop client feeds an authenticated TLS inventory to the planner, not an empty substitute',async t=>{
  const fixture=await setup(t);
  const remote=await fetchDesktopNasInventory(fixture.client);
  assert.equal(remote.sizes.get('approved.txt'),6);
  const empty={complete:true,files:new Map()};
  assert.equal(planDesktopSync({baseline:empty,local:empty,remote})[0].action,'download');
  await assert.rejects(fetchDesktopNasInventory({...fixture.client,identity:'another-nas/share'}),/unexpected/);
  fixture.record.revoked=true;
  await assert.rejects(fetchDesktopNasInventory(fixture.client),{status:403});
});

test('the planned file passes through the dedicated TLS download into verified staging',async t=>{
  const fixture=await setup(t);
  const remote=await fetchDesktopNasInventory(fixture.client);
  const empty={complete:true,files:new Map()};
  const [planned]=planDesktopSync({baseline:empty,local:empty,remote});
  const options={...fixture.client,file:planned.path,sha256:planned.remote,
    size:remote.sizes.get(planned.path),stagingDirectory:fixture.dir};
  const result=await withVerifiedNasDownload(options,({path})=>readFile(path,'utf8'));
  assert.equal(result,'sample');
  assert.equal(planned.remote,createHash('sha256').update('sample').digest('hex'));
  assert.equal((await fixture.call({path:desktopDownloadPath+'?path=..%2Foutside.txt'})).status,400);
  assert.equal((await fixture.call({path:desktopDownloadPath+'?path=approved.txt',bearer:'generic-api-key'})).status,403);
  fixture.record.revoked=true;
  await assert.rejects(withVerifiedNasDownload(options,()=>assert.fail('revoked access')),/authorized/);
});

test('verified HTTPS download creates a file in the visible folder without overwriting local data', async t => {
  const fixture = await setup(t);
  const localRoot = join(fixture.dir,'visible');
  await mkdir(localRoot);
  await mkdir(join(fixture.root,'Folder'));
  await writeFile(join(fixture.root,'Folder','report.txt'),'from NAS');
  const baseline = {complete:true,files:new Map()};
  const remote = await fetchDesktopNasInventory(fixture.client);
  const plan = planDesktopSync({baseline,local:await scanDesktopFolder(localRoot),remote});
  const run = (row, extra) => downloadMissingDesktopFile({
    client:fixture.client, localRoot, stagingDirectory:fixture.dir, row, size:remote.sizes.get(row.path), ...extra,
  });
  const nested = plan.find(row => row.path === 'Folder/report.txt');
  const approved = plan.find(row => row.path === 'approved.txt');
  await assert.rejects(run(nested,{stagingDirectory:localRoot}),/outside the visible/);
  await mkdir(join(localRoot,'folder'));
  assert.equal((await run(nested)).status,'destination-name-conflict');
  await rm(join(localRoot,'folder'),{recursive:true});
  assert.equal((await run(nested)).status,'copied');
  assert.equal(await readFile(join(localRoot,'Folder','report.txt'),'utf8'),'from NAS');
  assert.equal(planDesktopSync({baseline,local:await scanDesktopFolder(localRoot),remote})
    .find(row => row.path === nested.path).action,'in-sync');
  await writeFile(join(localRoot,'approved.txt'),'late local edit');
  assert.equal((await run(approved)).status,'destination-exists');
  assert.equal(await readFile(join(localRoot,'approved.txt'),'utf8'),'late local edit');
  assert.equal((await run({...approved,local:approved.remote})).status,'replacement-not-supported');
  await writeFile(join(fixture.root,'approved.txt'),'change');
  await assert.rejects(run(approved),/verified inventory/);
  assert.equal(await readFile(join(localRoot,'approved.txt'),'utf8'),'late local edit');
});

test('one pull pass persists only verified matches and a fresh pass recognizes concurrent edits', async t => {
  const fixture = await setup(t);
  const localRoot = join(fixture.dir,'visible');
  const stateDirectory = join(fixture.dir,'private-state');
  await mkdir(localRoot);
  await mkdir(stateDirectory);
  const config = {client:fixture.client,localRoot,stateDirectory,stagingDirectory:fixture.dir};
  await writeFile(join(fixture.root,'second.txt'),'pending');
  const first = await runDesktopPullPass(config);
  assert.equal(first.transfer.status,'copied');
  assert.equal(first.transfer.path,'approved.txt');
  assert.deepEqual(first.remaining.map(({path,action})=>[path,action]),[['second.txt','download']]);
  const saved = join(stateDirectory,'baseline.json');
  let record = JSON.parse(await readFile(saved,'utf8'));
  assert.deepEqual(record.files,[['approved.txt',first.transfer.sha256]]);
  await writeFile(join(localRoot,'approved.txt'),'edit on desktop');
  await writeFile(join(fixture.root,'approved.txt'),'edit on NAS');
  const second = await runDesktopPullPass(config);
  assert.equal(second.transfer.path,'second.txt');
  assert.deepEqual(second.remaining.map(({path,action})=>[path,action]),[['approved.txt','preserve-conflict']]);
  assert.equal(await readFile(join(localRoot,'approved.txt'),'utf8'),'edit on desktop');
  record = JSON.parse(await readFile(saved,'utf8'));
  assert.equal(new Map(record.files).get('approved.txt'),first.transfer.sha256);
  assert.equal(record.revision,second.revision);
  fixture.record.revoked = true;
  await assert.rejects(runDesktopPullPass(config),{status:403});
  assert.deepEqual(JSON.parse(await readFile(saved,'utf8')),record);
});

function upload(fixture,{name='new.txt',data='new bytes',bearer=fixture.writeGrant.secret,headers={},method='POST'}={}) {
  return fixture.call({path:desktopCreatePath+'?path='+encodeURIComponent(name),method,bearer,data,
    headers:{'Content-Length':Buffer.byteLength(data),'Content-Type':'application/octet-stream',
      'If-None-Match':'*','X-LightNAS-Content-SHA256':createHash('sha256').update(data).digest('hex'),...headers}});
}

test('direct HTTPS creates verified bytes on the NAS and never overwrites an existing file',async t=>{
  const f=await setup(t);
  assert.equal((await upload(f,{bearer:f.client.token})).status,403);
  assert.equal((await upload(f,{name:'folder/file'})).status,404);
  assert.equal((await upload(f,{data:'x'.repeat(21)})).status,413);
  assert.equal((await upload(f,{headers:{'X-LightNAS-Content-SHA256':'a'.repeat(64)}})).status,422);
  await assert.rejects(readFile(join(f.root,'new.txt')),{code:'ENOENT'});
  const result=await upload(f);
  assert.equal(result.status,201);
  assert.equal(result.body.size,9);
  assert.equal(await readFile(join(f.root,'new.txt'),'utf8'),'new bytes');
  assert.equal((await upload(f,{data:'other'})).status,409);
  assert.equal((await upload(f,{name:'New.txt'})).status,409);
  assert.equal(await readFile(join(f.root,'new.txt'),'utf8'),'new bytes');
  const inventory=await fetchDesktopNasInventory(f.client);
  assert.equal(inventory.files.get('new.txt'),result.body.sha256);
});

test('a create scope revoked before publication leaves no visible file',async t=>{
  const f=await setup(t,{revokeDuringCreate:true});
  assert.equal((await upload(f)).status,403);
  await assert.rejects(readFile(join(f.root,'new.txt')),{code:'ENOENT'});
});

test('desktop planner sends a verified local file to the test NAS and reconciles its next inventory', async t=>{
  const f=await setup(t);
  const localRoot=join(f.dir,'visible');
  await mkdir(localRoot);
  const source=join(localRoot,'from desktop.txt');
  await writeFile(source,'desktop data');
  const local=await scanDesktopFolder(localRoot);
  const remote=await fetchDesktopNasInventory(f.client);
  const baseline={complete:true,files:new Map()};
  const row=planDesktopSync({baseline,local,remote}).find(row=>row.action==='upload');
  const opts={client:{...f.client,createToken:f.writeGrant.secret},localRoot,stagingDirectory:f.dir,
    row,size:local.sizes.get(row.path)};
  await assert.rejects(uploadMissingDesktopFile({...opts,client:{...opts.client,ca:undefined}}));
  await assert.rejects(readFile(join(f.root,row.path)),{code:'ENOENT'});
  await writeFile(source,'changed data');
  assert.equal((await uploadMissingDesktopFile(opts)).status,'source-changed');
  await assert.rejects(readFile(join(f.root,row.path)),{code:'ENOENT'});
  await writeFile(source,'desktop data');
  const result=await uploadMissingDesktopFile(opts);
  assert.deepEqual(result,{status:'created',path:row.path,sha256:row.local,size:opts.size});
  assert.equal(await readFile(join(f.root,row.path),'utf8'),'desktop data');
  const latest=await fetchDesktopNasInventory(f.client);
  assert.equal(planDesktopSync({baseline,local,remote:latest}).find(item=>item.path===row.path).action,'in-sync');
  await assert.rejects(uploadMissingDesktopFile(opts),{status:409});
});

test('one explicitly enabled pass moves new files both ways and persists only confirmed matches',async t=>{
  const f=await setup(t);
  const localRoot=join(f.dir,'visible'),stateDirectory=join(f.dir,'private-state');
  await mkdir(localRoot);
  await mkdir(stateDirectory);
  await mkdir(join(localRoot,'A-nested'));
  await writeFile(join(localRoot,'A-nested','held.txt'),'pending');
  await writeFile(join(localRoot,'Z-local.txt'),'from desktop');
  const config={client:{...f.client,createToken:f.writeGrant.secret},localRoot,stateDirectory,stagingDirectory:f.dir};
  const first=await runDesktopSyncPass(config);
  assert.equal(first.transfers.upload,null);
  assert.equal(first.transfers.download.path,'approved.txt');
  assert.equal(first.remaining.find(row=>row.path==='Z-local.txt').held,'upload-not-enabled');
  await assert.rejects(readFile(join(f.root,'Z-local.txt')),{code:'ENOENT'});
  await writeFile(join(f.root,'incoming.txt'),'from NAS');
  const enabled={...config,uploadEnabled:true};
  const second=await runDesktopSyncPass(enabled);
  assert.equal(second.transfers.download.path,'incoming.txt');
  assert.equal(second.transfers.upload.path,'Z-local.txt');
  assert.equal(await readFile(join(f.root,'Z-local.txt'),'utf8'),'from desktop');
  assert.equal(await readFile(join(localRoot,'incoming.txt'),'utf8'),'from NAS');
  assert.deepEqual(second.remaining.map(row=>[row.path,row.held]),[['A-nested/held.txt','destination-folder-not-verified']]);
  const record=JSON.parse(await readFile(join(stateDirectory,'baseline.json'),'utf8'));
  assert.deepEqual(record.files.map(([name])=>name).sort(),['Z-local.txt','approved.txt','incoming.txt']);
  const noReplay=await runDesktopSyncPass(enabled);
  assert.deepEqual(noReplay.transfers,{download:null,upload:null});
  await writeFile(join(localRoot,'Z-local.txt'),'new desktop edit');
  const edit=await runDesktopSyncPass(enabled);
  assert.equal(edit.remaining.find(row=>row.path==='Z-local.txt').held,'replacement-not-supported');
  assert.equal(await readFile(join(f.root,'Z-local.txt'),'utf8'),'from desktop');
});

test('desktop uploads into existing NAS subfolders and never creates a missing or linked folder',async t=>{
  const f=await setup(t);
  const localRoot=join(f.dir,'visible');
  const sub=join('Photos','Trips');
  await mkdir(join(localRoot,sub),{recursive:true});
  await mkdir(join(f.root,sub),{recursive:true});
  await writeFile(join(localRoot,sub,'day.txt'),'trip notes');
  const local=await scanDesktopFolder(localRoot);
  const remote=await fetchDesktopNasInventory(f.client);
  const row=planDesktopSync({baseline:{complete:true,files:new Map()},local,remote})
    .find(row=>row.path==='Photos/Trips/day.txt');
  assert.equal(row.action,'upload');
  const options={client:{...f.client,createToken:f.writeGrant.secret},localRoot,
    stagingDirectory:f.dir,row,size:local.sizes.get(row.path)};
  assert.equal((await uploadMissingDesktopFile(options)).status,'created');
  assert.equal(await readFile(join(f.root,sub,'day.txt'),'utf8'),'trip notes');
  assert.equal((await upload(f,{name:'Photos/Trips/Day.txt'})).status,409);
  assert.equal((await upload(f,{name:'Photos/New/notes.txt'})).status,404);
  await assert.rejects(readFile(join(f.root,'Photos','New','notes.txt')),{code:'ENOENT'});
  const outside=join(f.dir,'not-a-share');
  await mkdir(outside);
  await symlink(outside,join(f.root,'linked-folder'),'dir');
  assert.equal((await upload(f,{name:'linked-folder/notes.txt'})).status,404);
  await assert.rejects(readFile(join(outside,'notes.txt')),{code:'ENOENT'});
});

test('the two-way pass uploads into a verified empty subfolder without being blocked by a missing one',async t=>{
  const f=await setup(t);
  const localRoot=join(f.dir,'visible'),stateDirectory=join(f.dir,'private-state');
  await mkdir(stateDirectory);
  await mkdir(join(localRoot,'A-missing'),{recursive:true});
  await mkdir(join(localRoot,'Z-existing','Empty'),{recursive:true});
  await mkdir(join(f.root,'Z-existing','Empty'),{recursive:true});
  await writeFile(join(localRoot,'A-missing','held.txt'),'leave local');
  await writeFile(join(localRoot,'Z-existing','Empty','send.txt'),'send this');
  const config={client:{...f.client,createToken:f.writeGrant.secret},localRoot,stateDirectory,
    stagingDirectory:f.dir,uploadEnabled:true};
  const result=await runDesktopSyncPass(config);
  assert.equal(result.transfers.upload.path,'Z-existing/Empty/send.txt');
  assert.deepEqual(result.remaining.map(row=>[row.path,row.held]),[['A-missing/held.txt','destination-folder-not-verified']]);
  assert.equal(await readFile(join(f.root,'Z-existing','Empty','send.txt'),'utf8'),'send this');
  await assert.rejects(readFile(join(f.root,'A-missing','held.txt')),{code:'ENOENT'});
});

test('explicitly started worker runs the real enrolled HTTPS sync pass and stops cleanly',async t=>{
  const f=await setup(t);
  const localRoot=join(f.dir,'visible'),stateDirectory=join(f.dir,'private-state');
  await mkdir(localRoot);
  await mkdir(stateDirectory);
  await writeFile(join(localRoot,'toward-nas.txt'),'outgoing');
  const reports=[];
  const worker=createDesktopSyncWorker({
    config:{client:{...f.client,createToken:f.writeGrant.secret},localRoot,stateDirectory,
      stagingDirectory:f.dir,uploadEnabled:true},
    onUpdate:event=>{reports.push(event);worker.stop();},
  });
  await assert.rejects(readFile(join(f.root,'toward-nas.txt')),{code:'ENOENT'});
  assert.deepEqual(await worker.start(),{status:'stopped'});
  assert.deepEqual(reports,[{status:'checked',downloaded:true,uploaded:true,pending:0,conflicts:0,existingEdits:0,held:0}]);
  assert.equal(await readFile(join(f.root,'toward-nas.txt'),'utf8'),'outgoing');
  assert.equal(await readFile(join(localRoot,'approved.txt'),'utf8'),'sample');
});


test('approved HTTPS pairing releases a one-use read grant accepted by the real inventory route',async t=>{
  const f=await setup(t);
  const proof=createDesktopPairingProof();
  const approval={shareId:'share',deviceId:'laptop',challenge:proof.challenge};
  const session={Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'};
  assert.equal((await pairCall(f,desktopPairApprovePath,approval)).status,403);
  assert.equal((await pairCall(f,desktopPairApprovePath,approval,{...session,'X-CSRF-Token':'wrong'})).status,403);
  assert.equal((await pairCall(f,desktopPairApprovePath,{...approval,accountId:'another'},session)).status,400);
  const permit=await pairCall(f,desktopPairApprovePath,approval,session);
  assert.equal(permit.status,201);
  const exchange={id:permit.body.id,verifier:proof.verifier};
  assert.equal((await pairCall(f,desktopPairRedeemPath,exchange,session)).status,403);
  const grant=await pairCall(f,desktopPairRedeemPath,exchange);
  assert.equal(grant.status,200);
  assert.equal(grant.cache,'no-store');
  assert.equal(grant.body.createToken,undefined);
  assert.equal((await pairCall(f,desktopPairRedeemPath,exchange)).status,401);
  const remote=await fetchDesktopNasInventory({...f.client,token:grant.body.token});
  assert.deepEqual([...remote.files.keys()],['approved.txt']);
  await f.desktopStore.revokeDeviceGrants('gus','laptop');
  await assert.rejects(fetchDesktopNasInventory({...f.client,token:grant.body.token}),{status:403});
});

test('the pairing adapter requires bounded JSON and respects the supplied rate limiter',async t=>{
  const f=await setup(t);
  assert.equal((await pairCall(f,desktopPairRedeemPath,{verifier:'x'.repeat(3000)})).status,413);
  const denied=await setup(t,{limitPairing:true});
  assert.equal((await pairCall(denied,desktopPairRedeemPath,{test:true})).status,429);
});

test('desktop exchanges approved proof for credentials and its worker syncs both directions',async t=>{
  const f=await setup(t);
  const proof=createDesktopPairingProof();
  const session={Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'};
  const approval={shareId:'share',deviceId:'desktop',challenge:proof.challenge,allowUploads:true};
  const approved=await pairCall(f,desktopPairApprovePath,approval,session);
  assert.equal(approved.status,201);
  const options={origin:f.client.origin,ca:f.client.ca,approvalId:approved.body.id,
    verifier:proof.verifier,expectedIdentity:'fixture/share',expectedDeviceId:'desktop',allowUploads:true};
  await assert.rejects(redeemDesktopPairing({...options,ca:undefined}));
  await assert.rejects(redeemDesktopPairing({...options,origin:f.client.origin.replace('https:','http:')}),/trusted/);
  const client=await redeemDesktopPairing(options);
  await assert.rejects(redeemDesktopPairing(options),{status:401});
  const localRoot=join(f.dir,'desktop-client'),stateDirectory=join(f.dir,'client-state');
  await mkdir(localRoot);await mkdir(stateDirectory);
  await writeFile(join(localRoot,'via-pairing.txt'),'paired upload');
  const worker=createDesktopSyncWorker({
    config:{client,localRoot,stateDirectory,stagingDirectory:f.dir,uploadEnabled:true},
    onUpdate:event=>{
      assert.deepEqual(event,{status:'checked',downloaded:true,uploaded:true,pending:0,conflicts:0,existingEdits:0,held:0});
      worker.stop();
    },
  });
  assert.deepEqual(await worker.start(),{status:'stopped'});
  assert.equal(await readFile(join(f.root,'via-pairing.txt'),'utf8'),'paired upload');
  assert.equal(await readFile(join(localRoot,'approved.txt'),'utf8'),'sample');
});

test('desktop rejects a pairing receipt bound to a different device or write scope',async t=>{
  const f=await setup(t),proof=createDesktopPairingProof();
  const session={Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'};
  const request={shareId:'share',deviceId:'desktop',challenge:proof.challenge,allowUploads:true};
  const client={origin:f.client.origin,ca:f.client.ca,verifier:proof.verifier,expectedIdentity:'fixture/share'};
  const device=await pairCall(f,desktopPairApprovePath,request,session);
  await assert.rejects(redeemDesktopPairing({...client,approvalId:device.body.id,expectedDeviceId:'another',allowUploads:true}),/invalid credentials/i);
  const write=await pairCall(f,desktopPairApprovePath,request,session);
  await assert.rejects(redeemDesktopPairing({...client,approvalId:write.body.id,expectedDeviceId:'desktop'}),/invalid credentials/i);
});

test('desktop app pairs, selects a folder and starts read-only sync only on request',async t=>{
  const f=await setup(t);
  const local=join(f.dir,'app-folder'),state=join(f.dir,'app-state'),stage=join(f.dir,'app-stage');
  await Promise.all([local,state,stage].map(path=>mkdir(path)));
  await writeFile(join(local,'local-only.txt'),'do not upload');
  let picked=null;
  const app=createDesktopAppController({
    origin:f.client.origin,ca:f.client.ca,expectedIdentity:'fixture/share',deviceId:'app-desktop',
    stateDirectory:state,stagingDirectory:stage,pickDirectory:async()=>picked,
  });
  t.after(()=>app.stop());
  await assert.rejects(app.chooseFolder(),/Pair with LightNAS/);
  assert.throws(()=>app.start(),/Pair and choose/);
  const invalid=app.beginPairing();
  assert.deepEqual(Object.keys(invalid).sort(),['allowUploads','challenge','deviceId']);
  await assert.rejects(app.completePairing('not-an-approval'),/Start a new pairing/);
  await assert.rejects(app.completePairing('not-an-approval'),/Start desktop pairing/);
  const request=app.beginPairing();
  const session={Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'};
  const approval=await pairCall(f,desktopPairApprovePath,{...request,shareId:'share'},session);
  assert.equal(approval.status,201);
  assert.deepEqual(await app.completePairing(approval.body.id),
    {paired:true,folderSelected:false,uploads:false,busy:null,sync:{status:'stopped'}});
  assert.equal((await app.chooseFolder()).folderSelected,false);
  picked=state;
  await assert.rejects(app.chooseFolder(),/outside private/);
  picked=local;
  assert.equal((await app.chooseFolder()).folderSelected,true);
  await assert.rejects(readFile(join(local,'approved.txt')),{code:'ENOENT'});
  assert.equal(app.start().sync.status,'starting');
  assert.throws(()=>app.start(),/Finish the current/);
  const deadline=Date.now()+3000;
  while (app.status().sync.status==='starting' && Date.now()<deadline) await delayForApp(15);
  assert.equal(app.status().sync.status,'checked');
  assert.equal(await readFile(join(local,'approved.txt'),'utf8'),'sample');
  await assert.rejects(readFile(join(f.root,'local-only.txt')),{code:'ENOENT'});
  assert.equal((await app.stop()).sync.status,'stopped');
});

test('review copy exports verified NAS bytes without touching originals or baseline',async t=>{
  const f=await setup(t);
  const [localRoot,stateDirectory,stagingDirectory,reviewDirectory]=
    ['local','state','staging','review'].map(part=>join(f.dir,part));
  await Promise.all([localRoot,stateDirectory,stagingDirectory,reviewDirectory].map(path=>mkdir(path)));
  const config={client:f.client,localRoot,stateDirectory,stagingDirectory};
  const file='approved.txt',name='approved (NAS copy).txt';
  await runDesktopPullPass(config);
  const baseline=join(stateDirectory,'baseline.json');
  const before=await readFile(baseline);
  await writeFile(join(localRoot,file),'desktop edit');
  await writeFile(join(f.root,file),'NAS edit');
  const expectedRemote=createHash('sha256').update('NAS edit').digest('hex');
  const request={...config,file,name,expectedRemote,reviewDirectory};
  await assert.rejects(exportDesktopNasReviewCopy({...request,reviewDirectory:localRoot}),/separate/);
  await assert.rejects(exportDesktopNasReviewCopy({...request,name:'../outside'}),/valid file version/);
  assert.deepEqual(await exportDesktopNasReviewCopy({...request,expectedRemote:'0'.repeat(64)}),{status:'version-changed'});
  await assert.rejects(readFile(join(reviewDirectory,name)),{code:'ENOENT'});
  assert.equal((await exportDesktopNasReviewCopy(request)).status,'copied');
  assert.equal(await readFile(join(reviewDirectory,name),'utf8'),'NAS edit');
  await writeFile(join(reviewDirectory,name),'my review notes');
  assert.deepEqual(await exportDesktopNasReviewCopy(request),{status:'destination-exists'});
  assert.equal(await readFile(join(reviewDirectory,name),'utf8'),'my review notes');
  assert.equal(await readFile(join(localRoot,file),'utf8'),'desktop edit');
  assert.equal(await readFile(join(f.root,file),'utf8'),'NAS edit');
  assert.deepEqual(await readFile(baseline),before);
  f.record.revoked=true;
  await assert.rejects(exportDesktopNasReviewCopy(request),{status:403});
});

test('worker pauses an over-budget share without changing local files or the saved baseline',async t=>{
  const f=await setup(t,{maxBytes:12});
  const [localRoot,stateDirectory,stagingDirectory]=['local','state','staging'].map(name=>join(f.dir,name));
  await Promise.all([localRoot,stateDirectory,stagingDirectory].map(path=>mkdir(path)));
  const config={client:f.client,localRoot,stateDirectory,stagingDirectory};
  assert.equal((await runDesktopPullPass(config)).transfer.status,'copied');
  const saved=join(stateDirectory,'baseline.json'), before=await readFile(saved);
  await writeFile(join(f.root,'large.txt'),'bigger than the limit');
  const reports=[];
  const worker=createDesktopSyncWorker({config,onUpdate:event=>reports.push(event),
    sleep:async()=>assert.fail('A limit should pause rather than retry.')});
  const expected={status:'paused',reason:'nas-inventory-limit'};
  assert.deepEqual(await worker.start(),expected);
  assert.deepEqual(reports,[expected]);
  assert.deepEqual(await readFile(saved),before);
  assert.equal(await readFile(join(localRoot,'approved.txt'),'utf8'),'sample');
  await assert.rejects(readFile(join(localRoot,'large.txt')),{code:'ENOENT'});
});

test('desktop keeps both edited versions through its review controller even when the NAS goes offline',async t=>{
 const f=await setup(t);
 const [local,state,stage,review]=['paired-local','paired-state','paired-stage','paired-review'].map(p=>join(f.dir,p));
 await Promise.all([local,state,stage,review].map(p=>mkdir(p)));
 const file='approved.txt', baselineFile=join(state,'baseline.json');
 let prompt=review;
 const app=createDesktopAppController({
   origin:f.client.origin,ca:f.client.ca,expectedIdentity:'fixture/share',deviceId:'review-desktop',
   stateDirectory:state,stagingDirectory:stage,pickDirectory:async()=>local,
   pickReviewDirectory:async name=>{assert.equal(name,file);return prompt;},
 });
 t.after(()=>app.stop());
 const session={Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'};
 const approve=await pairCall(f,desktopPairApprovePath,{...app.beginPairing(),shareId:'share'},session);
 assert.equal(approve.status,201);
 await app.completePairing(approve.body.id);
 await app.chooseFolder();
 const checked=async ()=>{
   app.start();
   const until=Date.now()+3000;
   while(app.status().sync.status==='starting' && Date.now()<until) await delayForApp(10);
   assert.equal(app.status().sync.status,'checked');
   return app.stop();
 };
 await checked();
 assert.equal(await readFile(join(local,file),'utf8'),'sample');
 await writeFile(join(local,file),'computer edited version');
 await writeFile(join(f.root,file),'NAS edited version');
 const held=await checked();
 assert.deepEqual(held.review.map(row=>row.path),[file]);
 const id=held.review[0].id;
 const before=await readFile(baselineFile);
 prompt=null;
 assert.deepEqual(await app.saveReviewCopy(id,'computer'),{status:'cancelled'});
 prompt=local;
 await assert.rejects(app.saveReviewCopy(id,'computer'),/separate/);
 prompt=review;
 assert.deepEqual(await app.saveReviewCopy(id),{status:'copied'});
 await f.takeOffline();
 try{
   assert.deepEqual(await app.saveReviewCopy(id,'computer'),{status:'copied'});
   assert.deepEqual(await app.saveReviewCopy(id,'computer'),{status:'destination-exists'});
 } finally { await f.reconnect(); }
 assert.equal(await readFile(join(review,file),'utf8'),'NAS edited version');
 assert.equal(await readFile(join(review,'Computer copy - '+file),'utf8'),'computer edited version');
 assert.equal(await readFile(join(local,file),'utf8'),'computer edited version');
 assert.equal(await readFile(join(f.root,file),'utf8'),'NAS edited version');
 assert.deepEqual(await readFile(baselineFile),before);
});
