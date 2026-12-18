import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const app = await readFile(new URL('../public/app.js',import.meta.url),'utf8');
const source = app.slice(app.indexOf('function softwareSettingsVisible()'),app.indexOf('function settingsSectionCollapsed'));
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(view='admin', adminSection='settings') {
  const state={view,adminSection},fields={},draws=[],pending=[];
  const input={value:''};
  const context=vm.createContext({state,
    render:view=>draws.push(view),
    $:selector=>selector.includes('input') ? input : fields[selector] ||= {},
    request:path=>new Promise((resolve,reject)=>pending.push({path,resolve,reject})),
  });
  vm.runInContext(source,context);
  return {state,fields,draws,pending,input,load:context.loadSoftwareAndLicense,summary:context.licenseSummary};
}

test('Admin Center shows verified edition and instance on first load without waiting for software',async()=>{
  const f=fixture();
  assert.equal(f.summary(null).verification,'Loading…');
  const pending=f.load();
  assert.equal(f.load(),pending);
  assert.deepEqual(f.pending.map(p=>p.path),['/api/license','/api/software']);
  f.pending[0].resolve({edition:'enterprise',verified:true,serverConfigured:true,instanceId:'fixture-instance'});
  await flush();
  assert.equal(f.fields['[data-license-status="verification"]'].textContent,'Verified');
  assert.equal(f.fields['[data-license-status="instance"]'].textContent,'fixture-instance');
  f.pending[1].resolve({version:'0.12.0'});
  await pending;
  assert.deepEqual(f.draws,[]);
  assert.equal(f.fields['[data-software-status="version"]'].textContent,'0.12.0');
});

test('failed license retrieval remains distinct from Community or unconfigured',async()=>{
  const f=fixture('settings');
  const pending=f.load();
  f.pending[0].reject(new Error('Unavailable'));
  f.pending[1].resolve({version:'0.12.0'});
  await pending;
  assert.equal(f.fields['[data-license-status="edition"]'].textContent,'Unavailable');
  assert.equal(f.fields['[data-license-status="verification"]'].textContent,'Unavailable');
  assert.deepEqual(f.draws,[]);
});

test('older responses never overwrite a newer check or redraw a different route',async()=>{
  const f=fixture();
  const stale=f.load(), current=f.load(true);
  f.state.adminSection='users';
  f.pending[2].resolve({edition:'enterprise',verified:true});
  f.pending[3].resolve({});
  await current;
  f.pending[0].resolve({edition:'community'});
  f.pending[1].resolve({});
  await stale;
  assert.equal(f.state.license.edition,'enterprise');
  assert.deepEqual(f.draws,[]);
});

test('background settings lookup does not erase a key being typed',async()=>{
  const f=fixture();
  const pending=f.load();
  f.input.value='typed-data';
  f.pending[0].resolve({edition:'community',serverConfigured:true});
  f.pending[1].resolve({});
  await pending;
  assert.equal(f.fields['[data-license-status="verification"]'].textContent,'Not activated');
  assert.deepEqual(f.draws,[]);
  assert.equal(f.input.value,'typed-data');
});

for (const overviewFails of [false,true]) test(
  overviewFails ? 'successful verification survives an overview error and clears stale unlocks'
    : 'submitting a license keeps Settings selected and blocks duplicate verification across remounts', async () => {
  const state={view:'admin',adminSection:'settings',software:{version:'test'},
    overview:{appliance:{deviceName:'keep-name',premiumFeatures:{branding:true}}}};
  const navigation=[];
  const rendered=[], messages=[], supportRefresh=[], fields={};
  const makeForm=(key)=>({error:{textContent:'old error'},button:{disabled:false},isConnected:true,elements:{licenseKey:{value:key}},
    reset(){this.elements.licenseKey.value='';},
    addEventListener(kind,fn){assert.equal(kind,'submit');this.submit=fn;}});
  const target=makeForm('fixture-key');
  let visible=target, finishVerification, posts=0;
  const context=vm.createContext({
    state,
    $:(selector,root)=>selector==='[data-license-form]' ? visible
      : selector==='.form-error' ? root.error
      : selector==='button[type="submit"]' ? root.button : fields[selector] ||= {},
    request:async (path,options)=>{
      if (path === '/api/license/verify') {
        assert.equal(options.method,'POST');
        posts++;
        return new Promise(resolve=>{finishVerification=resolve;});
      }
      if (path === '/api/overview') {
        if (overviewFails) throw new Error('Fixture overview unavailable');
        return {appliance:{deviceName:'keep-name',premiumFeatures:{distributed_lds:true}}};
      }
      if (path === '/api/license') return {edition:'enterprise',verified:true,instanceId:'test-instance'};
      assert.equal(path,'/api/software');
      return {version:'0.12.0'};

    },
    render:view=>rendered.push(view), toast:message=>messages.push(message),
    syncPremiumNavigation:()=>navigation.push({...state.overview.appliance.premiumFeatures}),
    resetSupportStatus:()=>supportRefresh.push('reset'),
    loadSupportStatus:async force=>supportRefresh.push(force)
  });
  const begin=app.indexOf("  $('[data-license-form]', $('#content'))?.addEventListener('submit'");
  const end=app.indexOf("  $('[data-action=\"open-logs-modal\"]'",begin);
  assert.ok(begin>=0 && end>begin);
  vm.runInContext(source+app.slice(begin,end),context);
  const submission=target.submit({currentTarget:target,preventDefault(){}});
  assert.equal(target.button.disabled,true);
  assert.equal(vm.runInContext('licenseVerificationPending',context),true);
  target.isConnected=false;
  visible=makeForm('next-key');
  vm.runInContext(app.slice(begin,end),context);
  await visible.submit({currentTarget:visible,preventDefault(){}});
  assert.equal(posts,1);
  visible.button.disabled=true;
  finishVerification({edition:'enterprise',verified:true});
  await submission;
  assert.equal(visible.button.disabled,false);
  assert.equal(visible.elements.licenseKey.value,'next-key');
  assert.equal(state.adminSection,'settings');
  await flush();
  assert.deepEqual(rendered,[]);
  assert.deepEqual(supportRefresh,['reset',true]);
  assert.equal(fields['[data-license-status="verification"]'].textContent,'Verified');
  assert.equal(fields['[data-license-status="instance"]'].textContent,'test-instance');
  assert.equal(state.license.verified,true);
  assert.equal(target.elements.licenseKey.value,'');
  assert.deepEqual(navigation,overviewFails ? [{}] : [{distributed_lds:true}]);
  assert.equal(state.overview.appliance.deviceName,'keep-name');
  assert.equal(target.error.textContent,'');
  assert.deepEqual(messages,[overviewFails
    ? 'LightNAS enterprise edition verified. Feature status could not refresh.'
    : 'LightNAS enterprise edition verified.']);
});
