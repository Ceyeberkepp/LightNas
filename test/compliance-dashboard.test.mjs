import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboardComplianceSummary} from '../public/compliance-dashboard.js';
import {readFile} from 'node:fs/promises';

test('host evidence counts never turn guest inventory into compliance results',()=>{
  const report={checks:['observed','gap','manual-review','not-verified','future-status'].map(result=>({result}))};
  const summary=dashboardComplianceSummary(report,{virtualization:{machineDetails:[{},{}]},containers:{containers:[{}]}});
  assert.deepEqual(summary.tally,{observed:1,gap:1,review:3});
  assert.equal(summary.observedPct,20);
  assert.equal(summary.gapEndPct,40);
  assert.equal(summary.vmUnassessed,2);
  assert.equal(summary.containerUnassessed,1);
});

test('report unavailable and empty guest inventory remain distinct',()=>{
  const missing=dashboardComplianceSummary(null,{virtualization:{machineDetails:[]}});
  assert.equal(missing.hasChecks,false);
  assert.equal(missing.vmUnassessed,0);
  assert.equal(missing.containerUnassessed,null);
});

test('dashboard renders an admin-only compliance summary in place of onboarding',async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const panel=app.slice(app.indexOf('function dashboardCompliancePanel'),app.indexOf('function homeView'));
  assert.match(panel,/Compliance status/);
  assert.match(panel,/role === 'administrator'/);
  assert.match(panel,/Storage needs attention/);
  assert.match(app,/\$\{dashboardCompliancePanel\(\)\}/);
  assert.doesNotMatch(app,/Getting things done/);
});
