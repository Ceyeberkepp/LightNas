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
