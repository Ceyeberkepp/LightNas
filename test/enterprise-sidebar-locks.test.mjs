import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
test('LDS and Kubernetes show the same padlock as Support and clear it for a valid Enterprise entitlement',()=>{
  const start=app.indexOf('function syncEnterpriseNavigation()');
  const finish=app.indexOf('function syncSupportNavigation()',start);
  const supportIcon=app.slice(finish).match(/lock.textContent='([^']+)'/)[1];
  const views=['lds','kubernetes'];
  for(const view of views)assert.equal(html.match(new RegExp('data-view="'+view+'"[\\s\\S]*?data-enterprise-lock[^>]*>([^<]+)</small>'))[1],supportIcon);
  const links=Object.fromEntries(views.map(view=>{
    const lock={hidden:true};
    return [view,{dataset:{},lock,querySelector:()=>lock,setAttribute(){}}];
  }));
  const state={overview:{appliance:{enterpriseManagementExpiresAt:null}}};
  const context=vm.createContext({state,$:selector=>links[selector.split('"')[1]]});
  vm.runInContext(app.slice(start,finish),context);
  const refresh=()=>vm.runInContext('syncEnterpriseNavigation()',context);
  refresh();
  assert.ok(views.every(v=>!links[v].lock.hidden&&links[v].dataset.locked==='true'));
  state.overview.appliance.enterpriseManagementExpiresAt=new Date(Date.now()+60000).toISOString();
  refresh();
  assert.ok(views.every(v=>links[v].lock.hidden&&links[v].dataset.locked==='false'));
  state.overview.appliance.enterpriseManagementExpiresAt=new Date(0).toISOString();
  refresh();
  assert.ok(views.every(v=>!links[v].lock.hidden));
});
