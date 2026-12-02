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
