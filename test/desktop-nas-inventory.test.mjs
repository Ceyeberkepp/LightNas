import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildDesktopNasInventory, readDesktopNasInventory } from '../src/desktop-nas-inventory.mjs';
import { planDesktopSync } from '../desktop/sync-plan.mjs';

const identity='nas-fixture/shared';
const sha256=createHash('sha256').update('photo').digest('hex');
async function setup(t) {
  const base=await realpath(await mkdtemp(join(tmpdir(),'ln-nas-inventory-')));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,'approved');
  await mkdir(root);
  await writeFile(join(root,'photo.jpg'),'photo');
  await writeFile(join(base,'private.txt'),'not approved for this sync share');
  return {root,identity};
}

test('inventories report only the selected scope, with real hashes and byte counts',async t=>{
  const authorizedScope=await setup(t);
  const doc=await buildDesktopNasInventory({authorizedScope});
  assert.deepEqual(doc.files,[{path:'photo.jpg',size:5,sha256}]);
  const remote=readDesktopNasInventory(JSON.parse(JSON.stringify(doc)),identity);
  assert.equal(remote.sizes.get('photo.jpg'),5);
  const empty={complete:true,files:new Map()};
  assert.equal(planDesktopSync({baseline:empty,local:empty,remote})[0].action,'download');
});

test('over-budget or unapproved scans do not return apparently complete subsets',async t=>{
  const authorizedScope=await setup(t);
  await assert.rejects(buildDesktopNasInventory({authorizedScope,maxBytes:4}),/byte budget/);
  await assert.rejects(buildDesktopNasInventory({authorizedScope:{root:authorizedScope.root}}),/authorized sync scope/);
});

test('partial, wrong-scope, duplicate and traversal-shaped records cannot enter reconciliation',()=>{
  const row={path:'photo.jpg',size:5,sha256};
  const doc={version:1,complete:true,identity,files:[row]};
  assert.throws(()=>readDesktopNasInventory(doc,'other-nas/shared'),/unexpected/);
  assert.throws(()=>readDesktopNasInventory({...doc,complete:false},identity),/incomplete/);
  assert.throws(()=>readDesktopNasInventory({...doc,files:[row,row]},identity),/duplicate/);
  assert.throws(()=>readDesktopNasInventory({...doc,files:[{...row,path:'../photo.jpg'}]},identity),/unsupported/);
});

test('verified folders include empty descendants but exclude ambiguous paths',()=>{
  const doc={version:1,complete:true,identity,files:[],directories:['Photos','Photos/Empty','Archive','archive','Archive/Child']};
  const result=readDesktopNasInventory(doc,identity);
  assert.deepEqual([...result.uploadableDirectories],['Photos','Photos/Empty']);
  assert.throws(()=>readDesktopNasInventory({...doc,directories:['Photos/Empty']},identity),/incomplete/i);
  assert.throws(()=>readDesktopNasInventory({...doc,directories:['Photos','Photos']},identity),/directory inventory/);
  assert.equal(readDesktopNasInventory({version:1,complete:true,identity,files:[]},identity).uploadableDirectories,undefined);
});
