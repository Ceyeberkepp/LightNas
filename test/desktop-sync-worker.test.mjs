import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktopSyncWorker } from '../desktop/sync-worker.mjs';

test('one worker runs one pass at a time, makes progress, and stops',async()=>{
  let calls=0,inFlight=0;
  const updates=[],delays=[];
  const worker=createDesktopSyncWorker({
    config:{client:{token:'not reported'}},idleMs:100,resumedMs:20,maxRetryMs:500,
    runPass:async config=>{
      assert.equal(++inFlight,1);
      assert.equal(config.uploadEnabled,false);
      await Promise.resolve();
      inFlight--;
      return ++calls===1
        ? {transfers:{download:{status:'copied'},upload:null},remaining:[{action:'download',local:null}]}
        : {transfers:{download:null,upload:null},remaining:[{action:'preserve-conflict'},{action:'download',local:'hash'},{action:'upload',held:'replacement-not-supported'}]};
    },
    onUpdate:event=>{updates.push(event);if (updates.length===2) worker.stop();},
    sleep:async ms=>delays.push(ms),
  });
  const first=worker.start();
  assert.equal(worker.start(),first);
  assert.deepEqual(await first,{status:'stopped'});
  assert.equal(calls,2);
  assert.deepEqual(delays,[20]);
  assert.deepEqual(updates,[{status:'checked',downloaded:true,uploaded:false,pending:1,conflicts:0,existingEdits:0,held:0},
    {status:'checked',downloaded:false,uploaded:false,pending:3,conflicts:1,existingEdits:2,held:3}]);
});

test('temporary failures back off without exposing credentials and revoked access pauses',async()=>{
  let calls=0;
  const updates=[],delays=[];
  const worker=createDesktopSyncWorker({
    config:{client:{token:'private'}},idleMs:100,resumedMs:20,maxRetryMs:250,
    runPass:async()=>{
      if (++calls===5) throw Object.assign(new Error('private'),{status:403});
      throw new Error('private');
    },
    onUpdate:event=>updates.push(event),
    sleep:async ms=>delays.push(ms),
  });
  assert.deepEqual(await worker.start(),{status:'paused',reason:'authorization-required'});
  assert.deepEqual(delays,[100,200,250,250]);
  assert.ok(!JSON.stringify(updates).includes('private'));
  assert.equal(updates.at(-1).status,'paused');
});

test('stopping aborts an in-flight pass without starting another one',async()=>{
  let entered;
  const enteredPass=new Promise(resolve=>{entered=resolve;});
  const worker=createDesktopSyncWorker({
    config:{client:{}},onUpdate:()=>assert.fail('Stopped pass published an update'),
    runPass:({signal})=>new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      entered();
    }),
  });
  const completion=worker.start();
  await enteredPass;
  worker.stop();
  assert.deepEqual(await completion,{status:'stopped'});
});
