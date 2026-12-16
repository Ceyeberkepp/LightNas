import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {supportQueueMarkup} from '../public/support-workspace.js';
import {supportText} from '../public/support-language.js';

const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
const app=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
test('Support starts as a standalone sidebar link immediately below Admin Center',()=>{
 assert.match(html,/<a class="foot-admin" href="#admin" data-view="admin">[^<]*<span>[^<]*<\/span>Admin Center<\/a>\s*<a class="foot-admin hidden" href="#support" data-view="support">/);
 assert.doesNotMatch(app.slice(app.indexOf('const ADMIN_CENTER_SECTIONS'),app.indexOf('function adminCenterSectionAllowed')),/\['support'/);
 assert.match(app,/state\.view === 'support' \? supportPanel\(\)/);
 assert.match(app,/if\(state\.view==='support'\)refreshSupportTickets/);
});
test('authorized Community users see a locked item and signed support unlocks tickets',()=>{
 const canView=app.slice(app.indexOf('function canView('),app.indexOf('function hexRgb('));
 const support=app.slice(app.indexOf('function supportPermission('),app.indexOf('async function refreshSupportTickets('));
 const staticHelpers=support.slice(0,support.indexOf('async function loadSupportStatus('));
 const panel=support.slice(support.indexOf('function supportPanel()'));
 let hidden=true;
 const lock={hidden:true};
 const link={dataset:{},classList:{toggle:(_,v)=>{hidden=v;}},setAttribute(){},querySelector:()=>lock};
 const context=vm.createContext({state:{overview:{appliance:{role:'administrator'}}},supportStatus:null,
  featureEnabled:()=>true,$:()=>link,pageHead:()=>'',supportQueueMarkup,supportText,currentRegional:()=>({language:'es-MX'})});
 vm.runInContext(canView+staticHelpers+panel,context);
 const check=()=>vm.runInContext("canView('support')",context);
 const refresh=()=>vm.runInContext('syncSupportNavigation()',context);
 const page=()=>vm.runInContext('supportPanel()',context);
 assert.equal(check(),true);
 assert.equal(refresh(),false);
 assert.equal(hidden,false);
 assert.equal(lock.hidden,false);
 assert.doesNotMatch(page(),/data-support-ticket/);
 context.supportStatus={available:true,expiresAt:new Date(Date.now()+60000).toISOString(),configured:true};
 assert.equal(refresh(),true);
 assert.equal(lock.hidden,true);
 assert.match(page(),/data-support-ticket/);
 assert.match(page(),/Nueva solicitud/);
 context.state.overview.appliance={role:'user',permissions:['nav.admin','nav.support']};
 assert.equal(check(),false);
 refresh();assert.equal(hidden,true);
 context.state.overview.appliance.permissions.push('settings.software.manage');
 assert.equal(check(),true);
 context.supportStatus.expiresAt=new Date(0).toISOString();
 assert.equal(refresh(),false);
 assert.equal(hidden,false);
 assert.doesNotMatch(page(),/data-support-ticket/);
});
