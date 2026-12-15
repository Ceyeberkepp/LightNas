import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {importGooglePhotosTakeout} from '../src/google-photos-takeout.mjs';
import {createTakeoutJob} from '../src/google-photos-takeout-job.mjs';

test('one approved NAS job imports separate Takeout parts without overwriting either copy',async t=>{
  const root=await mkdtemp(join(tmpdir(),'lightnas-takeout-parts-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  process.env.NAS_DATA_FILE=join(root,'state.json');
  const album='Photos from 2025';
  const parts=['part-001','part-002'].map(part=>join(root,part,'Takeout','Google Photos'));
  const approvedPool=join(root,'private-pool'),destination=join(approvedPool,'library');
  for (const p of [...parts.map(part=>join(part,album)),destination]) await mkdir(p,{recursive:true});
  for (const [part,name,data] of [[0,'same.jpg','same bytes'],[1,'same.jpg','same bytes'],[0,'collision.jpg','first original'],
    [1,'collision.jpg','second original'],[1,'part2.mp4','video bytes'],[0,'same.jpg.json','{}']]) {
    await writeFile(join(parts[part],album,name),data);
  }
  const env={LIGHTNAS_TAKEOUT_ENABLE:'1',LIGHTNAS_TAKEOUT_PARTS:JSON.stringify(parts),
    LIGHTNAS_TAKEOUT_POOL:approvedPool,LIGHTNAS_TAKEOUT_DESTINATION:destination};
  for (const invalid of [{LIGHTNAS_TAKEOUT_SOURCE:parts[0]}, {LIGHTNAS_TAKEOUT_PARTS:'['},
    {LIGHTNAS_TAKEOUT_PARTS:JSON.stringify([parts[0],parts[0]])}, {LIGHTNAS_TAKEOUT_PARTS:'["relative"]'}]) {
    assert.equal(createTakeoutJob({env:{...env,...invalid}}),null);
  }
  await assert.rejects(importGooglePhotosTakeout({sources:[parts[0],join(parts[0],album)],approvedPool,destination}));
  await assert.rejects(importGooglePhotosTakeout({sources:[parts[0],join(parts[1],'missing')],approvedPool,destination}));
  assert.deepEqual(await readdir(destination),[]);
  const {createServer}=await import('../src/server.mjs');
  const server=createServer({takeout:{env}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port, api='/api/photos/import/takeout';
  const request=(path,{body,cookie}={})=>fetch(base+path,{
    headers:{'X-LightNAS-Request':'1','Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{}),
  });
  const setup=await request('/api/setup',{body:{deviceName:'takeout-parts',username:'owner',password:'Parts-fixture-26!',timezone:'UTC'}});
  assert.equal(setup.status,201);
  const cookie=setup.headers.get('set-cookie').split(';')[0];
  const get=()=>request(api,{cookie}).then(r=>r.json());
  assert.equal((await request(api+'/start',{cookie,body:{confirm:true,sources:[parts[1]]}})).status,400);
  async function startAndWait() {
    assert.equal((await request(api+'/start',{cookie,body:{confirm:true}})).status,202);
    for(let i=0;i<120;i++) {
      const latest=await get();
      if(latest.state!=='running') {assert.equal(latest.state,'completed');return latest;}
      await delay(10);
    }
    assert.fail('Timed out waiting for multi-part Takeout import.');
  }
  const result=await startAndWait();
  assert.deepEqual(result.counts,{copied:3,unchanged:1,conflicts:1,skipped:1});
  assert.equal(await readFile(join(destination,album,'collision.jpg'),'utf8'),'first original');
  assert.equal(await readFile(join(parts[1],album,'collision.jpg'),'utf8'),'second original');
  assert.equal(await readFile(join(destination,album,'part2.mp4'),'utf8'),'video bytes');
  assert.deepEqual(await readdir(destination),[album]);
  assert.doesNotMatch(JSON.stringify(result),/part-00|sample|private-pool/);
  assert.deepEqual((await startAndWait()).counts,{copied:0,unchanged:4,conflicts:1,skipped:1});
});
