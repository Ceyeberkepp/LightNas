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
  assert.equal(checks['local-audit'].result,'observed');
  assert.equal(checks['local-audit'].reference,'45 CFR § 164.312(b)');
  assert.match(checks['backup-config'].evidence,/restores were not tested/i);
  assert.equal(checks['rest-encryption'].result,'manual-review');
  assert.equal(report.assessedAt,'2026-01-01T00:00:00.000Z');
  assert.doesNotMatch(JSON.stringify(report),/DO_NOT_RETURN/);
});

test('unavailable input stays not verified rather than pass or fail',()=>{
  const report=complianceReadiness('baseline',{backupCount:-4,activityCount:'1'});
  for(const id of ['admin-mfa','local-audit','backup-config']){
    assert.equal(report.checks.find(check=>check.id===id).result,'not-verified');
  }
});

test('framework runs select relevant signals and never treat FERPA logs as disclosure proof', () => {
  const evidence = {ownerMfa:false, directTls:true, activityCount:7, backupCount:1, updateTrustConfigured:true};
  for (const id of ['gdpr','soc2','hipaa','fedramp','cmmc','iso27001','ferpa','publicsector']) {
    const report = complianceReadiness(id,evidence);
    assert.ok(report.checks.filter(check => check.reference && check.result === 'manual-review').length >= 2);
    assert.equal(new Set(report.checks.map(check => check.id)).size,report.checks.length);
  }
  assert.ok(!complianceReadiness('gdpr',evidence).checks.some(check => check.id === 'local-audit'));
  assert.ok(complianceReadiness('fedramp',evidence).checks.some(check => check.id === 'local-audit' && check.reference === 'AU-12'));
  assert.ok(complianceReadiness('ferpa',evidence).checks.every(check => check.result === 'manual-review'));
  assert.ok(complianceReadiness('publicsector',evidence).checks.every(check => check.result === 'manual-review'));
});

test('fix guidance is read-only and a draft backup plan never counts as protection', () => {
  const report = complianceReadiness('hipaa',{ownerMfa:false,backupCount:3});
  const checks = Object.fromEntries(report.checks.map(c => [c.id,c]));
  assert.equal(checks['admin-mfa'].action,'mfa');
  assert.match(checks['admin-mfa'].nextStep,/enroll a passkey/i);
  assert.equal(checks['backup-config'].result,'not-verified');
  assert.equal(checks['backup-config'].action,'backups');
  assert.match(checks['backup-config'].nextStep,/test a restore/);
  assert.equal(checks.transport.action,null);
  assert.match(checks['hipaa-risk'].nextStep,/risk analysis/);
  assert.equal(complianceReadiness('hipaa',{ownerMfa:true}).checks[0].action,undefined);
});
