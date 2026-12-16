import { randomUUID } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { importGooglePhotosTakeout, MAX_TAKEOUT_PARTS } from './google-photos-takeout.mjs';

const initialCounts=()=>({copied:0,unchanged:0,conflicts:0,skipped:0});
const confirmed=(input,keyCount)=>input && typeof input==='object' && !Array.isArray(input) &&
  input.confirm===true && Object.keys(input).length===keyCount;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function createTakeoutJob({env=process.env}={}) {
  if (env.LIGHTNAS_TAKEOUT_ENABLE!=='1') return null;
  const source=env.LIGHTNAS_TAKEOUT_SOURCE?.trim();
  const list=env.LIGHTNAS_TAKEOUT_PARTS?.trim();
  let sources=source?[source]:[];
  if (list) {
    if (source || list.length>65536) return null;
    try { sources=JSON.parse(list); } catch { return null; }
  }
  const roots={
    approvedPool:env.LIGHTNAS_TAKEOUT_POOL?.trim(),
    destination:env.LIGHTNAS_TAKEOUT_DESTINATION?.trim()
  };
  const pathIsCanonical=p=>typeof p==='string' && p.length>0 && isAbsolute(p) && resolve(p)===p;
  if (!Array.isArray(sources) || sources.length<1 || sources.length>MAX_TAKEOUT_PARTS ||
      new Set(sources).size!==sources.length || ![...sources,...Object.values(roots)].every(pathIsCanonical)) return null;
  let current=null;
  let controller=null;
  const snapshot=()=>current ? {...current,counts:{...current.counts}} : {state:'idle',counts:initialCounts()};
  return {
    snapshot,
    start(input) {
      if(!confirmed(input,1)) return {status:400,body:{error:'Confirm the import from the export configured on this appliance.'}};
      if(controller) return {status:409,body:{error:'A Google Photos import is already running.'}};
      const abort=new AbortController();
      controller=abort;
      current={id:randomUUID(),state:'running',startedAt:new Date().toISOString(),counts:initialCounts()};
      const job=current;
      importGooglePhotosTakeout({...roots,sources,signal:abort.signal,onProgress:counts=>{job.counts=counts;}})
        .then(counts=>{
          job.counts=counts;
          job.state='completed';
        },()=>{
          job.state=abort.signal.aborted?'cancelled':'failed';
          if(job.state==='failed') job.error='Import stopped. Check the configured export, destination, and available space.';
        }).finally(()=>{
          job.finishedAt=new Date().toISOString();
          controller=null;
        });
      return {status:202,body:snapshot()};
    },
    cancel(input) {
      if(!confirmed(input,2) || typeof input.id!=='string' || !uuid.test(input.id)) {
        return {status:400,body:{error:'Confirm cancellation for the selected import job.'}};
      }
      if(!controller || current?.id!==input.id || !['running','cancelling'].includes(current.state)) {
        return {status:409,body:{error:'That import is no longer the running job.'}};
      }
      current.state='cancelling';
      controller.abort();
      return {status:202,body:snapshot()};
    },
  };
}
