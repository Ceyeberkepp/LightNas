import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

test('the real NAS API runs an approved Takeout import independently of the request',async t=>{
  const root=await mkdtemp(join(tmpdir(),'lightnas-takeout-job-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  process.env.NAS_DATA_FILE=join(root,'state.json');
  const source=join(root,'Google Photos'), pool=join(root,'pool'), destination=join(pool,'import');
  await mkdir(source); await mkdir(destination,{recursive:true});
  await writeFile(join(source,'IMG.jpg'),'fixture photo');
  await writeFile(join(source,'metadata.json'),'{}');
  const {createServer}=await import('../src/server.mjs');
  const env={LIGHTNAS_TAKEOUT_ENABLE:'1',LIGHTNAS_TAKEOUT_SOURCE:source,LIGHTNAS_TAKEOUT_POOL:pool,LIGHTNAS_TAKEOUT_DESTINATION:destination};
  const server=createServer({takeout:{env}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const path='/api/photos/import/takeout';
  const loginHeaders={'Content-Type':'application/json','X-LightNAS-Request':'1'};
  const post=(uri,body,cookie,extra={})=>fetch(base+uri,{method:'POST',headers:{...loginHeaders,...(cookie?{Cookie:cookie}:{}),...extra},body:JSON.stringify(body)});
  const get=(cookie)=>fetch(base+path,{headers:cookie?{Cookie:cookie}:{}});
  assert.equal((await get()).status,401);
  const password='Takeout-fixture-24!';
  const setup=await post('/api/setup',{deviceName:'takeout-test',username:'owner',password,timezone:'UTC'});
  assert.equal(setup.status,201);
  const owner=setup.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/api/users',{username:'reader',password},owner)).status,201);
  const login=await post('/api/login',{username:'reader',password});
  const reader=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await get(reader)).status,403);
  assert.equal((await post(path+'/start',{confirm:true},reader)).status,403);
  const bad=await post(path+'/start',{confirm:true,destination:'/unapproved'},owner);
  assert.equal(bad.status,400); assert.doesNotMatch(await bad.text(),/unapproved/);
  assert.equal((await post(path+'/start',{confirm:true},owner,{Origin:'https://elsewhere.invalid'})).status,403);
  assert.equal((await post(path+'/cancel',{confirm:true},owner)).status,400);
  assert.equal((await post(path+'/cancel',{confirm:true,id:randomUUID()},owner)).status,409);
  const before=await get(owner);
  assert.equal(before.headers.get('cache-control'),'no-store');
  assert.equal((await before.json()).state,'idle');
  const start=await post(path+'/start',{confirm:true},owner);
  assert.equal(start.status,202);
  const started=await start.json();assert.equal(started.state,'running');
  let job;
  for(let i=0;i<80;i++){
    job=await (await get(owner)).json();
    if(job.state!=='running') break;
    await setTimeout(10);
  }
  assert.equal(job.state,'completed');
  assert.equal(job.id,started.id);
  assert.deepEqual(job.counts,{copied:1,unchanged:0,conflicts:0,skipped:1});
  assert.equal(await readFile(join(destination,'IMG.jpg'),'utf8'),'fixture photo');
  assert.doesNotMatch(JSON.stringify(job),/Google Photos|takeout-job-|IMG.jpg/);

  // A previous page or client must not cancel a later running import.
  for(let i=0;i<256;i++) await writeFile(join(source,i+'.jpg'),'new photo '+i);
  const restart=await post(path+'/start',{confirm:true},owner);
  assert.equal(restart.status,202);
  const second=await restart.json();
  assert.notEqual(second.id,started.id);
  assert.equal((await post(path+'/start',{confirm:true},owner)).status,409);
  assert.equal((await post(path+'/cancel',{confirm:true,id:started.id},owner)).status,409);
  assert.equal((await post(path+'/cancel',{confirm:true,id:second.id},reader)).status,403);
  const cancelled=await post(path+'/cancel',{confirm:true,id:second.id},owner);
  assert.equal(cancelled.status,202);
  assert.equal((await cancelled.json()).state,'cancelling');
  for(let i=0;i<100;i++){
    job=await (await get(owner)).json();
    if(job.state==='cancelled') break;
    await setTimeout(10);
  }
  assert.equal(job.id,second.id);
  assert.equal(job.state,'cancelled');
  assert.ok(job.counts.copied<256);
  assert.equal(await readFile(join(destination,'IMG.jpg'),'utf8'),'fixture photo');

});
