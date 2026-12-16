import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDesktopPairingProof } from '../desktop/pairing-proof.mjs';
import { redeemDesktopPairing } from '../desktop/pairing-client.mjs';
import { runDesktopSyncPass } from '../desktop/sync-pull-pass.mjs';
import { createDesktopSyncWorker } from '../desktop/sync-worker.mjs';
import { desktopPairApprovePath } from '../src/desktop-pairing-route.mjs';
import { setup, pairCall } from '../test-support/desktop-nas-fixture.mjs';

for (const portable of (process.platform==='linux'?[false,true]:[true]))
test('existing conflicts stay visible offline and new files catch up on reconnect ('+(portable?'portable':'Linux NAS')+')',async t=>{
  const nas=await setup(t,{portable});
  const proof=createDesktopPairingProof();
  const deviceId='offline-desktop';
  const approval=await pairCall(nas,desktopPairApprovePath,{
    shareId:'share',deviceId,challenge:proof.challenge,allowUploads:true,
  },{Origin:'https://fixture.nas',Cookie:'session=fixture','X-CSRF-Token':'fixture-session-proof'});
  assert.equal(approval.status,201);
  const client=await redeemDesktopPairing({
    origin:nas.client.origin,ca:nas.client.ca,expectedIdentity:nas.client.identity,
    expectedDeviceId:deviceId,approvalId:approval.body.id,verifier:proof.verifier,allowUploads:true,
  });
  const [localRoot,stateDirectory,stagingDirectory]=['local','state','staging'].map(x=>join(nas.dir,x));
  await Promise.all([localRoot,stateDirectory,stagingDirectory].map(p=>mkdir(p,{mode:0o700})));
  const config={client,localRoot,stateDirectory,stagingDirectory,uploadEnabled:true};
  await runDesktopSyncPass(config);
  await writeFile(join(localRoot,'approved.txt'),'edited locally');
  await writeFile(join(nas.root,'approved.txt'),'edited on NAS');
  const read=(root,name)=>readFile(join(root,name),'utf8');
  const updates=[], review=[];
  let sleeps=0;
  const worker=createDesktopSyncWorker({config,idleMs:50,resumedMs:10,maxRetryMs:250,
    onUpdate:event=>{updates.push(event);if(updates.length===3)worker.stop();},
    onReview:rows=>review.push(rows.map(row=>row.path)),
    async sleep() {
      if (++sleeps===1) {
        await nas.takeOffline();
        await writeFile(join(localRoot,'from-a.txt'),'added offline');
        await writeFile(join(nas.root,'from-b.txt'),'added on NAS');
      } else {
        assert.equal(updates[1].reason,'offline');
        assert.deepEqual(updates[1].lastComplete,{pending:1,held:1,conflicts:1,existingEdits:0});
        assert.deepEqual(review,[['approved.txt']]);
        await assert.rejects(read(localRoot,'from-b.txt'),{code:'ENOENT'});
        await assert.rejects(read(nas.root,'from-a.txt'),{code:'ENOENT'});
        await nas.reconnect();
      }
    },
  });
  assert.deepEqual(await worker.start(),{status:'stopped'});
  assert.deepEqual(updates.map(event=>event.status),['checked','retrying','checked']);
  assert.equal(await read(localRoot,'from-b.txt'),'added on NAS');
  assert.equal(await read(nas.root,'from-a.txt'),'added offline');
  assert.equal(await read(localRoot,'approved.txt'),'edited locally');
  assert.equal(await read(nas.root,'approved.txt'),'edited on NAS');
});
