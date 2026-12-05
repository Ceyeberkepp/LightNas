import test from 'node:test';
import assert from 'node:assert/strict';
import {detectStorageEnvironment,isGuestDataMount} from '../src/storage-environment.mjs';
import {inventory} from '../src/storage-agent/storage.js';
import {planVolume} from '../src/storage-agent/volumes.js';
import {DatasetAdapter} from '../src/storage-agent/datasets.js';
import {reconcileProxmoxMounts} from '../src/system.mjs';
const none={ok:false,none:true};
const mock=(files={},container=none,vm=none)=>detectStorageEnvironment({detect:async f=>f==='--container'?container:vm,readText:async p=>files[p]||'',env:{}});
test('LXC detection remains isolated if systemd tool is unavailable or reports none',async()=>{
 for(const files of [{'/run/systemd/container':'lxc\n'},{'/proc/1/environ':'container=lxc\0'},{'/etc/lightnas/proxmox-storage.json':'{}'}]){
  const env=await mock(files,{ok:false});assert.equal(env.container,true);assert.equal(env.rawDiskAccess,false);
 }
 assert.equal((await mock({}, {ok:false})).rawDiskAccess,false);
 assert.equal((await mock()).kind,'bare-metal');
 assert.equal((await mock({},none,{ok:true,value:'kvm'})).kind,'vm');
});
test('container does not execute lsblk, wipefs, SMART or ZFS commands',async()=>{
 const detect=async()=>({kind:'container',container:true,rawDiskAccess:false});
 const run=async()=>{throw Error('Host command must not run');};
 const data=await inventory(run,{detect});
 assert.deepEqual(data.disks,[]);assert.deepEqual(data.pools,[]);assert.deepEqual(data.health,[]);
 assert.equal((await new DatasetAdapter({run,detect}).inventory()).available,false);
 assert.throws(()=>planVolume({type:'filesystem.create'},data),/prohibited/);
});
test('VM only inventories visible block devices; protected OS disk cannot be initialized',async()=>{
 const data=await inventory(async bin=>bin.endsWith('lsblk')?{ok:true,stdout:JSON.stringify({blockdevices:[
  {type:'disk',path:'/dev/vda',serial:'OS',size:2**30,mountpoints:['/']},
  {type:'disk',path:'/dev/vdb',serial:'DATA',size:2**30},
  {type:'disk',path:'/dev/sdz',serial:'HOST',size:2**30}
 ]})}:{ok:false,stdout:''},{detect:async()=>({kind:'vm',rawDiskAccess:true}),visible:async p=>p!=='/dev/sdz'});
 assert.deepEqual(data.disks.map(d=>d.id),['OS','DATA']);
 assert.equal(data.disks[0].system,true);
 assert.throws(()=>planVolume({type:'filesystem.create',filesystem:'ext4',label:'Test',diskIds:['OS']},data),/protected/);
});
test('only actual mounted Proxmox assignments count; unmounted and system paths are excluded',()=>{
 const volumes=reconcileProxmoxMounts([{mountPoint:'/ssd01',totalBytes:500,usedBytes:20,availableBytes:480,writable:true}],{mounts:[{mountPoint:'/ssd01',sizeBytes:100},{mountPoint:'/ssd02',sizeBytes:100},{mountPoint:'/',sizeBytes:100}]});
 assert.equal(volumes.length,1);assert.equal(volumes[0].totalBytes,100);
 assert.equal(isGuestDataMount('/home/SSD02'),true);
 assert.equal(isGuestDataMount('/var/lib/proxmox'),false);
 assert.equal(isGuestDataMount('/sys/block'),false);
});

test('advanced storage uses the dashboard rather than the old standalone green page',async()=>{
 const {readFile}=await import('node:fs/promises');
 const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
 const [app,manager,legacy,operations,css]=await Promise.all(['public/app.js','public/storage-manager.js','public/storage-operations.html','public/storage-operations.js','public/enhancements.css'].map(read));
 assert.match(app,/id="storage-operations-panel"/);
 assert.match(manager,/mountStorageOperations\(details.querySelector/);
 assert.doesNotMatch(app+manager,/href="\/storage-operations.html"/);
 assert.match(legacy,/url=\/#storage/);
 assert.doesNotMatch(legacy,/<style>/);
 assert.match(operations,/root.querySelector/);
 assert.match(css,/#storage-operations-panel button[^}]*var\(--panel-2\)/);
});
