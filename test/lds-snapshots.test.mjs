import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {openNamespace} from '../src/lds-namespace.mjs';

test('snapshots preserve old bytes, hierarchy, IDs and references across restart and restore',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-snap-')); let ns;
 try {
  const store=await new LdsChunkStore(root).init();
  const wal=join(root,'ns.wal');
  ns=await openNamespace(wal,store);
  await ns.mkdir('/data');
  await ns.write('/data/a',Buffer.from('original'));
  const old=await ns.stat('/data/a');
  await ns.createSnapshot('before');
  await ns.writeRange('/data/a',0,Buffer.from('changed!'));
  const current=await ns.stat('/data/a');
  await ns.rename('/data','/moved');
  await ns.createSnapshot('after');
  assert.deepEqual(await ns.referencedChunks(),[...old.chunks,...current.chunks].sort());
  assert.equal((await ns.snapshotReadRange('before','/data/a',1,3)).toString(),'rig');
  assert.equal((await ns.snapshotStat('before','/data/a')).id,old.id);
  await ns.close(); await appendFile(wal,Buffer.from('LDS'));
  ns=await openNamespace(wal,store);
  assert.deepEqual(await ns.snapshotReaddir('before','/'),[{name:'data',type:'directory'}]);
  assert.equal((await ns.snapshotRead('before','/data/a')).toString(),'original');
  assert.equal((await ns.read('/moved/a')).toString(),'changed!');
  await assert.rejects(ns.restoreSnapshot('before','wrong'),{code:'EINVAL'});
  await ns.restoreSnapshot('before','RESTORE before');
  assert.equal((await ns.read('/data/a')).toString(),'original');
  await ns.write('/data/a',Buffer.from('new'));
  assert.equal((await ns.snapshotRead('before','/data/a')).toString(),'original');
  await ns.deleteSnapshot('after');
  assert.ok(!(await ns.referencedChunks()).includes(current.chunks[0]));
  await ns.close(); ns=await openNamespace(wal,store);
  assert.equal((await ns.read('/data/a')).toString(),'new');
  assert.deepEqual((await ns.listSnapshots()).map(s=>s.name),['before']);
  await assert.rejects(ns.snapshotRead('after','/moved/a'),{code:'ENOENT'});
 } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('snapshot validation rejects duplicates and invalid names without fencing live namespace',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-snap-limit-')); let ns;
 try {
  ns=await openNamespace(join(root,'ns.wal'),{});
  await assert.rejects(ns.createSnapshot('../bad'),{code:'EINVAL'});
  await ns.createSnapshot('a');
  await assert.rejects(ns.createSnapshot('a'),{code:'EEXIST'});
  await assert.rejects(ns.deleteSnapshot('missing'),{code:'ENOENT'});
  for(let i=1;i<64;i++) await ns.createSnapshot('s'+i);
  await assert.rejects(ns.createSnapshot('overflow'),{code:'ENOSPC'});
  await ns.deleteSnapshot('a');
  await ns.createSnapshot('replacement');
  assert.equal((await ns.listSnapshots()).length,64);
  assert.deepEqual(await ns.readdir('/'),[]);
 } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});
