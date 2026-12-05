import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileAdvancedInventory,assertRawStorageOperationAllowed} from '../src/storage-inventory-scope.mjs';
const mounted=['ssd01','ssd02'].map((name,i)=>({id:name,mountPoint:'/storage/'+name,totalBytes:(i?500:800)*2**30,availableBytes:400*2**30,type:'ext4'}));
const host={environment:{rawDiskAccess:true},disks:Array.from({length:10},(_,i)=>({id:'host'+i,path:'/dev/sd'+String.fromCharCode(97+i)})),filesystems:[{device:'/dev/sda'}],pools:[{device:'/dev/sdb'}],health:[{diskId:'host0'}],attachedVolumes:[],initializationEnabled:true,shares:[]};
test('recorded LXC mismatch: ten agent host disks and zero volumes cannot override two dashboard mounts',()=>{
 const result=reconcileAdvancedInventory(host,{environment:{kind:'container',rawDiskAccess:false},disks:[],attachedVolumes:mounted});
 assert.deepEqual(result.disks,[]);assert.deepEqual(result.health,[]);assert.deepEqual(result.filesystems,[]);assert.deepEqual(result.pools,[]);
 assert.deepEqual(result.attachedVolumes.map(v=>[v.path,v.size]),[['/storage/ssd01',800*2**30],['/storage/ssd02',500*2**30]]);
 assert.equal(result.initializationEnabled,false);
});
test('missing agent environment metadata is fail closed, even if dashboard permits raw access',()=>{
 const {environment,...old}=host;
 const result=reconcileAdvancedInventory(old,{environment:{kind:'bare-metal',rawDiskAccess:true},disks:host.disks,attachedVolumes:[]});
 assert.equal(result.initializationEnabled,false);assert.deepEqual(result.disks,[]);
});
test('verified VM shows assigned devices only and refresh replaces detached mounts',()=>{
 const dashboard={environment:{kind:'vm',rawDiskAccess:true},disks:[host.disks[0]],attachedVolumes:[mounted[1]]};
 const result=reconcileAdvancedInventory(host,dashboard);
 assert.deepEqual(result.disks,[host.disks[0]]);assert.deepEqual(result.pools,[]);assert.equal(result.attachedVolumes.length,1);
 assert.equal(result.initializationEnabled,true);
});
test('root disk and dataset initialization are denied by independent web environment gate',()=>{
 for(const env of [{rawDiskAccess:false},undefined])for(const type of ['filesystem.create','pool.create','dataset.create','dataset.update'])
  assert.throws(()=>assertRawStorageOperationAllowed(type,env),e=>e.status===403);
 assert.doesNotThrow(()=>assertRawStorageOperationAllowed('pool.definition.create',{rawDiskAccess:false}));
 assert.doesNotThrow(()=>assertRawStorageOperationAllowed('filesystem.create',{rawDiskAccess:true}));
});
