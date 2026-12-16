import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {openNamespace} from '../src/lds-namespace.mjs';

test('namespace transactions survive reopen and torn WAL tail', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-ns-'));
  let ns;
  try {
    const chunks = await new LdsChunkStore(root).init();
    const path = join(root,'namespace.wal');
    ns = await openNamespace(path,chunks);
    const data = Buffer.alloc(1048577,42);
    await ns.write('/a',data);
    const inode = await ns.stat('/a');
    assert.equal(inode.chunks.length,2);
    await ns.write('/b',Buffer.from('old'));
    await ns.rename('/a','/b');
    await ns.truncate('/b',1048580);
    assert.equal((await ns.stat('/b')).id,inode.id);
    await ns.close();
    await appendFile(path,Buffer.from('LDS'));
    ns = await openNamespace(path,chunks);
    await assert.rejects(ns.read('/a'),{code:'ENOENT'});
    assert.deepEqual(await ns.read('/b'),Buffer.concat([data,Buffer.alloc(3)]));
    const current = await ns.stat('/b');
    await writeFile(join(root,'chunks',current.chunks[0]),Buffer.from('corrupt'));
    await assert.rejects(ns.read('/b'),{code:'LDS_CHECKSUM_MISMATCH'});
    await ns.delete('/b');
    await ns.close();
    ns = await openNamespace(path,chunks);
    await assert.rejects(ns.stat('/b'),{code:'ENOENT'});
  } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('oversized writes fail before touching chunks or namespace', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-limit-'));
  let ns;
  try {
    let puts = 0;
    const chunks = {put: async () => { puts++; throw Error('unexpected put'); }};
    ns = await openNamespace(join(root,'namespace.wal'), chunks);
    await ns.write('/empty', Buffer.alloc(0));
    const oversized = new Uint8Array(67108865);
    await assert.rejects(ns.write('/new', oversized), RangeError);
    await assert.rejects(ns.writeRange('/empty', 0, oversized), RangeError);
    assert.equal(puts, 0);
    assert.equal((await ns.stat('/empty')).size, 0);
    await assert.rejects(ns.stat('/new'), {code:'ENOENT'});
  } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('directory hierarchy, atomic subtree rename and empty-only removal persist after recovery', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-tree-'));
  let ns;
  try {
    const chunks = await new LdsChunkStore(root).init();
    const path = join(root,'tree.wal');
    ns = await openNamespace(path,chunks);
    await assert.rejects(ns.write('/missing/a',Buffer.from('x')),{code:'ENOENT'});
    await ns.mkdir('/share');
    await ns.mkdir('/share/photos');
    await ns.write('/share/photos/a',Buffer.from('photo'));
    const id = (await ns.stat('/share/photos')).id;
    await assert.rejects(ns.write('/share',Buffer.from('x')),{code:'EISDIR'});
    await assert.rejects(ns.mkdir('/share/photos/a/child'),{code:'ENOTDIR'});
    await assert.rejects(ns.rmdir('/share'),{code:'ENOTEMPTY'});
    await assert.rejects(ns.rename('/share','/share/photos/loop'),{code:'EINVAL'});
    await ns.mkdir('/occupied');
    await assert.rejects(ns.rename('/share','/occupied'),{code:'EEXIST'});
    await ns.rename('/share','/archive');
    await ns.close();
    ns = await openNamespace(path,chunks);
    assert.deepEqual(await ns.readdir('/'),[{name:'archive',type:'directory'},{name:'occupied',type:'directory'}]);
    assert.equal((await ns.stat('/archive/photos')).id,id);
    assert.deepEqual(await ns.readdir('/archive/photos'),[{name:'a',type:'file'}]);
    assert.equal((await ns.read('/archive/photos/a')).toString(),'photo');
    await assert.rejects(ns.stat('/share'),{code:'ENOENT'});
    await ns.delete('/archive/photos/a');
    await ns.rmdir('/archive/photos');
    await ns.rmdir('/archive');
    await ns.close();
    ns = await openNamespace(path,chunks);
    assert.deepEqual(await ns.readdir('/'),[{name:'occupied',type:'directory'}]);
  } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('legacy nested flat WAL paths recover deterministic parent directories', async () => {
 const {openMetadataWal} = await import('../src/lds-metadata-wal.mjs');
 const root = await mkdtemp(join(tmpdir(),'lds-legacy-tree-'));
 let ns;
 try {
   const chunks = await new LdsChunkStore(root).init();
   const path = join(root,'tree.wal');
   const wal = await openMetadataWal(path);
   await wal.append({kind:'set',name:'/legacy/a',inode:{id:'old',size:0,chunks:[]}});
   await wal.close();
   ns = await openNamespace(path,chunks);
   const id = (await ns.stat('/legacy')).id;
   await ns.rename('/legacy','/new');
   await ns.close();
   ns = await openNamespace(path,chunks);
   assert.equal((await ns.stat('/new')).id,id);
   assert.equal((await ns.stat('/new/a')).id,'old');
 } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('namespace rejects oversized replay mappings and out-of-bounds range writes', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-replay-limit-'));
  let ns;
  try {
    const path = join(root,'namespace.wal');
    ns = await openNamespace(path, {});
    await ns.write('/empty', Buffer.alloc(0));
    await assert.rejects(ns.writeRange('/empty', 67108864, Buffer.from('x')), RangeError);
    await assert.rejects(ns.writeRange('/empty', Number.MAX_SAFE_INTEGER, Buffer.alloc(0)), RangeError);
    assert.equal((await ns.stat('/empty')).size, 0);
    await ns.close();
    ns = undefined;
    const {openMetadataWal} = await import('../src/lds-metadata-wal.mjs');
    const wal = await openMetadataWal(path);
    try {
      await wal.append({kind:'set', name:'/oversized', inode:{
        id:'oversized', size:67108865, chunks:Array(65).fill('a'.repeat(64))
      }});
    } finally { await wal.close(); }
    await assert.rejects(openNamespace(path, {}), /invalid inode/);
  } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('namespace rejects coercible non-string chunk identifiers on replay', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-chunk-id-'));
  try {
    const path = join(root,'namespace.wal');
    const {openMetadataWal} = await import('../src/lds-metadata-wal.mjs');
    const wal = await openMetadataWal(path);
    try {
      await wal.append({kind:'set', name:'/bad', inode:{
        id:'bad', size:1, chunks:[['a'.repeat(64)]]
      }});
    } finally { await wal.close(); }
    await assert.rejects(openNamespace(path, {}), /invalid inode/);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('failed chunk publication preserves previous inode across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-failed-publication-'));
  let ns;
  try {
    const store = await new LdsChunkStore(root).init();
    const path = join(root,'namespace.wal');
    let fail = false, puts = 0;
    const chunks = {
      get: id => store.get(id),
      put: async bytes => {
        if (fail && ++puts === 2) throw Error('injected chunk failure');
        return store.put(bytes);
      }
    };
    ns = await openNamespace(path,chunks);
    await ns.write('/a',Buffer.from('original'));
    const before = await ns.stat('/a');
    fail = true;
    await assert.rejects(ns.write('/a',Buffer.alloc(1048577,7)), /injected chunk failure/);
    assert.deepEqual(await ns.stat('/a'),before);
    assert.equal((await ns.read('/a')).toString(),'original');
    await ns.close();
    ns = await openNamespace(path,store);
    assert.deepEqual(await ns.stat('/a'),before);
    assert.equal((await ns.read('/a')).toString(),'original');
  } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('exclusive creation and no-replace rename preserve existing data under concurrent requests and reopen', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-exclusive-'));
  let ns;
  try {
    const chunks = await new LdsChunkStore(root).init();
    const path = join(root,'exclusive.wal');
    ns = await openNamespace(path,chunks);
    const attempts = await Promise.allSettled(Array.from({length:8},()=>ns.create('/new')));
    const successes = attempts.filter(result=>result.status==='fulfilled');
    assert.equal(successes.length,1);
    assert.equal(attempts.filter(result=>result.status==='rejected' && result.reason.code==='EEXIST').length,7);
    const id = successes[0].value.id;
    assert.equal((await ns.stat('/new')).size,0);
    await ns.writeRange('/new',0,Buffer.from('keep'));
    await assert.rejects(ns.create('/new'),{code:'EEXIST'});
    await ns.mkdir('/dir');
    await assert.rejects(ns.create('/dir'),{code:'EEXIST'});
    await assert.rejects(ns.create('/missing/file'),{code:'ENOENT'});
    await ns.write('/other',Buffer.from('other'));
    await assert.rejects(ns.rename('/new','/other',{noReplace:true}),{code:'EEXIST'});
    assert.equal((await ns.read('/other')).toString(),'other');
    assert.equal((await ns.read('/new')).toString(),'keep');
    const races=await Promise.allSettled([
      ns.rename('/new','/target',{noReplace:true}),
      ns.rename('/other','/target',{noReplace:true})
    ]);
    assert.equal(races[0].status,'fulfilled');
    assert.equal(races[1].reason.code,'EEXIST');
    await ns.close();
    ns=await openNamespace(path,chunks);
    assert.equal((await ns.stat('/target')).id,id);
    assert.equal((await ns.read('/target')).toString(),'keep');
    assert.equal((await ns.read('/other')).toString(),'other');
    await assert.rejects(ns.stat('/new'),{code:'ENOENT'});
  } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});

test('replay rejects subtree moves whose descendant paths exceed the namespace limit', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-replay-subtree-'));
  try {
    const path = join(root,'namespace.wal');
    const {openMetadataWal} = await import('../src/lds-metadata-wal.mjs');
    const wal = await openMetadataWal(path);
    try {
      await wal.append({kind:'mkdir',name:'/a',id:'source'});
      await wal.append({kind:'set',name:'/a/'+ 'x'.repeat(255),strict:true,inode:{id:'file',size:0,chunks:[]}});
      let parent = '';
      for(let i=0;i<15;i++){
        parent += '/'+'p'.repeat(255);
        await wal.append({kind:'mkdir',name:parent,id:'parent-'+i});
      }
      await wal.append({kind:'move-directory',name:'/a',to:parent+'/'+ 'q'.repeat(255)});
    } finally { await wal.close(); }
    await assert.rejects(openNamespace(path,{}),{code:'EINVAL'});
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('namespace rejects same-length corrupt adapter data and false publication acknowledgements', async () => {
  const root = await mkdtemp(join(tmpdir(),'lds-adapter-integrity-'));
  let ns;
  try {
    const store = await new LdsChunkStore(root).init();
    const path = join(root,'namespace.wal');
    let corrupt = false, falseAck = false;
    ns = await openNamespace(path,{
      get: async id => corrupt ? Buffer.from('xxxx') : store.get(id),
      put: async bytes => falseAck ? '0'.repeat(64) : store.put(bytes)
    });
    await ns.write('/file',Buffer.from('good'));
    const before = await ns.stat('/file');
    corrupt = true;
    await assert.rejects(ns.read('/file'),{code:'LDS_CHECKSUM_MISMATCH'});
    await assert.rejects(ns.readRange('/file',1,2),{code:'LDS_CHECKSUM_MISMATCH'});
    await assert.rejects(ns.writeRange('/file',1,Buffer.from('a')),{code:'LDS_CHECKSUM_MISMATCH'});
    corrupt = false;
    falseAck = true;
    await assert.rejects(ns.write('/file',Buffer.from('next')),{code:'LDS_CHECKSUM_MISMATCH'});
    await assert.rejects(ns.truncate('/file',2),{code:'LDS_CHECKSUM_MISMATCH'});
    assert.deepEqual(await ns.stat('/file'),before);
    await ns.close();
    ns = await openNamespace(path,store);
    assert.deepEqual(await ns.stat('/file'),before);
    assert.equal((await ns.read('/file')).toString(),'good');
  } finally { await ns?.close(); await rm(root,{recursive:true,force:true}); }
});
