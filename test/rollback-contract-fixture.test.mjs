import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateRollbackFixture as evaluate} from '../test-support/rollback-contract-fixture.mjs';
function fixture(){
  const old='a'.repeat(64), next='b'.repeat(64);
  const contract=artifactSha256=>({contractVersion:1,artifactSha256,
    stores:{accounts:{reads:['synthetic-a'],writes:'synthetic-a'}, protection:{reads:['synthetic-p'],writes:'synthetic-p'}}});
  return {expectedStores:['accounts','protection'],inventory:{accounts:'synthetic-a',protection:'synthetic-p'},
    previous:contract(old),candidate:contract(next),previousDigest:old,candidateDigest:next};
}
test('same format yields only a compatibility claim, never migration permission',()=>{
  assert.deepEqual(evaluate(fixture()),{compatible:true,reason:'same-format-claim-only',migrationAllowed:false});
});
for(const [name,reason,alter] of [
  ['missing manifest claim','missing-or-unknown-contract',f=>delete f.candidate],
  ['unexpected contract version','missing-or-unknown-contract',f=>f.candidate.contractVersion=2],
  ['wrong verified artifact digest','artifact-mismatch',f=>f.candidateDigest='c'.repeat(64)],
  ['missing durable store','unknown-inventory',f=>delete f.inventory.protection],
  ['unexpected durable store','unknown-inventory',f=>f.inventory.newStore='other'],
  ['unknown store contract','missing-or-unknown-contract',f=>f.candidate.stores.newStore={reads:['other'],writes:'other'}],
  ['unbounded format declarations','unknown-format-claim',f=>f.candidate.stores.accounts.reads=Array(17).fill('synthetic-a')],
  ['candidate cannot read existing state','resident-format-unreadable',f=>f.candidate.stores.accounts={reads:['other'],writes:'other'}],
  ['previous release cannot read existing state','resident-format-unreadable',f=>f.previous.stores.accounts={reads:['other'],writes:'other'}],
  ['format conversion even with readable old data','format-change-needs-separate-migration',f=>f.candidate.stores.accounts={reads:['synthetic-a','other'],writes:'other'}],
]){
  test('refuses '+name,()=>{const f=fixture();alter(f);assert.deepEqual(evaluate(f),{compatible:false,reason,migrationAllowed:false});});
}
