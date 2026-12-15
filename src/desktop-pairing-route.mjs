const maxBody=2048;
const messages={
  400:'Invalid desktop pairing request.',401:'The desktop proof is invalid or expired.',
  403:'Desktop pairing is not authorized.',405:'Method not allowed.',
  409:'Another operation is already changing this device.',413:'Desktop pairing request is too large.',429:'Too many pairing requests.',503:'Desktop pairing is unavailable.',
};
export const desktopPairApprovePath='/api/desktop-sync/pair/approve';
export const desktopPairRedeemPath='/api/desktop-sync/pair/redeem';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const failure=status=>Object.assign(new Error(messages[status]),{status});

function send(res,status,body) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'application/json',
    'X-Content-Type-Options':'nosniff',Connection:'close'});
  res.end(JSON.stringify(body));
}

export async function readDesktopPairingBody(req) {
  const contentLength=req.headers['content-length'];
  if (req.headers['content-type']!=='application/json' || req.headers['content-encoding'] ||
      req.headers['transfer-encoding'] || typeof contentLength!=='string' ||
      !/^[1-9][0-9]*$/.test(contentLength)) throw failure(400);
  const size=Number(contentLength);
  if (!Number.isSafeInteger(size) || size>maxBody) throw failure(413);
  const pieces=[];
  let count=0;
  for await (const bytes of req) {
    count+=bytes.length;
    if (count>size) throw failure(400);
    pieces.push(bytes);
  }
  if (!req.complete || count!==size) throw failure(400);
  let payload;
  try { payload=JSON.parse(Buffer.concat(pieces).toString('utf8')); }
  catch { throw failure(400); }
  if (!payload || typeof payload!=='object' || Array.isArray(payload)) throw failure(400);
  return payload;
}

// Harness-ready HTTP adapter. A real caller must provide the existing NAS
// authenticated-session + CSRF check, normal rate limiter, and configured
// public HTTPS origin. The JSON payload never selects or overrides an actor.
export function createDesktopPairingRoute({pairing,approvalOrigin,authorizeApproval,admitRequest}) {
  const trusted=new URL(approvalOrigin);
  if (trusted.protocol!=='https:' || trusted.origin!==approvalOrigin ||
      typeof pairing?.approve!=='function' || typeof pairing?.redeem!=='function' ||
      typeof authorizeApproval!=='function' || typeof admitRequest!=='function') throw new Error('Invalid pairing route configuration.');
  let inFlight=0;
  return async (req,res)=>{
    let url;
    try { url=new URL(req.url||'/','https://invalid.invalid'); } catch { return false; }
    const approve=url.pathname===desktopPairApprovePath;
    if (!approve && url.pathname!==desktopPairRedeemPath) return false;
    const error=status=>{send(res,status,{error:messages[status]});return true;};
    if (req.socket.encrypted!==true) return error(403);
    if (req.method!=='POST') {res.setHeader('Allow','POST');return error(405);}
    if (url.search || url.hash) return error(400);
    if (inFlight>=4) return error(429);
    inFlight++;
    const timer=setTimeout(()=>{if(!req.complete) req.destroy();},10_000).unref();
    try {
      if (await admitRequest(req,approve?'approve':'redeem')!==true) return error(429);
      let actor;
      if (approve) {
        if (req.headers.origin!==approvalOrigin) return error(403);
        actor=await authorizeApproval(req);
        if (typeof actor!=='string' || !actor) return error(403);
      } else if (req.headers.origin!==undefined || req.headers.cookie!==undefined) {
        return error(403);
      }
      const payload=await readDesktopPairingBody(req);
      const keys=Object.keys(payload);
      if (res.destroyed) return true;
      if (approve) {
        if (keys.some(key=>!['shareId','deviceId','challenge','allowUploads'].includes(key))) return error(400);
        send(res,201,await pairing.approve(actor,payload));
      } else {
        if (keys.length!==2 || !Object.hasOwn(payload,'id') || !Object.hasOwn(payload,'verifier') ||
            typeof payload.id!=='string' || !uuid.test(payload.id)) return error(400);
        send(res,200,await pairing.redeem(payload.id,payload.verifier));
      }
      return true;
    } catch(e) {
      return error(Object.hasOwn(messages,e?.status)?Number(e.status):503);
    } finally {
      clearTimeout(timer);
      inFlight--;
    }
  };
}
