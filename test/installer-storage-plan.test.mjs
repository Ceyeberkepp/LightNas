import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {normalize} from '../src/storage-agent/storage.js';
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

test('graphical installer plans round-trip through the installed storage inventory and impact policy',()=>{
 const boot={path:'/dev/vda',type:'disk',serial:'BOOT',size:25*1024**3};
 const disks=[10,6,8,9].map((g,i)=>({path:'/dev/vd'+'bcde'[i],type:'disk',
   size:g*1024**3,serial:'D'+i,wwn:i===1?'0x5000000000000001':null}));
 const script=fileURLToPath(new URL('../scripts/lightnas-install-storage-plan.py',import.meta.url));
 const plans=JSON.parse(execFileSync('python3',['-B','-c',`
import json, runpy, sys
plan = runpy.run_path(sys.argv[1])['plan_pool']
drives = json.load(sys.stdin)
inventory = [dict(d, read_only=False, removable=False, system=False,
                  partitions=[], mounts=[], holders=[], signatures=[]) for d in drives]
boot, *data = [d['path'] for d in inventory]
print(json.dumps([plan(inventory, boot, data[:n], p)
                  for n,p in [(1,'single'),(2,'single'),(2,'raid0'),(2,'raid1'),(4,'raid10')]]))
`,script],{input:JSON.stringify([boot,...disks]),encoding:'utf8',timeout:5000}));
 // Linux can enumerate devices differently after reboot. Use the real
 // storage agent's lsblk normalization before adding its probe observations.
 const hydrated=normalize([{...boot,path:'/dev/vde',mountpoints:['/']},
   ...disks.map((d,i)=>({...d,path:'/dev/vd'+'fabc'[i],mountpoints:[null]}))]);
 const live=hardware(hydrated.disks.map(d=>({...d,system:d.mounts.includes('/'),
   holders:[],signatures:[]})).reverse(),{filesystems:hydrated.filesystems});
 for(const plan of plans){
  const reviewed=reviewInstallerStoragePlan(plan,live);
  assert.equal(reviewed.status,'ready',plan.profile);
  assert.equal(reviewed.proposal.type,plan.action);
  assert.equal(reviewed.proposal.profile,plan.profile);
  assert.deepEqual(reviewed.proposal.diskIds,
   disks.slice(0,plan.drives.length).map(d=>d.wwn||d.serial));
  assert.equal(reviewed.estimatedBytes,plan.capacity_estimate_bytes);
  assert.equal(reviewed.redundant,['raid1','raid10'].includes(plan.profile));
  assert.deepEqual(Object.keys(reviewed).sort(),['estimatedBytes','proposal','redundant','status']);
  assert.deepEqual(Object.keys(reviewed.proposal).sort(),['diskIds','filesystem','label','profile','type']);
 }
 const mirror=plans.find(p=>p.profile==='raid1');
 const claimed={...live,disks:live.disks.map(d=>d.wwn===disks[1].wwn?
   {...d,signatures:[{type:'zfs_member'}]}:d)};
 assert.equal(reviewInstallerStoragePlan(mirror,claimed).status,'changed');
 assert.equal(reviewInstallerStoragePlan(mirror,{...live,initializationEnabled:false}).status,'disabled');
});

test('first boot reads only the protected installer handoff and never authorizes disk writes', async () => {
 const {readInstallerStoragePlan}=await import('../src/installer-storage-plan.mjs');
 const {constants}=await import('node:fs');
 const first=data('first','/dev/vdb',{wwn:null}), second=data('second','/dev/vdc',{wwn:null});
 const intended=saved([first,second]);
 const bytes=Buffer.from(JSON.stringify(intended));
 const base={isFile:()=>true,uid:0,mode:0o100640,dev:1,ino:2,size:bytes.length,mtimeMs:3,ctimeMs:4};
 function fixture(options={}){
  let statCalls=0,readCalls=0,closeCalls=0;
  const target=async (path,flags)=>{
   assert.equal(path,'/etc/lightnas/data-pool-plan.json');
   assert.equal(flags,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   if(options.error)throw options.error;
   return {
    stat:async()=>({...base,...(statCalls++===0?options.before:options.after)}),
    read:async(out,start,len,offset)=>{
     readCalls++;
     assert.equal(len,65537);
     assert.equal(offset,0);
     (options.bytes??bytes).copy(out,start);
     return {bytesRead:options.count??bytes.length};
    },
    close:async()=>{closeCalls++;},
   };
  };
  return {run:()=>readInstallerStoragePlan(target),counts:()=>[readCalls,closeCalls]};
 }
 const good=fixture();
 const read=await good.run();
 assert.deepEqual(read,intended);
 assert.deepEqual(good.counts(),[1,1]);
 const result=reviewInstallerStoragePlan(read,hardware([{...first,path:'/dev/vde'},{...second,path:'/dev/vdf'}]));
 assert.equal(result.status,'ready');
 assert.equal(result.proposal.profile,'raid1');
 assert.deepEqual(result.proposal.diskIds,['first','second']);
 assert.equal('confirmation' in result,false);
 assert.equal('command' in result,false);
 for(const before of [{uid:1000},{mode:0o100660},{mode:0o100644},{size:0},{size:65537},{isFile:()=>false}]){
  const bad=fixture({before});
  assert.equal(await bad.run(),null);
  assert.deepEqual(bad.counts(),[0,1]);
 }
 for(const changed of [{count:1},{after:{mode:0o100644}},{after:{mtimeMs:95}},{after:{ino:991}},{bytes:Buffer.alloc(bytes.length,120)}]){
  const bad=fixture(changed);
  assert.equal(await bad.run(),null);
  assert.deepEqual(bad.counts(),[1,1]);
 }
 assert.equal(await fixture({error:Object.assign(Error('not present'),{code:'ENOENT'})}).run(),null);
});
