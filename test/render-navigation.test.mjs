import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {ldsWorkspaceMarkup} from '../public/lds-workspace.js';

const source = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const softwareVisibilitySource = source.slice(source.indexOf('function softwareSettingsVisible()'), source.indexOf('function licenseSummary('));
const renderSource = source.slice(source.indexOf('function render(view) {'), source.indexOf('function openMigrationWizardWindow()'));

test('render updates every navigation item and reaches action binding', () => {
  const classes = () => ({values:new Map(), toggle(name, value) {this.values.set(name,value);}});
  const links = ['home','storage','files','support','lds','kubernetes'].map(view=>({
    dataset:{view},classList:classes(),attributes:{},
    setAttribute(name,value){this.attributes[name]=value;},
    querySelector(selector){return selector==='[data-premium-lock]'?this.marker:null;},
    append(marker){this.marker=marker;},
  }));
  const document = {
    querySelector(selector){return links.find(link=>selector==='#nav [data-view="'+link.dataset.view+'"]');},
    createElement(){return {dataset:{},setAttribute(){}};},
  };
  const marker = {classList:classes(),closest:()=>({setAttribute(){}})};
  const content = {dataset:{},classList:classes(),focus(){},querySelectorAll(){return [];},innerHTML:''};
  const ticketList = {}, complianceWidget = {}, ldsStatus = {};
  content.querySelector = selector => selector === '[data-support-tickets]' ? ticketList :
    selector === '[data-dashboard-compliance]' ? complianceWidget : selector === '#lds-status' && content.innerHTML.includes('id="lds-status"') ? ldsStatus : null;
  const actions = [];
  const sandbox = vm.createContext({
    state:{view:'home',uiMode:'nas',overview:{appliance:{role:'administrator'}},runtimes:{docker:{},virtualization:{},catalog:[]}},
    window:{LIGHTNAS_PRODUCT_MODE:'nas'},document,escapeHtml:String,
    $:selector=>selector==='#content'?content:marker,
    $$:()=>links,
    canView:()=>true,
    homeView:()=>'<h1>Overview</h1>',
    ldsWorkspaceMarkup,
    pageHead: title => '<h1>'+title+'</h1>',
    loadLdsStatus(target){if(!target)return; assert.equal(target,ldsStatus); actions.push('load LDS status');},
    supportPanel:()=>'<h1>Support</h1>',
    applyWorkspaceMode(){},
    applyRegionalNavigation(){},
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
  const ldsViewSource = source.slice(source.indexOf('function premiumAllowed('), source.indexOf('async function loadLdsCluster('));
  vm.runInContext(ldsViewSource + softwareVisibilitySource + renderSource+';render("home");',sandbox);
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
  actions.length = 0;
  vm.runInContext('render("lds");',sandbox);
  assert.match(content.innerHTML,/Enterprise unlocks/);
  assert.doesNotMatch(content.innerHTML,/id="lds-live-mount"/);
  assert.equal(links[4].marker.hidden,false);
  assert.match(links[4].attributes['aria-label'],/Enterprise required/);
  assert.equal(links[5].marker.hidden,false);
  assert.ok(!actions.includes('load LDS status'));

  sandbox.state.overview.appliance.premiumFeatures={distributed_lds:true};
  actions.length = 0;
  vm.runInContext('render("lds");',sandbox);
  assert.equal(links[4].marker.hidden,true);
  assert.equal(links[4].attributes['aria-label'],'LDS');
  assert.equal(links[5].marker.hidden,false);
  assert.equal(content.dataset.currentView,'lds');
  assert.match(content.innerHTML,/id="lds-cluster"/);
  assert.match(content.innerHTML,/id="lds-live-mount"/);
  assert.equal(links[3].classList.values.get('active'),false);
  assert.equal(links[4].classList.values.get('active'),true);
  assert.deepEqual(actions,['bind','sync support navigation','load support status','load LDS status']);

});
