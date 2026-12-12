import test from 'node:test';
import assert from 'node:assert/strict';
import {complianceReadiness} from '../src/compliance-readiness.mjs';
import {complianceProfiles} from '../public/compliance-profiles.js';

test('profiles produce distinct manual work and refuse unknown identifiers',()=>{
  const manuals=new Set();
  for(const id of Object.keys(complianceProfiles)){
    const report=complianceReadiness(id,{});
    const review=report.checks.find(check=>check.id==='profile-evidence');
    assert.equal(review.result,'manual-review');
    assert.match(report.scope,/No certification/);
    manuals.add(review.evidence);
  }
  assert.equal(manuals.size,Object.keys(complianceProfiles).length);
  assert.equal(complianceReadiness('__proto__',{}),null);
});

test('appliance readiness reports explicit gaps and does not leak configuration values',()=>{
  const report=complianceReadiness('hipaa',{ownerMfa:false,directTls:false,updateTrustConfigured:true,backupCount:1,activityCount:3,secret:'DO_NOT_RETURN'},()=>new Date('2026-01-01T00:00:00Z'));
  const checks=Object.fromEntries(report.checks.map(item=>[item.id,item]));
  assert.equal(checks['admin-mfa'].result,'gap');
  assert.equal(checks.transport.result,'not-verified');
  assert.equal(checks['update-trust'].result,'observed');
  assert.match(checks['backup-config'].evidence,/restores were not tested/i);
  assert.equal(checks['rest-encryption'].result,'manual-review');
  assert.equal(report.assessedAt,'2026-01-01T00:00:00.000Z');
  assert.doesNotMatch(JSON.stringify(report),/DO_NOT_RETURN/);
});

test('unavailable input stays not verified rather than pass or fail',()=>{
  const report=complianceReadiness('soc2',{backupCount:-4,activityCount:'1'});
  for(const id of ['admin-mfa','local-audit','backup-config']){
    assert.equal(report.checks.find(check=>check.id===id).result,'not-verified');
  }
});
