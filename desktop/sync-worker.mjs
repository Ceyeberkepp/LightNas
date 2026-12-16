import { setTimeout as wait } from 'node:timers/promises';
import { runDesktopSyncPass } from './sync-pull-pass.mjs';

const tlsRejected=new Set(['CERT_HAS_EXPIRED','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_TLS_CERT_ALTNAME_INVALID']);
const connectionInterrupted = new Set(['ECONNREFUSED','ECONNRESET','ENETDOWN','ENETUNREACH',
  'EHOSTUNREACH','ENOTFOUND','EAI_AGAIN','EPIPE','ETIMEDOUT']);
const pause=(ms,signal)=>wait(ms,undefined,{signal});
const interval=value=>Number.isSafeInteger(value) && value>=10 && value<=3_600_000;

// One worker per enrolled desktop share. Construction does not start it.
// App code must wait for user opt-in and an enrolled connection.
export function createDesktopSyncWorker({
  config, onUpdate=()=>{}, onReview=()=>{}, idleMs=60_000, resumedMs=2_000, maxRetryMs=300_000,
  runPass=runDesktopSyncPass, sleep=pause,
}={}) {
  if (!config?.client || typeof onUpdate!=='function' || typeof runPass!=='function' ||
      typeof sleep!=='function' || ![idleMs,resumedMs,maxRetryMs].every(interval) ||
      maxRetryMs<idleMs || resumedMs>idleMs) throw new Error('Invalid desktop sync worker configuration.');
  const enrolled={...config,client:{...config.client},uploadEnabled:config.uploadEnabled===true};
  let current;
  async function loop(signal) {
    let backoff=idleMs, lastComplete;
    while (!signal.aborted) {
      let result, event, delay;
      try {
        result=await runPass({...enrolled,signal});
      } catch (err) {
        if (signal.aborted) break;
        if (['SYNC_SCAN_LIMIT','NAS_SYNC_SCAN_LIMIT','SYNC_ROOT_CHANGED'].includes(err?.code)) {
          onReview([]);
          const reason=err.code==='SYNC_ROOT_CHANGED'?'local-folder-changed':err.code==='SYNC_SCAN_LIMIT'?'local-inventory-limit':'nas-inventory-limit';
          onUpdate({status:'paused',reason});
          return {status:'paused',reason};
        }
        if (err?.status===401 || err?.status===403 || tlsRejected.has(err?.code)) {
          onReview([]);
          const reason=tlsRejected.has(err?.code)?'certificate-review-required':'authorization-required';
          onUpdate({status:'paused',reason});
          return {status:'paused',reason};
        }
        delay=backoff;
        backoff=Math.min(maxRetryMs,backoff*2);
        const offline=connectionInterrupted.has(err?.code);
        if (!offline) { lastComplete=undefined; onReview([]); }
        // An interrupted connection is not a fresh empty listing. Keep the
        // last complete counts and review data until a verified pass replaces them.
        event={status:'retrying',retryInMs:delay,
          ...(offline?{reason:'offline',...(lastComplete?{lastComplete}: {})}:{})};
      }
      if (signal.aborted) break;
      if (result) {
        backoff=idleMs;
        onReview(result.remaining.filter(row=>row.local && row.remote &&
          (row.action==='download' || row.action==='preserve-conflict')).slice(0,50));
        const downloaded=result.transfers.download?.status==='copied';
        const uploaded=result.transfers.upload?.status==='created';
        const ready=result.remaining.some(row=>!row.held &&
          (row.action==='download' && row.local===null || row.action==='upload'));
        delay=(downloaded || uploaded) && ready ? resumedMs : idleMs;
        event={status:'checked',downloaded,uploaded,pending:result.remaining.length,
          conflicts:result.remaining.filter(row=>row.action==='preserve-conflict').length,
          existingEdits:result.remaining.filter(row=>row.held==='replacement-not-supported' ||
            row.action==='download' && row.local!==null).length,
          held:result.remaining.filter(row=>row.held || row.action.startsWith('review-') ||
            row.action==='preserve-conflict' || row.action==='download' && row.local!==null).length};
        lastComplete=Object.freeze({pending:event.pending,held:event.held,conflicts:event.conflicts,existingEdits:event.existingEdits});
      }
      onUpdate(event);
      if (signal.aborted) break;
      try { await sleep(delay,signal); } catch (error) { if (!signal.aborted) throw error; }
    }
    return {status:'stopped'};
  }

  return {
    start() {
      if (current) return current.completion;
      const controller=new AbortController();
      // Defer entry so re-entrant controls always see this same run.
      const completion=Promise.resolve().then(()=>loop(controller.signal)).finally(()=>{current=undefined;});
      current={controller,completion};
      return completion;
    },
    stop() { current?.controller.abort(); },
  };
}
