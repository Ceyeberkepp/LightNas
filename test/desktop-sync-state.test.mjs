import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDesktopSyncState } from '../desktop/sync-state.mjs';
import { planDesktopSync } from '../desktop/sync-plan.mjs';

async function config(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(),'ln-baseline-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const stateDirectory = join(dir,'state'), syncRoot = join(dir,'sync');
  await mkdir(stateDirectory, {mode:0o700});
  await mkdir(syncRoot);
  return {stateDirectory,syncRoot,remoteIdentity:'trusted-nas/share-1'};
}
const a='a'.repeat(64), b='b'.repeat(64), c='c'.repeat(64);
const snap = files => ({complete:true,files:new Map(Object.entries(files))});
const current = snap({'notes.txt':a});

test('the last confirmed bytes survive restart but two unconfirmed edits cannot replace them',async t=>{
  const cfg=await config(t);
  const first=await createDesktopSyncState(cfg);
  const saved=await first.commitVerified({expectedRevision:null,local:current,remote:current});
  const restarted=await createDesktopSyncState(cfg);
  const pending=snap({'notes.txt':b}), other=snap({'notes.txt':c});
  const next=await restarted.commitVerified({expectedRevision:saved.revision,local:pending,remote:other});
  const reopened=await restarted.load();
  assert.equal(reopened.revision,next.revision);
  assert.equal(reopened.snapshot.files.get('notes.txt'),a);
  assert.equal(planDesktopSync({baseline:reopened.snapshot,local:pending,remote:other})[0].action,'preserve-conflict');
});

test('a stale writer, partial scan, or an active lock never replaces the baseline',async t=>{
  const cfg=await config(t);
  const state=await createDesktopSyncState(cfg);
  const old=await state.commitVerified({expectedRevision:null,local:current,remote:current});
  await assert.rejects(state.commitVerified({expectedRevision:null,local:current,remote:current}),/rescan/);
  await assert.rejects(state.commitVerified({expectedRevision:old.revision,local:{...current,complete:false},remote:current}),/complete/);
  await writeFile(join(cfg.stateDirectory,'baseline.lock'),'');
  await assert.rejects(state.commitVerified({expectedRevision:old.revision,local:current,remote:current}),/locked/);
  assert.equal((await state.load()).revision,old.revision);
});

test('different NAS identity and corrupt records are not treated as a fresh empty folder',async t=>{
  const cfg=await config(t);
  const state=await createDesktopSyncState(cfg);
  await state.commitVerified({expectedRevision:null,local:current,remote:current});
  const other=await createDesktopSyncState({...cfg,remoteIdentity:'different-nas/share'});
  await assert.rejects(other.load(),/different folder or NAS share/);
  await writeFile(join(cfg.stateDirectory,'baseline.json'),'{broken');
  await assert.rejects(state.load(),SyntaxError);
});
