import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parseSidebarVisibility,readHiddenSidebar} from '../src/sidebar-visibility.mjs';

test('sidebar input only accepts supported navigation items; Dashboard and Admin Center stay visible', () => {
  for (const hidden of [['admin'],['home'],['__proto__'],[false],['shell']]) {
    assert.equal(parseSidebarVisibility({hidden}),null);
  }
  assert.equal(parseSidebarVisibility({hidden:[],permissions:[]}),null);
  assert.deepEqual(readHiddenSidebar(['nodes','admin','apps','apps']),['nodes','apps']);
  assert.deepEqual(parseSidebarVisibility({hidden:[]}),[]);
});

test('only a signed-in Global Admin can set sidebar visibility; existing settings stay unchanged', async t => {
  const root = await mkdtemp(join(tmpdir(),'ln-sidebar-api-'));
  process.env.NAS_DATA_FILE = join(root,'state.json');
  const {createServer} = await import('../src/server.mjs');
  const server = createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  const base='http://127.0.0.1:'+server.address().port;
  async function call(path,{method='GET',cookie,body,csrf=true}={}) {
    return fetch(base+path,{method,headers:{
      ...(csrf?{'X-LightNAS-Request':'1'}:{}),
      ...(cookie?{Cookie:cookie}:{}),
      ...(body?{'Content-Type':'application/json'}:{}),
    },body:body?JSON.stringify(body):undefined});
  }
  const route='/api/admin/sidebar', password='Fixture-Pass-1234';
  assert.equal((await call(route)).status,401);
  let r=await call('/api/setup',{method:'POST',body:{deviceName:'test-nas',username:'owner',password,timezone:'UTC'}});
  assert.equal(r.status,201);
  const owner=r.headers.get('set-cookie').split(';')[0];
  const before=(await (await call('/api/overview',{cookie:owner})).json()).appliance;
  assert.deepEqual(before.hiddenSidebar,[]);
  r=await call('/api/users',{method:'POST',cookie:owner,body:{username:'delegate',password}});
  assert.equal(r.status,201);
  r=await call('/api/groups',{method:'POST',cookie:owner,body:{name:'Delegated Admin Center',permissions:['admin.view','users.manage'],members:['delegate']}});
  assert.equal(r.status,201);
  r=await call('/api/login',{method:'POST',body:{username:'delegate',password}});
  assert.equal(r.status,200);
  const delegate=r.headers.get('set-cookie').split(';')[0];
  assert.equal((await call(route,{cookie:delegate})).status,403);
  assert.equal((await call(route,{method:'PATCH',cookie:delegate,body:{hidden:['nodes']}})).status,403);
  assert.equal((await call(route,{method:'PATCH',cookie:owner,csrf:false,body:{hidden:['nodes']}})).status,403);
  assert.equal((await call(route,{method:'PATCH',cookie:owner,body:{hidden:['admin']}})).status,400);
  r=await call(route,{method:'PATCH',cookie:owner,body:{hidden:['apps','nodes']}});
  assert.equal(r.status,200);
  assert.equal(r.headers.get('cache-control'),'no-store');
  assert.deepEqual((await r.json()).hidden,['nodes','apps']);
  const after=(await (await call('/api/overview',{cookie:owner})).json()).appliance;
  assert.deepEqual(after.hiddenSidebar,['nodes','apps']);
  assert.deepEqual(after.features,before.features);
  assert.deepEqual(after.permissions,before.permissions);
  const persisted=JSON.parse(await readFile(process.env.NAS_DATA_FILE,'utf8'));
  assert.deepEqual(persisted.config.hiddenSidebar,['nodes','apps']);
  r=await call(route,{method:'PATCH',cookie:owner,body:{hidden:['nodes']}});
  assert.equal(r.status,200);
  assert.deepEqual((await r.json()).hidden,['nodes']);
});
