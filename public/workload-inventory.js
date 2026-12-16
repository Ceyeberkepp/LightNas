const labelOf={vm:'VM',container:'Container',app:'App',catalog:'App catalog'};
export function addressList(...values){
 return [...new Set(values.flat(2).filter(v=>typeof v==='string')
   .flatMap(v=>v.split(/[\s,]+/)).map(v=>v.split('/')[0])
   .filter(v=>/^\d{1,3}(?:\.\d{1,3}){3}$/.test(v)||v.includes(':')&&/^[0-9a-f:.]+$/i.test(v)))].slice(0,16);
}
export function workloadInventory({runtimes={},vmAddresses={},allowed=()=>false,catalog=[]}={}){
 const out=[];
 function append(kind,id,name,item,provider,ips){
  if(!id||!name)return;
  out.push({kind,id:String(id),name:String(name),item,provider,ips,group:labelOf[kind]});
 }
 if(allowed('vms'))for(const item of runtimes.virtualization?.machineDetails||[]){
  const id=item.id||item.name;
  append('vm',id,item.name||id,item,runtimes.virtualization.provider,addressList(item.addresses,item.ipv4,item.ipAddress,
    Object.hasOwn(vmAddresses,item.name)?vmAddresses[item.name]:undefined));
 }
 if(allowed('containers'))for(const item of runtimes.containers?.containers||[]){
  const id=item.id||item.name;
  append('container',id,item.name||id,item,item.provider||'LXC',addressList(item.addresses,item.ipv4));
 }
 const byId=new Map([...(runtimes.catalog||[]),...catalog].map(item=>[item.id,item]));
 if(allowed('apps')||allowed('containers'))for(const item of runtimes.docker?.containers||[]){
  if(!item.managed||!String(item.name||'').startsWith('lightnas-app-'))continue;
  const app=byId.get(item.catalogId);
  append('app',item.name,app?.name||item.catalogId||item.name,item,'Docker / OCI',addressList(item.addresses,item.ipv4));
 }
 if(allowed('apps'))for(const item of byId.values())append('catalog',item.id,item.name,item,item.source||'App catalog',[]);
 return out;
}
