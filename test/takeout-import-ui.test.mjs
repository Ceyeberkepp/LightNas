import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {bindTakeoutImport, takeoutImportMarkup} from '../public/takeout-import-ui.js';

const endpoint = '/api/photos/import/takeout';
const snapshot = state => ({available:true,state,id:'job-id',counts:{copied:3,unchanged:2,conflicts:1,skipped:0}});

function fixture(respond, confirm) {
  const calls = [];
  const nodes = Object.fromEntries(['status','counts','error','start','stop','refresh'].map(name => [name,{
    hidden:false, addEventListener(_,fn) { this.click=fn; },
  }]));
  const panel = {isConnected:true,querySelector: selector => nodes[selector.slice(14,-1)]};
  bindTakeoutImport(panel, async (path, options={}) => {
    calls.push([path, options.body ? JSON.parse(options.body) : null]);
    return respond(path);
  },confirm);
  return {panel,nodes,calls};
}

test('import starts only on confirmation and stops the displayed job without submitting paths', async () => {
  let state='idle', approve=false;
  const {nodes,calls,panel}=fixture(path => {
    if(path===endpoint+'/start') state='running';
    if(path===endpoint+'/cancel') state='cancelled';
    return snapshot(state);
  },()=>approve);
  await settle();
  assert.equal(nodes.start.hidden,false);
  assert.equal(nodes.stop.hidden,true);
  nodes.start.click();
  assert.equal(calls.length,1);
  approve=true;
  nodes.start.click();
  nodes.start.click();
  await settle();
  assert.equal(nodes.start.hidden,true);
  assert.equal(nodes.stop.hidden,false);
  assert.match(nodes.counts.textContent,/3 copied/);
  nodes.stop.click();
  await settle();
  assert.deepEqual(calls,[
    [endpoint,null],[endpoint+'/start',{confirm:true}],[endpoint,null],
    [endpoint+'/cancel',{confirm:true,id:'job-id'}],[endpoint,null],
  ]);
  assert.match(nodes.status.textContent,/already copied were kept/);
  panel.isConnected=false;
});

test('unconfigured imports expose no start or stop controls', async () => {
  const {nodes,calls}=fixture(()=>({available:false,state:'not-configured'}),()=>true);
  await settle();
  assert.match(nodes.status.textContent,/Not configured/);
  assert.equal(nodes.start.hidden,true);
  assert.equal(nodes.stop.hidden,true);
  nodes.start.click();
  nodes.stop.click();
  assert.deepEqual(calls,[[endpoint,null]]);
});

test('lost action response reconciles through GET without replaying a mutation', async () => {
  let state='idle';
  const {nodes,calls,panel}=fixture(path=>{
    if(path===endpoint+'/start') {state='completed';throw Error('connection reset');}
    return snapshot(state);
  },()=>true);
  await settle();
  nodes.start.click();
  await settle();
  assert.match(nodes.status.textContent,/Import complete/);
  assert.match(nodes.error.textContent,/Could not confirm/);
  assert.deepEqual(calls,[[endpoint,null],[endpoint+'/start',{confirm:true}],[endpoint,null]]);
  panel.isConnected=false;
  assert.match(takeoutImportMarkup(),/role="status"/);
});
