import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {dashboardComplianceSummary, workloadStatusRing} from '../public/compliance-dashboard.js';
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


test('each status ring uses the same inventory denominator and can contain both workload types',()=>{
  assert.deepEqual(workloadStatusRing(5,10,100),{vm:5,container:10,total:15,vmPct:5,containerPct:10});
  assert.deepEqual(workloadStatusRing(7,null,null),{vm:7,container:null,total:null,vmPct:0,containerPct:0});
  assert.deepEqual(workloadStatusRing(null,null,100),{vm:null,container:null,total:null,vmPct:0,containerPct:0});
});

test('markup has a ring for each status and one workload color key',async()=>{
  const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const render=app.slice(app.indexOf('function dashboardComplianceContent'),app.indexOf('function dashboardCompliancePanel'));
  for(const status of ['Passed','Failed','Needs review']) assert.ok(render.includes("chart('"+status+"'"));
  assert.match(render,/ln-compliance-key/);
  assert.match(render,/stroke-dashoffset/);
});

test('Compliance stays visible but locked for Community and requires admin plus its entitlement to scan', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const appliance = {role:'administrator',premiumFeatures:{}};
  const state = {overview:{appliance},adminSection:'general'};
  const ctx = vm.createContext({state,canView:()=>true,escapeHtml:String,complianceProfiles:{baseline:{label:'Baseline'}}});
  const premium = app.slice(app.indexOf('function premiumAllowed('), app.indexOf('function syncPremiumNavigation('));
  const admin = app.slice(app.indexOf('const ADMIN_CENTER_SECTIONS'), app.indexOf('function appThumbnail'));
  vm.runInContext(premium + admin,ctx);
  const render = () => vm.runInContext('adminView()',ctx);
  const general = render();
  assert.match(general,/data-admin-section="general">General<\/button>\s*<button[^>]*data-admin-section="compliance">Compliance<\/button>/);
  assert.match(general,/🔒 Compliance/);
  assert.match(general,/data-admin-section="compliance">Open compliance<\/button>/);
  state.adminSection='compliance';
  assert.match(render(),/data-admin-content="compliance"[\s\S]*Enterprise unlocks/);
  assert.doesNotMatch(render(),/data-compliance-scan/);
  appliance.premiumFeatures={branding:true};
  assert.doesNotMatch(render(),/data-compliance-scan/);
  appliance.premiumFeatures={compliance_assessments:true};
  assert.match(render(),/data-admin-content="compliance"[\s\S]*data-compliance-scan/);
  appliance.premiumFeatures={};
  assert.doesNotMatch(render(),/data-compliance-scan/);
  appliance.premiumFeatures={compliance_assessments:true};
  appliance.role='operator';
  assert.doesNotMatch(render(),/data-admin-section="compliance"|data-compliance-scan/);
});
