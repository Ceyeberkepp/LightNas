import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const renderSource = source.slice(source.indexOf('function render(view) {'), source.indexOf('function openMigrationWizardWindow()'));

test('render updates every navigation item and reaches action binding', () => {
  const classes = () => ({values:new Map(), toggle(name, value) {this.values.set(name,value);}});
  const links = ['home','storage','files','support'].map(view=>({dataset:{view},classList:classes()}));
  const marker = {classList:classes(),closest:()=>({setAttribute(){}})};
  const content = {dataset:{},classList:classes(),focus(){},querySelectorAll(){return [];},innerHTML:''};
  const ticketList = {}, complianceWidget = {};
  content.querySelector = selector => selector === '[data-support-tickets]' ? ticketList :
    selector === '[data-dashboard-compliance]' ? complianceWidget : null;
  const actions = [];
  const sandbox = vm.createContext({
    state:{view:'home',uiMode:'nas',runtimes:{docker:{},virtualization:{},catalog:[]}},
    window:{LIGHTNAS_PRODUCT_MODE:'nas'},
    $:selector=>selector==='#content'?content:marker,
    $$:()=>links,
    canView:()=>true,
    homeView:()=>'<h1>Overview</h1>',
    supportPanel:()=>'<h1>Support</h1>',
    applyWorkspaceMode(){},
    bindViewActions(){actions.push('bind');},
    syncSupportNavigation(){actions.push('sync support navigation');},
    loadSupportStatus(){actions.push('load support status');},
    refreshSupportTickets(target){
      assert.equal(target,ticketList);
      actions.push('refresh tickets');
    },
    loadDashboardCompliance(target){
      assert.equal(target,complianceWidget);
      assert.ok(actions.includes('bind'));
      actions.push('load compliance');
    }
  });
  vm.runInContext(renderSource+';render("home");',sandbox);
  assert.equal(content.dataset.currentView,'home');
  assert.equal(content.innerHTML,'<h1>Overview</h1>');
  assert.deepEqual(actions,['bind','sync support navigation','load support status','load compliance']);
  assert.equal(links[0].classList.values.get('active'),true);
  assert.equal(links[1].classList.values.get('active'),false);
  assert.equal(links[2].classList.values.get('active'),false);
  assert.equal(links[3].classList.values.get('active'),false);

  actions.length = 0;
  vm.runInContext('render("support");',sandbox);
  assert.equal(content.dataset.currentView,'support');
  assert.equal(content.innerHTML,'<h1>Support</h1>');
  assert.equal(links[0].classList.values.get('active'),false);
  assert.equal(links[3].classList.values.get('active'),true);
  assert.deepEqual(actions,['bind','sync support navigation','load support status','refresh tickets']);
});
