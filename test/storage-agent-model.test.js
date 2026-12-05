import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp} from 'node:fs/promises';import {tmpdir} from 'node:os';import {normalize,renderShares,validateShares} from '../src/storage-agent/storage.js';import {Operations} from '../src/storage-agent/operations.js';
const share={name:'docs',path:'/srv/lightnas/docs',protocol:'smb',readOnly:false,users:['alice']};
test('separate filesystem and physical disk identity',()=>{const i=normalize([{type:'disk',path:'/dev/sda',size:100,serial:'A',children:[{type:'part',path:'/dev/sda1',size:90,fstype:'ext4',uuid:'U',mountpoints:['/srv']}]}]);assert.equal(i.disks[0].id,'A');assert.equal(i.filesystems[0].parent,'/dev/sda');assert.equal(i.health.length,0);});
test('reject config injection, broad NFS and path traversal',()=>{for(const patch of [{name:'x\n[global]'},{path:'/srv/lightnas/../etc'},{users:['alice\nguest ok=yes']},{protocol:'nfs',clients:['*']},{protocol:'nfs',clients:['999.1.1.1/24']}])assert.throws(()=>validateShares([{...share,...patch}]));});
test('render idempotently with explicit access',()=>{assert.deepEqual(renderShares([share]),renderShares([share]));assert.match(renderShares([share]).smb,/guest ok = no/);assert.match(renderShares([{name:'n',path:'/srv/lightnas/docs',protocol:'nfs',readOnly:true,clients:['192.168.0.0/24']}]).nfs,/root_squash/);});
async function engine(fail=false){let config={smb:'old',nfs:'old'},reloads=0;const adapter={validatePaths:async()=>{},snapshot:async()=>config,validate:async()=>{},apply:async c=>{config=c;},reload:async()=>{if(fail&&++reloads===1)throw Error('reload failed');}};const op=new Operations({dir:await mkdtemp(tmpdir()+'/nas-'),adapter,discover:async()=>({disks:[],filesystems:[]})});await op.init();return {op,get config(){return config;},change:()=>{config={smb:'changed',nfs:''};}};}
const finish=op=>new Promise(resolve=>{const handler=j=>{if(['succeeded','failed','cancelled'].includes(j.status)){op.off('progress',handler);resolve(j);}};op.on('progress',handler);});
test('approval hash required and cannot replay',async()=>{const {op}=await engine();const j=await op.preview({type:'shares.replace',shares:[share]});await assert.rejects(op.approve(j.id,'bad'));const done=finish(op);await op.approve(j.id,j.approvalHash);assert.equal((await done).status,'succeeded');await assert.rejects(op.approve(j.id,j.approvalHash));});
test('stale configuration prevents approval',async()=>{const e=await engine();const j=await e.op.preview({type:'shares.replace',shares:[share]});e.change();await assert.rejects(e.op.approve(j.id,j.approvalHash),/changed/);});
test('failed reload restores configuration with rollback evidence',async()=>{const e=await engine(true);const j=await e.op.preview({type:'shares.replace',shares:[share]});const done=finish(e.op);await e.op.approve(j.id,j.approvalHash);const result=await done;assert.equal(result.status,'failed');assert.equal(result.rollback.restored,true);assert.equal(e.config.smb,'old');});
test('queued cancellation commits nothing',async()=>{const e=await engine();const j=await e.op.preview({type:'shares.replace',shares:[share]});const done=finish(e.op);await e.op.approve(j.id,j.approvalHash);await e.op.cancel(j.id);assert.equal((await done).status,'cancelled');assert.equal(e.config.smb,'old');});
test('unknown storage mutations fail closed',async()=>{const {op}=await engine();await assert.rejects(op.preview({type:'disk.format'}),/Unsupported/);});
test('SMB reserved and case-insensitive names and duplicate export paths are rejected',()=>{assert.throws(()=>validateShares([{...share,name:'global'}]));assert.throws(()=>validateShares([share,{...share,name:'DOCS'}]));assert.throws(()=>validateShares([share,{...share,name:'other'}]));});
test('managed configuration already in place is a no-op without reload',async()=>{const {op}=await engine();const j=await op.preview({type:'shares.replace',shares:[share]});const done=finish(op);await op.approve(j.id,j.approvalHash);await done;const next=await op.preview({type:'shares.replace',shares:[share]});const done2=finish(op);await op.approve(next.id,next.approvalHash);assert.equal((await done2).noop,true);});
test('SMART bitmask failures still preserve reported health and missing signatures fail closed',async()=>{const {inventory}=await import('../src/storage-agent/storage.js');const data=await inventory(async bin=>{if(bin.endsWith('lsblk'))return {ok:true,stdout:JSON.stringify({blockdevices:[{type:'disk',path:'/dev/testdisk',size:1024**3,serial:'T'}]})};if(bin.endsWith('smartctl'))return {ok:false,stdout:JSON.stringify({smart_status:{passed:false},smartctl:{exit_status:8},temperature:{current:42}})};return {ok:false,stdout:''};},{detect:async()=>({kind:'vm',rawDiskAccess:true}),visible:async()=>true});assert.equal(data.health[0].status,'Critical');assert.equal(data.health[0].temperature,42);assert.equal(data.disks[0].signatures,null);assert.equal(data.disks[0].udev,null);});
test('multi-device Btrfs is one filesystem resource with all backing devices',()=>{const data=normalize([{type:'disk',path:'/dev/sda',serial:'A',size:10,fstype:'btrfs',uuid:'shared',mountpoints:['/data']},{type:'disk',path:'/dev/sdb',serial:'B',size:10,fstype:'btrfs',uuid:'shared',mountpoints:[]}]);assert.equal(data.filesystems.length,1);assert.deepEqual(data.filesystems[0].devices,['/dev/sda','/dev/sdb']);assert.equal(data.pools.length,1);assert.equal(data.disks.length,2);});
test('share host-configuration drift invalidates approved previews',async()=>{const {op}=await engine();let context={samba:'initial'};op.adapter.context=async()=>context;const j=await op.preview({type:'shares.replace',shares:[share]});context={samba:'edited'};await assert.rejects(op.approve(j.id,j.approvalHash),/configuration changed/);});

test('additive sharing preserves current shares and rejects duplicate definitions',async()=>{
 const {op}=await engine();
 const initial=await op.preview({type:'shares.replace',shares:[share]});
 const first=finish(op);await op.approve(initial.id,initial.approvalHash);await first;
 const next={name:'photos',path:'/srv/lightnas/photos',protocol:'nfs',readOnly:true,clients:['192.168.1.0/24']};
 const preview=await op.preview({type:'shares.add',share:next});
 assert.deepEqual(preview.impact.shares,validateShares([share,next]));
 assert.match(preview.impact.warning,/preserves all existing/);
 await assert.rejects(op.preview({type:'shares.add',share}),/duplicate/);
 const done=finish(op);await op.approve(preview.id,preview.approvalHash);
 assert.equal((await done).status,'succeeded');
 assert.deepEqual(JSON.parse((await op.adapter.snapshot()).manifest),validateShares([share,next]));
});
test('additive sharing fails closed when a newer configuration appears before approval',async()=>{
 const {op,change}=await engine();
 const initial=await op.preview({type:'shares.replace',shares:[share]});
 const first=finish(op);await op.approve(initial.id,initial.approvalHash);await first;
 const next={...share,name:'photos',path:'/srv/lightnas/photos'};
 const preview=await op.preview({type:'shares.add',share:next});
 change();await assert.rejects(op.approve(preview.id,preview.approvalHash),/changed/);
});
