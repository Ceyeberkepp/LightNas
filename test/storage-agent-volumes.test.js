import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,readFile,writeFile} from 'node:fs/promises';import {tmpdir} from 'node:os';
import {planVolume,VolumeAdapter} from '../src/storage-agent/volumes.js';import {Operations} from '../src/storage-agent/operations.js';
const disk=(id,path)=>({id,serial:id,path,size:10*1024**3,readOnly:false,children:[],mounts:[],holders:[],signatures:[]});
const hardware=()=>({disks:[disk('A','/dev/sda'),disk('B','/dev/sdb')],filesystems:[],pools:[]});
const input={type:'filesystem.create',diskIds:['A'],filesystem:'ext4',label:'data'};
test('preview names exact devices, irreversible writes and layout',()=>{const p=planVolume(input,hardware());assert.deepEqual(p.command,['/usr/sbin/mkfs.ext4','-F','-L','data','/dev/sda']);assert.equal(p.dataErased,true);assert.equal(p.confirmation,'INITIALIZE A');assert.match(p.rollback,/irreversible/);});
test('Btrfs mirror uses exact data and metadata profiles',()=>{const p=planVolume({...input,type:'pool.create',diskIds:['B','A'],filesystem:'btrfs',profile:'raid1'},hardware());assert.equal(p.layout.capacityEstimateBytes,10*1024**3);assert.deepEqual(p.command.slice(2),['data','-d','raid1','-m','raid1','/dev/sda','/dev/sdb']);});
test('reject signatures, partitions, holders, mount, missing identity or safety inventory',()=>{for(const patch of [{signatures:[{type:'ext4'}]},{children:[{path:'/dev/sda1'}]},{holders:['dm-0']},{mounts:['/']},{signatures:null},{serial:null,wwn:null},{readOnly:true}]){const h=hardware();Object.assign(h.disks[0],patch);assert.throws(()=>planVolume(input,h));}});
test('reject duplicate identities and filesystem injection',()=>{assert.throws(()=>planVolume({...input,diskIds:['A','A']},hardware()));assert.throws(()=>planVolume({...input,label:'data;reboot'},hardware()));assert.throws(()=>planVolume({...input,filesystem:'zfs'},hardware()));});
async function setup(){let h=hardware(),writes=0;const volumes=new VolumeAdapter(async()=>{writes++;h.filesystems=[{id:'uuid',uuid:'uuid',device:'/dev/sda',type:'ext4',label:'data',mounts:[]}];return {ok:true,stdout:'created',stderr:''};},async path=>({resolved:path,block:true}));const dir=await mkdtemp(tmpdir()+'/nas-volume-');const op=new Operations({dir,adapter:{},discover:async()=>structuredClone(h),volumes,allowInitialization:true});await op.init();return {op,dir,h,get writes(){return writes;}};}
const finish=op=>new Promise(resolve=>{const handler=j=>{if(['succeeded','failed','cancelled'].includes(j.status)){op.off('progress',handler);resolve(j);}};op.on('progress',handler);});
test('disk operations require host opt-in',async()=>{const e=await setup();e.op.allowInitialization=false;await assert.rejects(e.op.preview(input),/disabled/);});
test('require exact disk phrase and verify output inventory',async()=>{const e=await setup();const j=await e.op.preview(input);await assert.rejects(e.op.approve(j.id,j.approvalHash),/confirmation/);const done=finish(e.op);await e.op.approve(j.id,j.approvalHash,j.impact.confirmation);const result=await done;assert.equal(result.status,'succeeded');assert.equal(e.writes,1);assert.equal(result.rollback.available,false);assert.deepEqual(result.result.filesystemIds,['uuid']);await assert.rejects(e.op.cancel(j.id));});
test('changed disk identity blocks approval without writes',async()=>{const e=await setup();const j=await e.op.preview(input);e.h.disks[0].serial='replacement';await assert.rejects(e.op.approve(j.id,j.approvalHash,j.impact.confirmation),/changed/);assert.equal(e.writes,0);});
test('cancelled initialization never writes',async()=>{const e=await setup();const j=await e.op.preview(input);const done=finish(e.op);await e.op.approve(j.id,j.approvalHash,j.impact.confirmation);await e.op.cancel(j.id);assert.equal((await done).status,'cancelled');assert.equal(e.writes,0);});
test('restart marks active work interrupted rather than replaying writes',async()=>{const e=await setup();const j=await e.op.preview(input);j.status='running';j.commitStarted=true;await e.op.save();const next=new Operations({dir:e.dir,adapter:{},discover:async()=>hardware()});await next.init();assert.equal(next.jobs.get(j.id).status,'interrupted');assert.equal(e.writes,0);});
test('preview tampering invalidates approval',async()=>{const e=await setup();const j=await e.op.preview(input);j.impact.command.push('/dev/sdc');await assert.rejects(e.op.approve(j.id,j.approvalHash,j.impact.confirmation),/Invalid/);assert.equal(e.writes,0);});

test('RAID0, JBOD and RAID10 produce explicit layouts and conservative capacity estimates',()=>{
 const h=hardware();h.disks.push(disk('C','/dev/sdc'),disk('D','/dev/sdd'));h.disks[3].size=20*1024**3;
 const base={...input,type:'pool.create',filesystem:'btrfs',diskIds:['A','B','C','D']};
 for(const [profile,capacity,redundant,metadata] of [['raid0',40,false,'raid1'],['single',50,false,'raid1'],['raid10',20,true,'raid10']]){
  const p=planVolume({...base,profile},h);
  assert.equal(p.profile,profile);assert.equal(p.layout.capacityEstimateBytes,capacity*1024**3);
  assert.equal(p.layout.redundant,redundant);assert.deepEqual(p.command.slice(3,7),['-d',profile,'-m',metadata]);
 }
 for(const profile of ['raid5','raid6','invalid'])assert.throws(()=>planVolume({...base,profile},h));
 assert.throws(()=>planVolume({...base,profile:'raid10',diskIds:['A','B','C']},h),/even number/);
 h.filesystems.push({devices:['/dev/sdc']});assert.throws(()=>planVolume({...base,profile:'raid1'},h),/active dependents/);
});
