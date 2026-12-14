import test from 'node:test';
import assert from 'node:assert/strict';
import { bindMobilePhotoBackup, photoBackupMarkup } from '../public/mobile-photo-backup.js';

function fixture(native) {
  const attributes = new Map();
  const toggle = {
    setAttribute: (key,value) => attributes.set(key,value),
    addEventListener: (event,listener) => { assert.equal(event,'click'); toggle.click=listener; },
  };
  const mode = { value:'library-and-new' }, status = {};
  const refresh = bindMobilePhotoBackup({querySelector:selector => ({
    '[data-photo-backup-switch]':toggle, '[data-photo-backup-mode]':mode, '[data-photo-backup-status]':status,
  })[selector]}, native);
  return { toggle, mode, status, refresh, attributes };
}

test('mobile website does not display green or request a key for automatic backup', async () => {
  const f=fixture(undefined);
  await f.refresh();
  assert.equal(f.toggle.disabled,true);
  assert.equal(f.attributes.get('aria-checked'),'false');
  assert.match(f.status.textContent,/requires the native LightNAS app/);
  assert.doesNotMatch(photoBackupMarkup,/Bearer|token|upload URL/i);
  assert.match(photoBackupMarkup,/Entire library and new photos/);
  assert.match(photoBackupMarkup,/New photos only/);
});

for (const mode of ['library-and-new','new-only']) {
  test('toggle confirms '+mode+' and switches off without requesting deletion', async () => {
    let current={enabled:false};
    const calls=[];
    const f=fixture({
      getStatus:async()=>current,
      setBackup:async request=>{
        calls.push(request);
        current={...request,permission:'full',queueReady:true};
      },
    });
    await f.refresh();
    f.mode.value=mode;
    await f.toggle.click();
    assert.deepEqual(calls,[{enabled:true,mode}]);
    assert.equal(f.attributes.get('aria-checked'),'true');
    assert.match(f.status.textContent,/LightNAS Photos/);
    assert.equal(f.mode.disabled,true);
    await f.toggle.click();
    assert.deepEqual(calls.at(-1),{enabled:false,mode});
    assert.equal(f.attributes.get('aria-checked'),'false');
    assert.match(f.status.textContent,/already backed up are kept/);
  });
}

test('limited permission or a pending native queue never shows On',async()=>{
  for(const info of [{permission:'limited',queueReady:true},{permission:'full',queueReady:false}]){
    const f=fixture({getStatus:async()=>({enabled:true,mode:'new-only',...info}),setBackup:async()=>{}});
    await f.refresh();
    assert.equal(f.attributes.get('aria-checked'),'false');
  }
});

test('unconfirmed mutation stays off and can be checked again', async () => {
  const f=fixture({getStatus:async()=>({enabled:false}),setBackup:async()=>{throw Error('cannot write');}});
  await f.refresh();
  await f.toggle.click();
  assert.equal(f.attributes.get('aria-checked'),'false');
  assert.equal(f.toggle.disabled,true);
  await f.refresh();
  assert.equal(f.toggle.disabled,false);
});
