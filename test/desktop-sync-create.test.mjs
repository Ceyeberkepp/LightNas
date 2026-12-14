import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { planDesktopSync } from '../desktop/sync-plan.mjs';
import { scanDesktopFolder } from '../desktop/sync-scan.mjs';
import { transferMissingDesktopFile } from '../desktop/sync-create.mjs';

async function setup(t) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'ln-create-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const localRoot=join(root,'local'),remoteRoot=join(root,'remote');
  await mkdir(join(localRoot,'Photos'),{recursive:true}); await mkdir(remoteRoot);
  await writeFile(join(localRoot,'Photos','one.jpg'),Buffer.from([0,250,255]));
  await writeFile(join(remoteRoot,'notes.txt'),'from NAS');
  const inventory=async()=>({local:await scanDesktopFolder(localRoot),remote:await scanDesktopFolder(remoteRoot)});
  const rows=planDesktopSync({baseline:{complete:true,files:new Map()},...await inventory()});
  return {localRoot,remoteRoot,rows,inventory};
}

test('creates new files both directions with verified bytes and matching inventories',async t=>{
  const f=await setup(t);
  for (const row of f.rows) assert.equal((await transferMissingDesktopFile({...f,row})).status,'copied');
  const {local,remote}=await f.inventory();
  assert.deepEqual(local.files,remote.files);
});

test('an existing file or changed source is never replaced or published',async t=>{
  const f=await setup(t);
  const download=f.rows.find(x=>x.action==='download'),upload=f.rows.find(x=>x.action==='upload');
  await writeFile(join(f.localRoot,'notes.txt'),'local edit');
  assert.equal((await transferMissingDesktopFile({...f,row:download})).status,'destination-exists');
  assert.equal(await readFile(join(f.localRoot,'notes.txt'),'utf8'),'local edit');
  await writeFile(join(f.localRoot,'Photos','one.jpg'),'changed');
  assert.equal((await transferMissingDesktopFile({...f,row:upload})).status,'source-changed');
  await assert.rejects(readFile(join(f.remoteRoot,'Photos','one.jpg')),{code:'ENOENT'});
  assert.equal((await transferMissingDesktopFile({...f,row:{...upload,remote:upload.local}})).status,'replacement-not-supported');
});

test('racing copies can publish only once and cannot escape the approved roots',async t=>{
  const f=await setup(t);
  const row=f.rows.find(x=>x.action==='download');
  const results=await Promise.all([transferMissingDesktopFile({...f,row}),transferMissingDesktopFile({...f,row})]);
  assert.deepEqual(results.map(x=>x.status).sort(),['copied','destination-exists']);
  await assert.rejects(transferMissingDesktopFile({...f,row:{...row,path:'../notes.txt'}}),/Invalid planned path/);
});
