import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {openReplicatedNamespace} from '../src/lds-replicated-namespace.mjs';

test('namespace commits only after durable chunk quorum; degraded read and reopen preserve old version', async () => {
 const root=await mkdtemp(join(tmpdir(),'lds-replicated-ns-'));
 const offline=new Set();
 const nodes=[];
 let ns;
 try{
  for(let i=0;i<3;i++){
   const storage=await new LdsChunkStore(join(root,'node'+i)).init();
   nodes.push({id:'node'+i,domain:'disk'+i,store:{
    put: bytes=>offline.has(i)?Promise.reject(Error('offline')):storage.put(bytes),
    get: id=>offline.has(i)?Promise.reject(Error('offline')):storage.get(id)
   }});
  }
  const path=join(root,'metadata.wal');
  ns=await openReplicatedNamespace(path,nodes);
  await ns.mkdir('/share');
  offline.add(2);
  await ns.write('/share/file',Buffer.from('durable'));
  offline.add(1);
  await assert.rejects(ns.write('/share/file',Buffer.from('not committed')),/quorum unavailable/);
  await assert.rejects(ns.write('/share/new',Buffer.from('not committed')),/quorum unavailable/);
  assert.equal((await ns.read('/share/file')).toString(),'durable');
  await ns.close();
  offline.delete(1);offline.add(0);
  ns=await openReplicatedNamespace(path,nodes);
  assert.equal((await ns.read('/share/file')).toString(),'durable');
  await assert.rejects(ns.stat('/share/new'),{code:'ENOENT'});
 }finally{await ns?.close();await rm(root,{recursive:true,force:true});}
});

test('scrub and repair page through live and snapshot chunks without overwriting corrupt replicas',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-snapshot-repair-'));
 let ns;
 try {
  const nodes=[];
  for(let i=0;i<3;i++) nodes.push({id:'n'+i,domain:'d'+i,store:await new LdsChunkStore(join(root,'n'+i)).init()});
  ns=await openReplicatedNamespace(join(root,'metadata.wal'),nodes);
  await ns.write('/file',Buffer.from('old snapshot'));
  const historic=(await ns.stat('/file')).chunks[0];
  await ns.createSnapshot('old');
  await ns.write('/file',Buffer.from('live version'));
  const live=(await ns.stat('/file')).chunks[0];
  await rm(join(root,'n2','chunks',historic));
  const {writeFile}=await import('node:fs/promises');
  await writeFile(join(root,'n1','chunks',live),Buffer.from('corrupt'));
  const first=await ns.scrubReferences({limit:1});
  assert.equal(first.results.length,1);assert.ok(first.next);
  const last=await ns.scrubReferences({after:first.next,limit:1});
  assert.equal(last.next,null);
  const results=[...first.results,...last.results];
  assert.equal(results.find(r=>r.id===historic).replicas[2].status,'missing');
  assert.equal(results.find(r=>r.id===live).replicas[1].status,'corrupt');
  await assert.rejects(ns.repairMissingReferences({limit:129}),RangeError);
  const repaired=await ns.repairMissingReferences();
  assert.equal(repaired.results.find(r=>r.id===historic).healthy,3);
  assert.equal(repaired.results.find(r=>r.id===live).results[1].status,'corrupt');
  assert.equal((await nodes[2].store.get(historic)).toString(),'old snapshot');
  assert.equal((await ns.read('/file')).toString(),'live version');
  assert.equal((await ns.snapshotRead('old','/file')).toString(),'old snapshot');
 }finally{await ns?.close();await rm(root,{recursive:true,force:true});}
});
