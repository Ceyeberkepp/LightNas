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
