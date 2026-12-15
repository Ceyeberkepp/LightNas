import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { importGooglePhotosTakeout } from '../src/google-photos-takeout.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ln-takeout-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const source = join(root,'Google Photos');
  const approvedPool = join(root,'pool');
  const destination = join(approvedPool,'import');
  await mkdir(join(source,'Photos from 2026'), {recursive:true});
  await mkdir(destination, {recursive:true});
  return {source, approvedPool,destination,album:join(source,'Photos from 2026'),root};
}

test('copies original bytes, preserves album paths, and skips nonmedia and symlinks',async t=>{
  const f = await fixture(t);
  const bytes = Buffer.from([0,1,255,250]);
  await writeFile(join(f.album,'IMG.HEIC'), bytes);
  await writeFile(join(f.album,'IMG.HEIC.supplemental-metadata.json'), '{}');
  await symlink(join(f.album,'IMG.HEIC'), join(f.album,'symlink.jpg'));
  assert.deepEqual(await importGooglePhotosTakeout(f),{copied:1,unchanged:0,conflicts:0,skipped:2});
  assert.deepEqual(await readFile(join(f.destination,'Photos from 2026','IMG.HEIC')),bytes);
  assert.deepEqual(await importGooglePhotosTakeout(f),{copied:0,unchanged:1,conflicts:0,skipped:2});
});

test('keeps existing files when same names have different bytes',async t=>{
  const f = await fixture(t);
  await writeFile(join(f.source,'movie.mp4'),'new');
  await writeFile(join(f.destination,'movie.mp4'),'old');
  assert.deepEqual(await importGooglePhotosTakeout(f),{copied:0,unchanged:0,conflicts:1,skipped:0});
  assert.equal(await readFile(join(f.destination,'movie.mp4'),'utf8'),'old');
});

test('rejects outside destinations and never follows a destination album symlink',async t=>{
  const f = await fixture(t);
  await writeFile(join(f.album,'IMG.JPG'),'test');
  await assert.rejects(importGooglePhotosTakeout({...f,destination:f.root}),/approved pool/);
  await symlink(f.root,join(f.destination,'Photos from 2026'));
  await assert.rejects(importGooglePhotosTakeout(f),/without symlinks/);
  await assert.rejects(readFile(join(f.root,'IMG.JPG')), {code:'ENOENT'});
});

test('a stopped import does not publish files and the same export is safe to resume',async t=>{
  const f = await fixture(t);
  const filename='IMG.JPG';
  const original=Buffer.alloc(1024*1024,57);
  await writeFile(join(f.album,filename),original);
  const controller=new AbortController();
  controller.abort(new Error('Import paused'));
  await assert.rejects(importGooglePhotosTakeout({...f,signal:controller.signal}),/Import paused/);
  const imported=join(f.destination,'Photos from 2026',filename);
  await assert.rejects(readFile(imported),{code:'ENOENT'});
  assert.deepEqual(await importGooglePhotosTakeout(f),{copied:1,unchanged:0,conflicts:0,skipped:0});
  assert.deepEqual(await readFile(imported),original);
});
