import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scanDesktopFolder } from '../desktop/sync-scan.mjs';
import { planDesktopSync } from '../desktop/sync-plan.mjs';

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ln-scan-')));
  t.after(() => rm(root,{recursive:true,force:true}));
  return root;
}
const hash = value => createHash('sha256').update(value).digest('hex');

test('real nested files and empty files produce portable SHA-256 inventories',async t=>{
  const dir = await setup(t);
  await mkdir(join(dir,'Shared'));
  await writeFile(join(dir,'Shared','report.txt'),'test report');
  await writeFile(join(dir,'zero'),'');
  const snapshot = await scanDesktopFolder(dir);
  assert.equal(snapshot.complete,true);
  assert.deepEqual(snapshot.files, new Map([['Shared/report.txt',hash('test report')],['zero',hash('')]]));
});

test('two disposable trees reach agreement or preserve conflicts on concurrent edits',async t=>{
  const root = await setup(t), desktop = join(root,'desktop'), nas = join(root,'nas');
  await mkdir(desktop); await mkdir(nas);
  await writeFile(join(nas,'notes.txt'),'initial');
  await writeFile(join(desktop,'notes.txt'),'initial');
  const baseline = await scanDesktopFolder(desktop);
  await writeFile(join(desktop,'notes.txt'),'desktop edit');
  const getPlan = async () => planDesktopSync({baseline,local:await scanDesktopFolder(desktop),remote:await scanDesktopFolder(nas)});
  assert.equal((await getPlan())[0].action,'upload');
  await writeFile(join(nas,'notes.txt'),'NAS edit');
  assert.equal((await getPlan())[0].action,'preserve-conflict');
});

test('links fail closed rather than producing an incomplete inventory', {skip:process.platform==='win32'}, async t=>{
  const root = await setup(t), local = join(root,'local');
  await mkdir(local);
  await writeFile(join(local,'safe.txt'),'okay');
  await writeFile(join(root,'outside.txt'),'not in sync root');
  await symlink(join(root,'outside.txt'),join(local,'link.txt'));
  await assert.rejects(scanDesktopFolder(local),/link or special entry/);
});

test('cancellation and missing folders cannot be treated as successful empty scans',async t=>{
  const root = await setup(t);
  await assert.rejects(scanDesktopFolder(root,{signal:AbortSignal.abort()}),{name:'AbortError'});
  await assert.rejects(scanDesktopFolder(join(root,'missing')),{code:'ENOENT'});
});
