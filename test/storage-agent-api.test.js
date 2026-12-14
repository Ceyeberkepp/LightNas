import {mkdtemp} from 'node:fs/promises';import {tmpdir} from 'node:os';
import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import {createServer} from '../src/storage-agent/server.js';
const token='a'.repeat(64);
async function server(t,agent){const ops=new EventEmitter();ops.jobs=new Map([['one',{id:'one',events:[{sequence:1,message:'ready'}]}]]);ops.preview=async i=>({id:'new',impact:i});ops.resources={creationOptions:async()=>({providers:['directory','btrfs'],sources:[{id:'root-source',path:'/mnt/data'}]})};const s=createServer({token,ops,discover:async()=>({disks:[]}),agent,ui:'<h1>LightNAS</h1>'});await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));t.after(()=>{s.closeAllConnections();s.close();});return {base:'http://127.0.0.1:'+s.address().port,ops};}
test('public shell exposes no inventory; protected APIs require token',async t=>{const {base}=await server(t,false);assert.equal((await fetch(base)).status,200);assert.equal((await fetch(base+'/v1/inventory')).status,401);assert.equal((await fetch(base+'/v1/inventory',{headers:{Authorization:'Bearer '+token}})).status,200);});
test('development server cannot mutate storage',async t=>{const {base}=await server(t,false);assert.equal((await fetch(base+'/v1/preview',{method:'POST',headers:{Authorization:'Bearer '+token},body:'{}'})).status,403);});
test('agent dispatches typed previews and rejects oversized body',async t=>{const {base}=await server(t,true);const headers={Authorization:'Bearer '+token};const r=await fetch(base+'/v1/preview',{method:'POST',headers,body:JSON.stringify({type:'shares.replace',shares:[]})});assert.equal(r.status,201);assert.equal((await r.json()).impact.type,'shares.replace');assert.equal((await fetch(base+'/v1/preview',{method:'POST',headers,body:'x'.repeat(65537)})).status,413);});
test('progress stream replays cursor and releases subscriptions',async t=>{const {base,ops}=await server(t,true);const abort=new AbortController();const r=await fetch(base+'/v1/jobs/one/stream',{headers:{Authorization:'Bearer '+token},signal:abort.signal});assert.equal(r.headers.get('content-type'),'text/event-stream');const reader=r.body.getReader();const chunk=await reader.read();assert.match(new TextDecoder().decode(chunk.value),/id: 1/);ops.emit('progress',{id:'one',events:[{sequence:2,message:'done'}]});const next=await reader.read();assert.match(new TextDecoder().decode(next.value),/id: 2/);abort.abort();});
test('web broker forwards authenticated mutations to Unix agent and fails closed when unavailable',async t=>{const dir=await mkdtemp(tmpdir()+'/nas-api-');const socket=dir+'/agent.sock';const ops=new EventEmitter();ops.jobs=new Map();ops.preview=async i=>({id:'brokered',impact:i});const agent=createServer({token,ops,agent:true,discover:async()=>({disks:[]})});try{await new Promise((resolve,reject)=>{agent.once('error',reject);agent.listen(socket,resolve);});}catch(e){if(['EPERM','EACCES'].includes(e.code)){t.skip('Environment blocks Unix-socket creation');return;}throw e;}const broker=createServer({token,ops,agent:false,socket});await new Promise(resolve=>broker.listen(0,'127.0.0.1',resolve));t.after(()=>{agent.closeAllConnections();agent.close();broker.closeAllConnections();broker.close();});const base='http://127.0.0.1:'+broker.address().port;const headers={Authorization:'Bearer '+token};const r=await fetch(base+'/v1/preview',{method:'POST',headers,body:'{"type":"shares.replace","shares":[]}'});assert.equal(r.status,201);assert.equal((await r.json()).id,'brokered');await new Promise(resolve=>agent.close(resolve));assert.equal((await fetch(base+'/v1/inventory',{headers})).status,503);});

test('creation options require authentication and expose root-selected sources',async t=>{const {base}=await server(t,true);assert.equal((await fetch(base+'/v1/creation-options')).status,401);const r=await fetch(base+'/v1/creation-options',{headers:{Authorization:'Bearer '+token}});assert.equal(r.status,200);assert.equal((await r.json()).sources[0].id,'root-source');});

test('inventory reports the actual host disk-initialization policy for pool creation',async t=>{const {base,ops}=await server(t,true);const headers={Authorization:'Bearer '+token};assert.equal((await fetch(base+'/v1/inventory')).status,401);assert.equal((await (await fetch(base+'/v1/inventory',{headers})).json()).initializationEnabled,false);ops.allowInitialization=true;assert.equal((await (await fetch(base+'/v1/inventory',{headers})).json()).initializationEnabled,true);});

test('offsite recheck accepts only a saved task ID on the authenticated agent',async t=>{
 const {base,ops}=await server(t,true);
 const {storageAgentRoute}=await import('../src/storage-agent-client.mjs');
 const suffix='/protection/offsite-check';
 assert.equal(storageAgentRoute('/api/storage/agent'+suffix,'POST'),true);
 assert.equal(storageAgentRoute('/api/storage/agent'+suffix,'GET'),false);
 const route=base+'/v1'+suffix;
 const calls=[];
 ops.features={protection:{checkOffsiteRecovery:async id=>{calls.push(id);return {state:'snapshot-verified'};}}};
 const post=(body,auth=true)=>fetch(route,{method:'POST',headers:auth?{Authorization:'Bearer '+token}:{},body:JSON.stringify(body)});
 assert.equal((await post({id:'BackupTask'},false)).status,401);
 assert.equal((await post({id:'BackupTask',host:'other.example'})).status,400);
 assert.deepEqual(calls,[]);
 assert.deepEqual(await (await post({id:'BackupTask'})).json(),{state:'snapshot-verified'});
 assert.deepEqual(calls,['BackupTask']);
});

test('offsite restore preview is authenticated and cannot accept a destination parent override',async t=>{
 const {base,ops}=await server(t,true);
 const calls=[];
 ops.features={protection:{previewOffsiteRestore:async (id,name)=>{calls.push([id,name]);return {state:'preview-only',restoreExecuted:false};}}};
 const route=base+'/v1/protection/offsite-restore-preview';
 const post=(body,auth=true)=>fetch(route,{method:'POST',headers:auth?{Authorization:'Bearer '+token}:{},body:JSON.stringify(body)});
 assert.equal((await post({id:'BackupTask',name:'new-copy'},false)).status,401);
 assert.equal((await post({id:'BackupTask',name:'new-copy',parent:'wrong/planned'},true)).status,400);
 assert.deepEqual(calls,[]);
 assert.deepEqual(await (await post({id:'BackupTask',name:'new-copy'})).json(),{state:'preview-only',restoreExecuted:false});
 assert.deepEqual(calls,[['BackupTask','new-copy']]);
});
