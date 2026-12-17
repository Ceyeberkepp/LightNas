import test from 'node:test';
import assert from 'node:assert/strict';
import {buildClusterWorkspace} from '../src/cluster-workspace.mjs';

const base={enterprise:true,enabled:true,localNodeId:'local',nodes:[
  {id:'local',name:'LightNAS Home'},{id:'lab',name:'LightNAS Lab'},{id:'backup',name:'LightNAS Backup'},
],groups:[{id:'lab-group',name:'Lab',members:['lab','backup','no-access']}],
  now:120,maxAgeMs:50,snapshots:['local','lab','backup','no-access'].map(nodeId=>({
    nodeId,observedAt:100,vms:[{id:'101',name:'web'}],containers:[],apps:[{id:'photos',name:'Photos'}],
  }))};
test('selecting a node or group only scopes the Dashboard',()=>{
  const first=buildClusterWorkspace({...base,selection:{kind:'node',id:'lab'}});
  const second=buildClusterWorkspace({...base,selection:{kind:'group',id:'lab-group'}});
  assert.deepEqual(first.dashboard.workloads.vms.map(row=>row.nodeId),['lab']);
  assert.deepEqual(second.dashboard.workloads.vms.map(row=>row.nodeId),['lab','backup']);
  assert.deepEqual(first.global,second.global);
  assert.deepEqual(first.global.workloads.apps.map(row=>row.nodeId),['local','lab','backup']);
});
test('hiding Nodes is only a navigation preference, separate from cluster license',()=>{
  const input={...base,selection:{kind:'node',id:'lab'}};
  const visible=buildClusterWorkspace(input);
  const hidden=buildClusterWorkspace({...input,hiddenSidebar:['nodes','apps']});
  assert.ok(visible.sidebar);
  assert.equal(hidden.sidebar,null);
  assert.equal(hidden.availability,'enabled');
  assert.deepEqual(hidden.dashboard,visible.dashboard);
  assert.deepEqual(hidden.global,visible.global);
});
test('revocation clears remote inventory and falls back to this NAS',()=>{
  const result=buildClusterWorkspace({...base,enterprise:false,selection:{kind:'node',id:'lab'}});
  assert.equal(result.sidebar,null);
  assert.deepEqual(result.dashboard.scope,{kind:'node',id:'local'});
  assert.deepEqual(result.global.nodes.map(row=>row.nodeId),['local']);
  assert.deepEqual(result.global.workloads.vms.map(row=>row.nodeId),['local']);
});
