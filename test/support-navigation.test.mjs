import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
test('Support is a hidden standalone sidebar link immediately below Admin Center',()=>{
 assert.match(html,/<a class="foot-admin" href="#admin" data-view="admin">[^<]*<span>[^<]*<\/span>Admin Center<\/a>\s*<a class="foot-admin hidden" href="#support" data-view="support">/);
 assert.doesNotMatch(app.slice(app.indexOf('const ADMIN_CENTER_SECTIONS'),app.indexOf('function adminCenterSectionAllowed')),/\['support'/);
 assert.match(app,/state\.view === 'support' \? supportPanel\(\)/);
 assert.match(app,/if\(state\.view==='support'\)refreshSupportTickets/);
});
test('paid support navigation checks receipt entitlement and expiry before administrator override',()=>{
 const canView=app.slice(app.indexOf('function canView('),app.indexOf('function hexRgb('));
 const support=app.slice(app.indexOf('function supportPermission('),app.indexOf('async function loadSupportStatus('));
 let hidden=true;
 const context=vm.createContext({state:{overview:{appliance:{role:'administrator'}}},supportStatus:null,
  featureEnabled:()=>true,$:()=>({classList:{toggle:(_,v)=>{hidden=v;}}})});
 vm.runInContext(canView+support,context);
 const check=()=>vm.runInContext("canView('support')",context);
 assert.equal(check(),false);
 context.supportStatus={available:true,expiresAt:new Date(Date.now()+60000).toISOString()};
 assert.equal(check(),true);
 vm.runInContext('syncSupportNavigation()',context);assert.equal(hidden,false);
 context.state.overview.appliance={role:'user',permissions:['nav.admin']};
 assert.equal(check(),false);
 context.state.overview.appliance.permissions.push('settings.software.manage');
 assert.equal(check(),true);
 context.supportStatus.expiresAt=new Date(0).toISOString();
 assert.equal(check(),false);
 vm.runInContext('syncSupportNavigation()',context);assert.equal(hidden,true);
 context.state.overview.appliance={role:'administrator'};
 assert.equal(check(),false);
});
