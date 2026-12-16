import {execFile} from 'node:child_process';
import {isIP} from 'node:net';
import {promisify} from 'node:util';
const exec=promisify(execFile);

export function parseObservedVmAddresses(stdout){
  const result=new Set();
  for(const row of String(stdout).split('\n')){
    const match=row.match(/\s(ipv[46])\s+([^\s/]+)(?:\/\d+)?\s*$/i);
    if(!match)continue;
    const ip=match[2];
    if(isIP(ip)!==Number(match[1].at(-1))||/^127\.|^169\.254\.|^fe[89ab][a-f0-9]:|^::1$|^::$|^0\.0\.0\.0$/i.test(ip))continue;
    result.add(ip);
    if(result.size===16)break;
  }
  return [...result];
}

export function createObservedVmLookup(run=exec){
  let pending, cache;
  return async function lookup(){
    if(cache&&Date.now()<cache.until)return cache.addresses;
    if(pending)return pending;
    pending=(async()=>{
      const addresses=Object.create(null);
      const cmd=(parts,timeout)=>run('virsh',['-c','qemu:///system',...parts],{timeout,maxBuffer:131072});
      let names;
      try{
        const {stdout}=await cmd(['list','--state-running','--name'],1600);
        names=[...new Set(stdout.split('\n').map(s=>s.trim()).filter(s=>/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(s)))].slice(0,100);
      }catch{return addresses;}
      const deadline=Date.now()+5500;
      let index=0;
      await Promise.all(Array.from({length:Math.min(4,names.length)},async()=>{
        while(index<names.length&&Date.now()<deadline){
          const name=names[index++];
          const found=new Set();
          for(const source of ['agent','lease']){
            if(Date.now()>=deadline)break;
            try{
              const {stdout}=await cmd(['domifaddr',name,'--source',source],Math.min(1100,Math.max(100,deadline-Date.now())));
              for(const ip of parseObservedVmAddresses(stdout))found.add(ip);
            }catch{}
          }
          if(found.size)addresses[name]=[...found].slice(0,16);
        }
      }));
      cache={until:Date.now()+30000,addresses};
      return addresses;
    })().finally(()=>{pending=null;});
    return pending;
  };
}
