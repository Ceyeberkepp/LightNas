import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {hasLdsMountQuorum,createLdsManagement} from '../src/lds-management.mjs';
const binding='a'.repeat(64);
const peer=(n,reachable)=>({id:'node'+n,domain:'rack'+n,reachable});
test('two replicas require both; three replicas require two authenticated peers',()=>{
 const cluster=peers=>({phase:'initialized',binding,peers,required:2,reachable:peers.filter(p=>p.reachable===true).length});
 assert.equal(hasLdsMountQuorum(cluster([peer(1,true),peer(2,true)])),true);
 assert.equal(hasLdsMountQuorum(cluster([peer(1,true),peer(2,false)])),false);
 assert.equal(hasLdsMountQuorum(cluster([peer(1,true),peer(2,true),peer(3,false)])),true);
 const good=cluster([peer(1,true),peer(2,true)]);
 for(const invalid of [null,{}, {...good,phase:'ready-to-configure'}, {...good,binding:undefined},
  {...good,required:undefined},{...good,required:1},{...good,reachable:undefined},{...good,reachable:3},
  {...good,peers:[peer(1,true),peer(1,true)]},{...good,peers:[peer(1,true),peer(2,'true')]},
  {...good,peers:[peer(1,true),{...peer(2,true),domain:'rack1'}]}])
  assert.equal(hasLdsMountQuorum(invalid),false);
});
test('failed or malformed probes preserve other observations and cannot forge readiness',async t=>{
 const state=await mkdtemp(join(tmpdir(),'lds-probe-'));
 t.after(()=>rm(state,{recursive:true,force:true}));
 await writeFile(join(state,'cluster.binding'),binding+'\n',{mode:0o600});
 await writeFile(join(state,'metadata.wal'),'',{mode:0o600});
 const peers=[peer(1,true),peer(2,true),peer(3,true)];
 const management=createLdsManagement({state,load:async()=>({config:{mode:'namespace',cluster:'test',peers},binding,tls:{}}),
 checkPeer:async p=>{
  if(p.id==='node1')return {reachable:true,id:'forged',domain:'forged',latencyMs:4,secret:'not exposed'};
  if(p.id==='node2')throw Error('private transport failure');
  return {reachable:'true',latencyMs:3};
 }});
 const result=await management.status();
 assert.equal(result.phase,'initialized');
 assert.deepEqual(result.peers,[{id:'node1',domain:'rack1',reachable:true,latencyMs:4},
  {id:'node2',domain:'rack2',reachable:false},{id:'node3',domain:'rack3',reachable:false}]);
 assert.equal(result.reachable,1);
 assert.equal(hasLdsMountQuorum(result),false);
});
test('mount API uses the same quorum check for GET readiness and POST authorization',async()=>{
 const src=await readFile(new URL('../src/server.mjs',import.meta.url),'utf8');
 const route=src.slice(src.indexOf("url.pathname === '/api/lds/mount'"),src.indexOf("url.pathname === '/api/lds/status'"));
 assert.match(route,/mount.available && mount.state === 'unmounted' &&\s*hasLdsMountQuorum\(cluster\)/);
 assert.match(route,/!hasLdsMountQuorum\(cluster\) \|\| input.binding !== cluster.binding/);
});
