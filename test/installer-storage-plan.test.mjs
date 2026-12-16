import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewInstallerStoragePlan} from '../src/installer-storage-plan.mjs';

const size=10*1024**3;
const data=(id,path,extra={})=>({id,serial:id,path,size,system:false,readOnly:false,children:[],mounts:[],holders:[],signatures:[],...extra});
const hardware=(disks,extra={})=>({environment:{rawDiskAccess:true},initializationEnabled:true,filesystems:[],disks,...extra});
const saved=(drives,profile='raid1')=>({filesystem:'btrfs',profile,drives:drives.map(d=>({serial:d.serial,wwn:d.wwn,size:d.size,path:d.path}))});

test('uses stable identities after device paths change, without creating or approving a job',()=>{
 const a=data('a','/dev/vdb');const b=data('b','/dev/vdc');
 const result=reviewInstallerStoragePlan(saved([a,b]),hardware([{...a,path:'/dev/vdd'},{...b,path:'/dev/vde'}]));
 assert.deepEqual(result,{status:'ready',proposal:{type:'pool.create',filesystem:'btrfs',profile:'raid1',label:'DataPool',diskIds:['a','b']},estimatedBytes:size,redundant:true});
});
test('refuses replaced, mounted, duplicated, system, and mismatched-size disks',()=>{
 const a=data('a','/dev/vdb');const b=data('b','/dev/vdc');
 for(const disks of [[a,{...b,serial:'new'}],[a,{...b,mounts:['/data']}],[a,b,{...b,path:'/dev/vdd'}],[a,{...b,system:true}],[a,{...b,size:size+1}]])
  assert.equal(reviewInstallerStoragePlan(saved([a,b]),hardware(disks)).status,'changed');
});
test('respects initialization policy and requires a separately created impact preview',()=>{
 const a=data('a','/dev/vdb');
 assert.equal(reviewInstallerStoragePlan(saved([a]),hardware([a],{initializationEnabled:false})).status,'disabled');
 const result=reviewInstallerStoragePlan(saved([a]),hardware([a],{filesystems:[{label:'DataPool'}]}));
 assert.equal(result.proposal.type,'filesystem.create');
 assert.equal(result.proposal.label,'DataPool2');
 assert.equal(result.proposal.profile,'single');
 assert.equal(result.redundant,false);
 assert.equal('confirmation' in result,false);
});
