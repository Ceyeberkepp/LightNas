import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {defaultRegional,regionalDate,validatedRegional} from '../public/regional-preferences.js';

const preference={language:'es-MX',timeZone:'America/Los_Angeles',dateFormat:'iso'};
test('regional formats honor the chosen zone at date boundaries and preserve the source date',()=>{
  const timestamp='2026-01-01T01:00:00Z';
  assert.equal(regionalDate(timestamp,preference,{dateOnly:true}),'2025-12-31');
  assert.equal(regionalDate(timestamp,{...preference,dateFormat:'mdy'},{dateOnly:true}),'12/31/2025');
  assert.equal(regionalDate(timestamp,{...preference,dateFormat:'dmy'},{dateOnly:true}),'31/12/2025');
  assert.equal(regionalDate(timestamp,{...preference,timeZone:'UTC'},{dateOnly:true}),'2026-01-01');
  assert.match(regionalDate(timestamp,{...preference,dateFormat:'locale'},{dateOnly:true}),/dic/i);
  assert.equal(regionalDate('invalid',preference),'—');
  assert.equal(validatedRegional({...preference,timeZone:'not/a-zone'}),null);
  assert.equal(validatedRegional({...preference,timeZone:'+09:00'}),null);
  assert.equal(validatedRegional({...preference,dateFormat:'invalid'}),null);
  assert.equal(validatedRegional({...preference,language:'invalid'}),null);
});

test('regional settings persist only on the signed-in account and keep the NAS time zone',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ln-regional-'));
  process.env.NAS_DATA_FILE=join(dir,'state.json');
  const {createServer}=await import('../src/server.mjs');
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port, path='/api/profile/regional';
  const call=(route,{method='GET',cookie,payload,origin}={})=>fetch(base+route,{
    method,headers:{'Content-Type':'application/json','X-LightNAS-Request':'1',...(cookie?{Cookie:cookie}:{}),...(origin?{Origin:origin}:{})},
    ...(payload?{body:JSON.stringify(payload)}:{}),
  });
  const password='Regional-fixture-26!';
  assert.equal((await call(path)).status,401);
  const setup=await call('/api/setup',{method:'POST',payload:{deviceName:'regional-fixture',username:'owner',password,timezone:'UTC'}});
  assert.equal(setup.status,201);
  const owner=setup.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/api/users',{method:'POST',cookie:owner,payload:{username:'reader',password}})).status,201);
  const login=await call('/api/login',{method:'POST',payload:{username:'reader',password}});
  const reader=login.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await (await call(path,{cookie:reader})).json(),defaultRegional);
  assert.equal((await call(path,{method:'PUT',cookie:reader,payload:{...preference,username:'owner'}})).status,400);
  assert.equal((await call(path,{method:'PUT',cookie:reader,payload:preference,origin:'https://remote.invalid'})).status,403);
  const result=await call(path,{method:'PUT',cookie:reader,payload:preference});
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),preference);
  assert.deepEqual(await (await call(path,{cookie:owner})).json(),defaultRegional);
  const saved=JSON.parse(await readFile(process.env.NAS_DATA_FILE,'utf8'));
  assert.deepEqual(saved.users.find(user=>user.username==='reader').regional,preference);
  assert.equal(saved.config.timezone,'UTC');
});
