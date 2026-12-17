import test from 'node:test';
import assert from 'node:assert/strict';
import {projectClusterInventory} from '../src/cluster-inventory-view.mjs';
const nodes = [{id:'local',name:'LightNAS Home'},{id:'lab',name:'LightNAS Lab'}];
const snapshot = (nodeId,observedAt=1000)=>({nodeId,observedAt,
  vms:[{id:'101',name:'web-01',apiUrl:'https://must-not-leak.test/'}],containers:[],apps:[]});
const project=(snapshots)=>projectClusterInventory({nodes,snapshots,now:1100,maxAgeMs:500});

test('the same ID and name on two nodes stay separate; unauthorized nodes never appear',()=>{
  const result=project([snapshot('local'),snapshot('lab'),snapshot('hidden')]);
  assert.equal(result.complete,true);
  assert.deepEqual(result.workloads.vms.map(row=>row.nodeName),['LightNAS Home','LightNAS Lab']);
  assert.notEqual(result.workloads.vms[0].key,result.workloads.vms[1].key);
  assert.ok(result.workloads.vms.every(row=>!('apiUrl' in row)));
});

test('stale or missing node inventory is not displayed as zero workloads',()=>{
  for (const state of ['stale','missing','unverified']) {
    const extra=state==='stale'?[snapshot('lab',100)]:state==='unverified'?[snapshot('lab',2000)]:[];
    const result=project([snapshot('local'),...extra]);
    assert.equal(result.complete,false);
    assert.equal(result.nodes[1].inventory,state);
    assert.equal(result.nodes[1].counts,null);
    assert.equal(result.workloads.vms.length,1);
  }
});

test('partial or ambiguous snapshots are withheld without hiding fresh nodes',()=>{
  const bad={...snapshot('lab'),apps:undefined};
  const collision={...snapshot('lab'),vms:[{id:'101',name:'a'},{id:'101',name:'b'}]};
  for(const supplied of [[bad],[collision],[snapshot('lab'),snapshot('lab')]]){
    const result=project([snapshot('local'),...supplied]);
    assert.equal(result.nodes[1].counts,null);
    assert.equal(result.nodes[1].inventory,supplied.length===2?'unverified':'incomplete');
    assert.equal(result.workloads.vms.length,1);
  }
});
