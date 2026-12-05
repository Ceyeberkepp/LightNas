import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, appendFile, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'lds-wal-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return join(dir, 'metadata.wal');
}
test('durable ordered replay after concurrent appends', async t => {
  const path = await fixture(t);
  let wal = await openMetadataWal(path);
  assert.deepEqual(await Promise.all([wal.append({term:1}),wal.append({term:2})]),[1,2]);
  await wal.close();
  wal = await openMetadataWal(path);
  try { assert.deepEqual(wal.replay(),[{sequence:1,value:{term:1}},{sequence:2,value:{term:2}}]); }
  finally { await wal.close(); }
});
test('torn final record is truncated before subsequent append', async t => {
  const path = await fixture(t);
  let wal = await openMetadataWal(path);
  await wal.append('first'); await wal.append('second'); await wal.close();
  const bytes = await readFile(path);
  await writeFile(path,bytes.subarray(0,bytes.length-5));
  wal = await openMetadataWal(path);
  try { assert.equal(wal.replay().length,1); assert.equal(await wal.append('replacement'),2); }
  finally { await wal.close(); }
  wal = await openMetadataWal(path);
  try { assert.equal(wal.replay()[1].value,'replacement'); } finally { await wal.close(); }
});
test('complete corrupted frame fails closed', async t => {
  const path = await fixture(t);
  const wal = await openMetadataWal(path);
  await wal.append('first'); await wal.close();
  const bytes = await readFile(path); bytes[10] ^= 1; await writeFile(path,bytes);
  await assert.rejects(openMetadataWal(path),/checksum mismatch/);
});
test('partial header recovery and invalid append', async t => {
  const path = await fixture(t);
  let wal = await openMetadataWal(path); await wal.close();
  await appendFile(path,Buffer.from('LDS'));
  wal = await openMetadataWal(path);
  try { await assert.rejects(wal.append(undefined)); assert.equal(await wal.append('ok'),1); }
  finally { await wal.close(); }
});
