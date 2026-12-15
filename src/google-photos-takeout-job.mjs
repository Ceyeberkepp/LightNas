import { randomUUID } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { importGooglePhotosTakeout } from './google-photos-takeout.mjs';

const initialCounts=()=>({copied:0,unchanged:0,conflicts:0,skipped:0});
const confirmed=input=>input && typeof input==='object' && !Array.isArray(input) &&
  input.confirm===true && Object.keys(input).length===1;

export function createTakeoutJob({env=process.env}={}) {
  const roots={
    source:env.LIGHTNAS_TAKEOUT_SOURCE?.trim(),
    approvedPool:env.LIGHTNAS_TAKEOUT_POOL?.trim(),
    destination:env.LIGHTNAS_TAKEOUT_DESTINATION?.trim()
  };
  if(env.LIGHTNAS_TAKEOUT_ENABLE!=='1' || Object.values(roots).some(p=>!p || !isAbsolute(p) || resolve(p)!==p)) return null;
  let current=null;
  let controller=null;
  const snapshot=()=>current ? {...current,counts:{...current.counts}} : {state:'idle',counts:initialCounts()};
  return {
    snapshot,
    start(input) {
      if(!confirmed(input)) return {status:400,body:{error:'Confirm the import from the export configured on this appliance.'}};
      if(controller) return {status:409,body:{error:'A Google Photos import is already running.'}};
      const abort=new AbortController();
      controller=abort;
      current={id:randomUUID(),state:'running',startedAt:new Date().toISOString(),counts:initialCounts()};
      const job=current;
      importGooglePhotosTakeout({...roots,signal:abort.signal,onProgress:counts=>{job.counts=counts;}})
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
      if(!confirmed(input)) return {status:400,body:{error:'Confirm the import cancellation.'}};
      if(!controller || !['running','cancelling'].includes(current?.state)) {
        return {status:409,body:{error:'No Google Photos import is running.'}};
      }
      current.state='cancelling';
      controller.abort();
      return {status:202,body:snapshot()};
    },
  };
}
