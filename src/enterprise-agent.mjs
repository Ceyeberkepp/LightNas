import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const run = async (cmd,args) => (await exec(cmd,args,{timeout:5000,maxBuffer:262144})).stdout.trim();
const ids = new Set(['management','host-agent','containers','virtualization','apps','storage']);
const dormant = () => ({state:'dormant',hardware:null,health:null});
export function entitled(license, now=Date.now()) {
  return license?.verified === true && license.edition === 'enterprise' &&
    license.enterpriseUseAllowed === true && Number.isFinite(Date.parse(license.expiresAt)) &&
    Date.parse(license.expiresAt)>now;
}
export async function socketInventory(command=run) {
  const unknown = {environment:'unknown',physicalSockets:null};
  try {
    let virt;
    try { virt=await command('systemd-detect-virt',[]); }
    catch(e) { if(e.code===1 && String(e.stdout).trim()==='none') virt='none'; else return unknown; }
    if(virt !== 'none') return {environment:'virtualized',physicalSockets:null};
    const raw=await command('lscpu',['--parse=SOCKET']);
    const rows=raw.split('\n').filter(x=>x && !x.startsWith('#'));
    if(!rows.length || rows.some(x=>!/^\d+$/.test(x))) return unknown;
    const count=new Set(rows).size;
    return {environment:'bare-metal-reported',physicalSockets:count};
  } catch { return unknown; }
}
export function createEnterpriseAgent({getLicense,checkHealth,inventory=socketInventory}) {
  let result=dormant(), pending=null;
  let lastInventory=0;
  async function refresh() {
    const license=await getLicense();
    if(!entitled(license)) {result=dormant();lastInventory=0;return result;}
    const now=Date.now();
    const hardware=(!result.hardware || now-lastInventory>=900000) ? await inventory() : result.hardware;
    if(hardware!==result.hardware) lastInventory=now;
    let health;
    try {
      const report=await checkHealth();
      const checks=Array.isArray(report?.checks)?report.checks.filter(c=>ids.has(c?.id)).map(c=>({id:c.id,status:c.healthy===true?'healthy':c.healthy===false?'needs-attention':'unknown'})):[];
      health={checks,status:checks.length===0?'unknown':checks.some(c=>c.status==='needs-attention')?'needs-attention':checks.length===ids.size && new Set(checks.map(c=>c.id)).size===ids.size && checks.every(c=>c.status==='healthy')?'healthy':'unknown'};
    } catch {health={status:'unknown',checks:[]};}
    const current=await getLicense();
    if(!entitled(current) || current.instanceId!==license.instanceId) {result=dormant();lastInventory=0;return result;}
    result={state:'active',hardware,health,checkedAt:new Date().toISOString()};
    return result;
  }
  return {
    tick() {
      if(!pending) pending=refresh().catch(()=>{result=dormant();lastInventory=0;return result;}).finally(()=>{pending=null;});
      return pending;
    },
    async status() {
      if(!entitled(await getLicense())) return dormant();
      return structuredClone(result.state==='active'?result:{state:'starting',hardware:null,health:null});
    }
  };
}
