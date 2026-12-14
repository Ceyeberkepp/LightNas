import { request } from 'node:https';
import { desktopProofDigest } from './pairing-proof.mjs';

const uuid='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const approvalPattern=new RegExp('^'+uuid+'$');
const readTokenPattern=new RegExp('^lnsync1\\.'+uuid+'\\.[A-Za-z0-9_-]{43}$');
const createTokenPattern=new RegExp('^lncreate1\\.'+uuid+'\\.[A-Za-z0-9_-]{43}$');
const id=value=>typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
const invalid=()=>new Error('NAS pairing returned invalid credentials.');

async function decode(response) {
  if (response.statusCode!==200) {
    response.destroy();
    throw Object.assign(new Error('The NAS did not complete desktop pairing.'),{status:response.statusCode});
  }
  if (response.headers['content-type']!=='application/json' || response.headers['content-encoding'] ||
      response.headers['cache-control']!=='no-store') {
    response.destroy();
    throw invalid();
  }
  let size=0;
  const chunks=[];
  for await (const bytes of response) {
    size+=bytes.length;
    if (size>4096) throw invalid();
    chunks.push(bytes);
  }
  if (!response.complete) throw invalid();
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw invalid(); }
}

// Use only after the user has compared the NAS origin and approved the
// expected device/share. This returns credentials, never auto-starts sync,
// and never writes a token or a proof to disk.
export async function redeemDesktopPairing({
  origin,ca,approvalId,verifier,expectedIdentity,expectedDeviceId,allowUploads=false,signal,
}) {
  const url=new URL(origin);
  if (url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/' ||
      typeof approvalId!=='string' || !approvalPattern.test(approvalId) || !desktopProofDigest(verifier) ||
      !id(expectedIdentity) || !id(expectedDeviceId) || typeof allowUploads!=='boolean') {
    throw new Error('Use a trusted NAS HTTPS address and matching desktop pairing approval.');
  }
  signal?.throwIfAborted();
  const deadline=AbortSignal.any([AbortSignal.timeout(15_000),...(signal?[signal]:[])]);
  const body=JSON.stringify({id:approvalId,verifier});
  url.pathname='/api/desktop-sync/pair/redeem';
  const receipt=await new Promise((resolve,reject)=>{
    const req=request(url,{method:'POST',ca,signal:deadline,agent:false,rejectUnauthorized:true,minVersion:'TLSv1.2',
      headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},
    response=>decode(response).then(resolve,reject));
    req.once('error',reject);
    req.end(body);
  });
  deadline.throwIfAborted();
  const fields=['identity','deviceId','token',...(allowUploads?['createToken']:[])];
  if (!receipt || Object.keys(receipt).length!==fields.length || fields.some(field=>!Object.hasOwn(receipt,field)) ||
      receipt.identity!==expectedIdentity || receipt.deviceId!==expectedDeviceId ||
      typeof receipt.token!=='string' || !readTokenPattern.test(receipt.token) ||
      (allowUploads && (typeof receipt.createToken!=='string' || !createTokenPattern.test(receipt.createToken)))) throw invalid();
  return {origin:url.origin,ca,...receipt};
}
