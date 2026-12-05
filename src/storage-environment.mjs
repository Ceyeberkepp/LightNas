// Raw block inventory is never trustworthy inside a shared-kernel guest.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,lstat} from 'node:fs/promises';
const execute=promisify(execFile);
const read=path=>readFile(path,'utf8').catch(()=>'');
async function probe(flag){
 try {const {stdout}=await execute('/usr/bin/systemd-detect-virt',[flag],{timeout:3000});return {ok:true,value:stdout.trim()};}
 catch(error){return {ok:false,none:error.code===1&&String(error.stdout||'').trim()==='none'};}
}
export async function detectStorageEnvironment({detect=probe,readText=read,env=process.env}={}){
 const [container,vm,marker,pidEnv,cgroup,mounts,manifest]=await Promise.all([
  detect('--container'),detect('--vm'),readText('/run/systemd/container'),readText('/proc/1/environ'),
  readText('/proc/1/cgroup'),readText('/proc/self/mountinfo'),readText(env.LIGHTNAS_PROXMOX_STORAGE_MANIFEST||'/etc/lightnas/proxmox-storage.json')
 ]);
 const type=marker.trim()||env.container||pidEnv.match(/(?:^|\0)container=([^\0]+)/)?.[1]||
  (container.ok&&container.value!=='none'?container.value:'')||
  (/\b(?:lxc|docker|kubepods|containerd|libpod)\b/i.test(cgroup)?'container':'')||
  (/\s-\s(?:lxcfs|overlay)\s/.test(mounts)?'container':'')||
  (manifest?'lxc':'');
 if(type)return {kind:'container',container:true,containerType:type,rawDiskAccess:false};
 if(!container.none)return {kind:'unknown',container:false,containerType:null,rawDiskAccess:false};
 if(vm.ok&&vm.value&&vm.value!=='none')return {kind:'vm',container:false,containerType:null,virtualization:vm.value,rawDiskAccess:true};
 if(vm.none)return {kind:'bare-metal',container:false,containerType:null,rawDiskAccess:true};
 return {kind:'unknown',container:false,containerType:null,rawDiskAccess:false};
}
export async function isVisibleBlockDevice(path){
 if(typeof path!=='string'||!/^\/dev\/[a-zA-Z0-9_-]+$/.test(path))return false;
 try{return (await lstat(path)).isBlockDevice();}catch{return false;}
}
// Only real mounted data directories, never operating-system mounts or
// container runtime internals. Paths outside the conventional roots are valid
// for LXC mpN assignments (e.g. /ssd01 or /home/SSD01).
export function isGuestDataMount(path){
 return typeof path==='string'&&path.startsWith('/')&&path!=='/'&&
 !/^\/(?:boot|etc|usr|bin|sbin|lib|lib64|dev|proc|sys|run|var|root|opt)(?:\/|$)/.test(path)&&
 !/^\/mnt\/wsl(?:g)?(?:\/|$)/i.test(path)&&path!=='/home'&&path!=='/tmp';
}
