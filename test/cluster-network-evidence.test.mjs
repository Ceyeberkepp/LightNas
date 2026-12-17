import test from 'node:test';
import assert from 'node:assert/strict';
import {CLUSTER_NETWORK_REVIEW_PATH, createClusterNetworkEvidenceView, renderClusterNetworkEvidence} from '../public/cluster-network-evidence.js';

function fixture() {
  const doc = {createElement(tag) {
    return {tag, ownerDocument:doc, children:[], attrs:{}, style:{}, textContent:'',
      append(...elements) { this.children.push(...elements); },
      replaceChildren(...elements) { this.children = elements; },
      setAttribute(key,value) { this.attrs[key] = value; },
      set innerHTML(_) { throw Error('Must use text nodes for observation values'); }};
  }};
  const root = doc.createElement('section');
  const flatten = (node = root) => [node,...node.children.flatMap(n=>flatten(n))];
  return {root,flatten,text:()=>flatten().map(n=>n.textContent)};
}

test('shows each node separately and explains matching, stale or mismatched evidence', () => {
  const {root,text,flatten} = fixture();
  renderClusterNetworkEvidence(root,{evidenceOnly:true,nodes:[
    {nodeId:'East',networks:[{vnetId:'data',zoneId:'corp',state:'inventory-matches',reason:'destination-observation-matches'}]},
    {nodeId:'West',networks:[
      {vnetId:'data',zoneId:'corp',state:'needs-inventory',reason:'destination-observation-stale'},
      {vnetId:'voice',zoneId:'corp',state:'blocked',reason:'encapsulation-mismatch'},
    ]},
    {nodeId:'Branch',networks:[]},
  ]});
  for (const item of ['East','West','Matches declared network','Observation out of date',
      'Network type or VLAN/VNI does not match','No networks declared for this node']) {
    assert.ok(text().includes(item),item);
  }
  assert.ok(flatten().filter(n=>n.tag==='th').every(n=>n.attrs.scope==='col'));
  assert.ok(!flatten().some(n=>['a','button','form'].includes(n.tag)));
});

test('malformed or duplicate evidence clears an earlier render', () => {
  const {root,text,flatten} = fixture();
  const node = {nodeId:'Old',networks:[]};
  renderClusterNetworkEvidence(root,{evidenceOnly:true,nodes:[node]});
  assert.ok(text().includes('Old'));
  for (const bad of [null,{evidenceOnly:false,nodes:[node]},{evidenceOnly:true,nodes:[node,node]}]) {
    renderClusterNetworkEvidence(root,bad);
    assert.ok(!text().includes('Old'));
    assert.ok(text().includes('Cluster network evidence is unavailable.'));
    assert.equal(flatten().find(n=>n.attrs.role==='status')?.tag,'p');
  }
});

test('inconsistent statuses stay unverified and identifiers render as text', () => {
  const {root,text,flatten} = fixture();
  const literal = '<fake node>';
  renderClusterNetworkEvidence(root,{evidenceOnly:true,nodes:[{nodeId:literal,networks:[
    {vnetId:'data',zoneId:'corp',state:'inventory-matches',reason:'encapsulation-mismatch'},
  ]}]});
  assert.ok(text().includes(literal));
  assert.ok(text().includes('Unverified'));
  assert.ok(!flatten().some(n=>n.tag==='fake'));
  assert.ok(!text().includes('Matches declared network'));
});

const response = nodeId => ({status:200,json:async()=>({evidenceOnly:true,nodes:[{nodeId,networks:[]}]})});
const tick = () => new Promise(resolve => setImmediate(resolve));

test('refresh only reads the fixed route and a denial clears prior evidence', async () => {
  const {root,text} = fixture();
  const calls = [];
  const view = createClusterNetworkEvidenceView(root,async (path,options) => {
    calls.push([path,options]);
    return calls.length === 1 ? response('First') : {status:403,json:()=>assert.fail('Denied body must not be parsed')};
  });
  await view.refresh();
  assert.ok(text().includes('First'));
  await view.refresh();
  assert.ok(!text().includes('First'));
  assert.equal(calls[0][0],CLUSTER_NETWORK_REVIEW_PATH);
  assert.deepEqual(Object.keys(calls[0][1]).sort(),['cache','method','redirect','signal']);
  assert.equal(calls[0][1].method,'GET');
  assert.equal(calls[0][1].redirect,'error');
});

test('out-of-order replies and logout cannot restore stale evidence', async () => {
  const {root,text} = fixture();
  const calls = [];
  const view = createClusterNetworkEvidenceView(root, (_,options) =>
    new Promise(resolve => calls.push({resolve, signal:options.signal})));
  const a = view.refresh();
  await tick();
  const b = view.refresh();
  await tick();
  assert.equal(calls[0].signal.aborted,true);
  calls[1].resolve(response('New'));
  await b;
  calls[0].resolve(response('Old'));
  await a;
  assert.ok(text().includes('New') && !text().includes('Old'));
  const c = view.refresh();
  await tick();
  view.close();
  calls[2].resolve(response('Signed out'));
  await c;
  await view.refresh();
  assert.equal(calls.length,3);
  assert.deepEqual(root.children,[]);
});

test('a reader that ignores abort cannot keep the view waiting indefinitely', async () => {
  const {root,text} = fixture();
  let signal;
  const view = createClusterNetworkEvidenceView(root, (_,options) => {
    signal = options.signal;
    return new Promise(() => {});
  }, {deadlineMs:5});
  await view.refresh();
  assert.equal(signal.aborted,true);
  assert.ok(text().includes('Cluster network evidence is unavailable.'));
});
