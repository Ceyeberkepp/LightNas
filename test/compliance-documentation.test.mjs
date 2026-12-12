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
