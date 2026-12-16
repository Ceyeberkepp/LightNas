import test from 'node:test';
import assert from 'node:assert/strict';
import {parseObservedVmAddresses,createObservedVmLookup} from '../src/observed-vm-addresses.mjs';
import {workloadInventory} from '../public/workload-inventory.js';
import {rankNavigationItems} from '../public/workspace-navigation.js';

test('VM location evidence uses only observed addresses from fixed read-only commands',async()=>{
 const records=' Interface MAC Protocol Address\n eth0 aa ipv4 10.0.0.12/24\n eth0 aa ipv6 2001:db8::12/64\n eth1 bb ipv6 fe80::1/64\n lo cc ipv4 127.0.0.1/8\n eth2 dd ipv4 999.0.0.1/24';
 assert.deepEqual(parseObservedVmAddresses(records),['10.0.0.12','2001:db8::12']);
 let calls=0;
 const lookup=createObservedVmLookup(async(program,args)=>{
  calls++; assert.equal(program,'virsh');
  if(args.includes('list'))return {stdout:'demo-vm\n--help\n'};
  assert.equal(args[3],'demo-vm');
  if(args.at(-1)==='agent')throw Error('No guest agent');
  return {stdout:records};
 });
 const [one,two]=await Promise.all([lookup(),lookup()]);
 assert.deepEqual({...one},{'demo-vm':['10.0.0.12','2001:db8::12']});
 assert.equal(one,two);assert.equal(calls,3);
 assert.equal(await lookup(),one);
});

test('inventory respects visible modules and ranks exact IPs over other results',()=>{
 const runtimes={virtualization:{provider:'libvirt',machineDetails:[{id:'v1',name:'Application VM'}]},
  containers:{containers:[{id:'c1',name:'Container One',ipv4:'10.0.0.12'}]},
  docker:{containers:[{name:'lightnas-app-demo',managed:true,catalogId:'demo'}]},catalog:[{id:'demo',name:'Demo app'}]};
 const vmAddresses={'Application VM':['10.0.0.90','2001:db8::20']};
 const rows=workloadInventory({runtimes,vmAddresses,allowed:k=>k==='vms'});
 assert.deepEqual(rows.map(r=>r.id),['v1']);
 const all=workloadInventory({runtimes,vmAddresses,allowed:()=>true});
 const options=all.map(r=>({label:r.name,group:r.group,addresses:r.ips}));
 assert.equal(rankNavigationItems(options,'10.0.0.12')[0].label,'Container One');
 assert.equal(rankNavigationItems(options,'2001:DB8::20')[0].label,'Application VM');
 assert.equal(rankNavigationItems(options,'application')[0].label,'Application VM');
 assert.ok(all.some(r=>r.kind==='app'&&r.name==='Demo app'));
});
