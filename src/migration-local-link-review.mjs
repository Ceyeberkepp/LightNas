import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const readLinks=async()=>{
  // Fixed, read-only command. The proposed name is compared to kernel output;
  // no browser-supplied value becomes a command argument.
  const {stdout}=await exec('ip',['-j','-d','link','show'],{timeout:2000,maxBuffer:1024*1024});
  const links=JSON.parse(stdout);
  if(!Array.isArray(links)||!links.length||links.some(link=>typeof link?.ifname!=='string'))throw new Error('No usable inventory');
  return links;
};

export async function addLocalLinkEvidence(plan, observe=readLinks){
  const candidates=plan.steps.filter(step=>step.type==='network'&&step.target);
  if(!candidates.length)return plan;
  let links;
  try {links=await observe();} catch {links=null;}
  for(const step of candidates){
    const matches=links?.filter(link=>link.ifname===step.target);
    const evidence={scope:'local-appliance',connectivityVerified:false};
    if(!matches||matches.length>1)evidence.state='inventory-unavailable';
    else if(!matches.length)evidence.state='interface-not-found';
    else{
      const link=matches[0];
      const kind=link.linkinfo?.info_kind;
      evidence.state=link.flags?.includes('UP') && link.flags?.includes('LOWER_UP')
        ? 'interface-observed' : link.flags?.includes('UP') ? 'link-unconfirmed' : 'interface-down';
      evidence.kind=['bridge','vlan','bond','vxlan'].includes(kind)?kind:'other';
      if(Number.isInteger(link.mtu)&&link.mtu>0&&link.mtu<=65535)evidence.mtu=link.mtu;
      const vlan=link.linkinfo?.info_data?.id;
      if(kind==='vlan'&&Number.isInteger(vlan)&&vlan>=1&&vlan<=4094)evidence.vlan=vlan;
    }
    // Do not remove any compatibility blocker or authorize a transfer.
    step.localLinkEvidence=evidence;
  }
  return plan;
}
