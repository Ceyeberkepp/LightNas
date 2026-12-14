import test from 'node:test';
import assert from 'node:assert/strict';
import {makeComplianceDocumentation,makeComplianceAIBrief} from '../public/compliance-documentation.js';
import {complianceReadiness} from '../src/compliance-readiness.mjs';

test('HIPAA draft carries actual statuses, references, owners to assign and recovery work', () => {
  const r = complianceReadiness('hipaa',{ownerMfa:false,backupCount:2,secret:'private-value'},()=>new Date('2026-01-01T00:00:00.000Z'));
  const doc = makeComplianceDocumentation(r);
  assert.match(doc,/2026-01-01T00:00:00.000Z/);
  assert.match(doc,/Draft for human review/);
  assert.match(doc,/164\.312/);
  assert.match(doc,/Result: Gap/);
  assert.match(doc,/Result: Not verified/);
  assert.match(doc,/test a restore/);
  assert.match(doc,/Owner \/ evidence location \/ review date: \[to be assigned\]/);
  assert.doesNotMatch(doc,/private-value|is HIPAA compliant/);
});
test('AI brief keeps manual review manual and expressly forbids fabricated proof', () => {
  const brief = makeComplianceAIBrief(complianceReadiness('ferpa',{}));
  assert.match(brief,/Result: Manual review/);
  assert.match(brief,/Do not invent/);
  assert.match(brief,/\[Needs human input\]/);
  assert.doesNotMatch(brief,/Result: Test passed/);
});
test('unknown statuses fail closed and empty snapshots do not claim compliance', () => {
  assert.match(makeComplianceDocumentation({checks:[]}),/No checks were recorded/);
  const result = makeComplianceDocumentation({checks:[{title:'New check',result:'__proto__'}]});
  assert.match(result,/Result: Not verified/);
});

test('observations still require review in both downloaded drafts', () => {
  const snapshot = {checks:[
    {title:'Local activity records',result:'observed',evidence:'Local records exist. Retention was not checked.'},
    {title:'Verified restore rehearsal',result:'test-passed',evidence:'The test copy restored successfully.'}
  ]};
  for (const make of [makeComplianceDocumentation, makeComplianceAIBrief]) {
    const draft = make(snapshot);
    const list = draft.split('## Remediation and evidence to collect')[1].split('## Draft procedures for approval')[0];
    assert.match(list, /\[ \] Local activity records: Independently validate this observation/);
    assert.match(list, /Retention was not checked/);
    assert.doesNotMatch(list, /Verified restore rehearsal|No unresolved items/);
  }
  const observedOnly = makeComplianceDocumentation({checks:snapshot.checks.slice(0,1)});
  assert.doesNotMatch(observedOnly,/No unresolved items/);
});
