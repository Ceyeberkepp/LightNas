import test from 'node:test';
import assert from 'node:assert/strict';
import {planMigration} from '../src/migration-planner.mjs';
import {addLocalLinkEvidence} from '../src/migration-local-link-review.mjs';

const plan=(target='prod.120')=>planMigration({source:'vmware',
  items:[{id:'net1',name:'Production',type:'network'}],mappings:{net1:{target}}});

test('shows locally observed link evidence but leaves the migration blocked',async()=>{
  const review=await addLocalLinkEvidence(plan(),async()=>[{ifname:'prod.120', flags:['UP','LOWER_UP'], mtu:9000,
    linkinfo:{info_kind:'vlan',info_data:{id:120}}}]);
  assert.deepEqual(review.steps[0].localLinkEvidence,{
    state:'interface-observed',kind:'vlan',mtu:9000,vlan:120,scope:'local-appliance',connectivityVerified:false});
  assert.equal(review.steps[0].status,'needs-live-network-check');
  assert.equal(review.migrationStarted,false);
  assert.deepEqual(review.blockers,['net1']);
});

test('differentiates missing, down, carrier unconfirmed and unavailable',async()=>{
  for(const [links,state] of [
    [[{ifname:'other'}],'interface-not-found'],
    [[{ifname:'prod.120',flags:[]}],'interface-down'],
    [[{ifname:'prod.120',flags:['UP']}],'link-unconfirmed'],
    [[{ifname:'prod.120'},{ifname:'prod.120'}],'inventory-unavailable'],
    [null,'inventory-unavailable'],
  ]){
    const result=await addLocalLinkEvidence(plan(),async()=>{if(!links)throw Error('private failure');return links;});
    assert.equal(result.steps[0].localLinkEvidence.state,state);
    assert.equal(result.steps[0].localLinkEvidence.connectivityVerified,false);
    assert.deepEqual(result.blockers,['net1']);
  }
});

test('does not read the host for an unmapped or workload-only plan',async()=>{
  let calls=0;
  const observe=async()=>{calls++;return [];};
  await addLocalLinkEvidence(plan(''),observe);
  await addLocalLinkEvidence(planMigration({source:'vmware',items:[{id:'vm1',name:'VM 1',type:'vm'}]}),observe);
  assert.equal(calls,0);
});
