import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const app = await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const ui = app.slice(app.indexOf('let enterpriseReportingPending'), app.indexOf('function softwareSummary'));
assert.match(ui,/function refreshEnterpriseReporting/);

function render(reporting, pending=false) {
  const button = {disabled:true}, status = {};
  runInNewContext(ui + '\nenterpriseReportingPending=pending;refreshEnterpriseReporting();',{
    state:{license:{enterpriseReporting:reporting}}, pending,
    $: selector => selector==='[data-enterprise-reporting]'?button:status,
  });
  return { disabled:button.disabled, text:button.textContent, status:status.textContent };
}

test('Enterprise reporting stays disabled until status verifies eligibility',()=>{
  assert.equal(render(undefined).disabled,true);
  assert.equal(render({enabled:false,available:false}).disabled,true);
  assert.deepEqual(render({enabled:false,available:true}),{
    disabled:false,text:'Turn reporting on',status:'Reporting off',
  });
});

test('an owner can opt out even if current Enterprise status is paused',()=>{
  assert.deepEqual(render({enabled:true,available:false}),{
    disabled:false,text:'Turn reporting off',status:'Reporting paused',
  });
  assert.equal(render({enabled:true,available:true},true).disabled,true);
});
