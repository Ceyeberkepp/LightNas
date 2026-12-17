import test from 'node:test';
import assert from 'node:assert/strict';
import {dashboardNodeScope} from '../src/cluster-dashboard-scope.mjs';

const baseline = {enterprise:true,enabled:true,localNodeId:'home',nodes:[
  {id:'home',name:'LightNAS-Home'},{id:'lab',name:'LightNAS-Lab'},{id:'backup',name:'LightNAS-Backup'},
],groups:[
  {id:'lab-group',name:'Lab',members:['lab','backup','hidden','lab']},
  {id:'hidden-group',name:'Hidden',members:['hidden']},
]};
test('enabling requires both verified Enterprise and admin setting', () => {
  for (const [enterprise,enabled,availability] of [
    [false,true,'enterprise-required'],[true,false,'disabled'],['true',true,'enterprise-required'],
  ]) {
    const result = dashboardNodeScope({...baseline,enterprise,enabled,selection:{kind:'group',id:'lab-group'}});
    assert.equal(result.availability,availability);
    assert.deepEqual(result.groupOptions,[]);
    assert.deepEqual(result.nodeOptions,[]);
    assert.deepEqual(result.combinedNodeIds,['home']);
    assert.deepEqual(result.dashboardNodeIds,['home']);
  }
});
test('group selection scopes dashboard only and cannot add unauthorized members', () => {
  const result = dashboardNodeScope({...baseline,selection:{kind:'group',id:'lab-group'}});
  assert.deepEqual(result.dashboardNodeIds,['lab','backup']);
  assert.deepEqual(result.combinedNodeIds,['home','lab','backup']);
  assert.equal(result.groupOptions.length,1);
});
test('invalid or revoked node/group selections return to this NAS', () => {
  for (const selection of [{kind:'node',id:'hidden'},{kind:'group',id:'hidden-group'}]) {
    const result = dashboardNodeScope({...baseline,selection});
    assert.deepEqual(result.active,{kind:'node',id:'home'});
    assert.deepEqual(result.dashboardNodeIds,['home']);
  }
  assert.deepEqual(dashboardNodeScope({...baseline,selection:{kind:'node',id:'backup'}}).dashboardNodeIds,['backup']);
  assert.deepEqual(dashboardNodeScope({...baseline,selection:{kind:'all'}}).dashboardNodeIds,['home','lab','backup']);
});
