import test from 'node:test';
import assert from 'node:assert/strict';
import { planDesktopSync } from '../desktop/sync-plan.mjs';

const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
const snap = files => ({complete:true, files:new Map(Object.entries(files))});
const plan = (baseline, local, remote) => planDesktopSync({baseline:snap(baseline),local:snap(local), remote:snap(remote)});
const path = 'Shared/report.txt';
test('both directions use the last known content and preserve current-byte preconditions', () => {
  assert.deepEqual(plan({[path]:a},{[path]:b},{[path]:a}), [{path,baseline:a,local:b,remote:a,action:'upload'}]);
  assert.equal(plan({[path]:a},{[path]:a},{[path]:b})[0].action,'download');
  assert.equal(plan({},{[path]:b},{})[0].action,'upload');
  assert.equal(plan({},{},{[path]:b})[0].action,'download');
  assert.equal(plan({},{[path]:b},{[path]:b})[0].action,'in-sync');
});

test('simultaneous edits and edit-versus-delete never pick a winner', () => {
  assert.equal(plan({[path]:a},{[path]:b},{[path]:c})[0].action,'preserve-conflict');
  assert.equal(plan({[path]:a},{},{[path]:c})[0].action,'preserve-conflict');
  assert.equal(plan({[path]:a},{},{[path]:a})[0].action,'review-deletion');
  assert.equal(plan({[path]:a},{[path]:a},{})[0].action,'review-deletion');
});

test('incomplete scans are not treated as a list of missing files', () => {
  assert.throws(() => planDesktopSync({baseline:snap({}), local:{...snap({}),complete:false},remote:snap({})}), /complete inventory/);
  assert.throws(() => plan({},{[path]:'123'},{}), /SHA-256/);
});

test('blocked names, divergent case or Unicode, and file-versus-directory are never written', () => {
  const outcomes = plan({}, {'../x':a, 'folder/COM1.jpg':a, 'Foo/x':a, 'Reports':a, 'café.txt':a},
    {'foo/y':a, 'Reports/child':a, ['cafe\u0301.txt']:a});
  assert.equal(outcomes.filter(x=>x.action==='review-path-collision').length,6);
  assert.equal(outcomes.filter(x=>x.action==='review-name').length,2);
});
