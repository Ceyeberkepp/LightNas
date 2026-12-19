import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const app=readFileSync(new URL('../public/app.js', import.meta.url),'utf8');
const source=app.slice(app.indexOf('let licenseScreenRevision = 0;'),app.indexOf('let lastBranding = null;'));
const active={appliance:{enterpriseManagementExpiresAt:'2099-01-01T00:00:00Z',brandingUnlocked:true}};
const community={appliance:{enterpriseManagementExpiresAt:null,brandingUnlocked:false}};

function fixture(request) {
  const state={view:'admin',adminSection:'settings',overview:active,license:{edition:'enterprise'}};
  const fields=new Map();
  const renders=[];
  const key={value:'synthetic license input'};
  const context=vm.createContext({
    state,request,lastBranding:active,window:{},document:{hidden:false},
    $(selector){
      if(selector==='#console')return {classList:{contains:()=>false}};
      if(selector.includes('name="licenseKey"'))return key;
      if(selector.includes('data-settings-tab'))return null;
      if(!fields.has(selector))fields.set(selector,{});
      return fields.get(selector);
    },
    settingsPermission:()=>true,
    render(view){renders.push(view);key.value='';},
    applyApplianceBranding(appliance){context.lastBranding=appliance;},
    syncEnterpriseNavigation(){},
  });
  vm.runInContext(source,context);
  return {state,key,fields,renders,context,refresh:context.refreshActiveEnterprise};
}

test('refreshing Enterprise status relocks Settings in place and preserves typed key',async()=>{
  const f=fixture(async path=>path==='/api/overview'?community:{edition:'community',verified:true});
  await f.refresh();
  assert.equal(f.state.overview,community);
  assert.equal(f.state.license.edition,'community');
  assert.equal(f.fields.get('[data-license-live="edition"]').textContent,'Community');
  assert.equal(f.key.value,'synthetic license input');
  assert.deepEqual(f.renders,['admin']);
});
test('network failure does not discard the current Enterprise display',async()=>{
  const f=fixture(async()=>{throw Error('offline');});
  await f.refresh();
  assert.equal(f.state.overview,active);
  assert.equal(f.state.license.edition,'enterprise');
  assert.deepEqual(f.renders,[]);
});
test('an earlier poll cannot overwrite a later license action',async()=>{
  let resolve;
  const f=fixture(()=>new Promise(ok=>{resolve=ok;}));
  const pending=f.refresh();
  vm.runInContext('licenseScreenRevision++',f.context);
  resolve(community);
  await pending;
  assert.equal(f.state.overview,active);
  assert.equal(f.state.license.edition,'enterprise');
  assert.deepEqual(f.renders,[]);
});
