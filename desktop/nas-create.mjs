import { createHash } from 'node:crypto';
import { constants,createReadStream,createWriteStream } from 'node:fs';
import { lstat,mkdtemp,open,realpath,rm } from 'node:fs/promises';
import { request } from 'node:https';
import { isAbsolute,join,relative,sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { portableParts } from './sync-plan.mjs';

export const desktopUploadMaxBytes=64*1024*1024;
const maxReceipt=4096;
const within=(a,b)=>{
  const rel=relative(a,b);
  return !isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep);
};
async function receiveReceipt(response,{path,sha256,size}) {
  if (response.statusCode!==201) {
    response.destroy();
    throw Object.assign(new Error('The NAS did not create the file.'),{status:response.statusCode});
  }
  if (response.headers['content-type']!=='application/json' || response.headers['content-encoding']) {
    response.destroy();
    throw new Error('Invalid NAS creation receipt.');
  }
  let sizeRead=0;
  const body=[];
  for await (const bytes of response) {
    sizeRead+=bytes.length;
    if (sizeRead>maxReceipt) throw new Error('NAS receipt exceeds the size limit.');
    body.push(bytes);
  }
  const received=JSON.parse(Buffer.concat(body).toString('utf8'));
  if (!response.complete || received?.path!==path || received.sha256!==sha256 || received.size!==size) {
    throw new Error('NAS receipt did not match the planned upload.');
  }
  return {status:'created',path,sha256,size};
}

async function send(url,target,options) {
  const {token,ca,signal,path,sha256,size}=options;
  let req;
  const receipt=new Promise((ok,fail)=>{
    req=request(url,{method:'POST',ca,signal,agent:false,rejectUnauthorized:true,minVersion:'TLSv1.2',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/octet-stream','Content-Length':size,
        'If-None-Match':'*','X-LightNAS-Content-SHA256':sha256}},response=>{
      receiveReceipt(response,{path,sha256,size}).then(ok,fail);
    });
    req.once('error',fail);
  });
  if (!req) return receipt; // request construction failed
  try {
    const [result]=await Promise.all([receipt,pipeline(createReadStream(target),req,{signal})]);
    return result;
  } finally { req.destroy(); }
}

// Run only for a new file from a verified local inventory. The caller owns
// the approved folder, private staging and separate create-only enrollment.
export async function uploadMissingDesktopFile({ client,localRoot,stagingDirectory,row,size,signal }) {
  signal?.throwIfAborted();
  if (row?.action!=='upload') return {status:'not-scheduled'};
  if (row.remote!==null) return {status:'replacement-not-supported'};
  const parts=portableParts(row.path), sha256=row.local;
  if (!parts || parts.length>64 || typeof sha256!=='string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) || size<0 || size>desktopUploadMaxBytes) throw new Error('Use a verified file in the sync folder within the size limit.');
  const {origin,createToken,ca}=client;
  const url=new URL(origin);
  if (url.protocol!=='https:' || url.username || url.password || url.search || url.hash || url.pathname!=='/' ||
      typeof createToken!=='string' || !/^lncreate1\.[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/.test(createToken)) {
    throw new Error('Use the enrolled NAS HTTPS origin and creation credential.');
  }
  if (!isAbsolute(localRoot) || !isAbsolute(stagingDirectory)) throw new Error('Use absolute local folder paths.');
  const root=await realpath(localRoot), stageRoot=await realpath(stagingDirectory);
  if (root!==localRoot || stageRoot!==stagingDirectory || within(root,stageRoot)) {
    throw new Error('Keep private staging outside the visible desktop sync folder.');
  }
  const runSignal=AbortSignal.any([AbortSignal.timeout(120_000),...(signal?[signal]:[])]);
  const path=row.path, from=join(root,...parts);
  if (await realpath(from)!==from) throw new Error('The upload source is not in the selected folder.');
  const observed=await lstat(from,{bigint:true});
  if (!observed.isFile() || observed.size!==BigInt(size)) return {status:'source-changed'};
  const stage=await mkdtemp(join(stageRoot,'.ln-create-'));
  try {
    const target=join(stage,'file');
    const fd=await open(from,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
    try {
      const before=await fd.stat({bigint:true});
      if (!before.isFile() || before.dev!==observed.dev || before.ino!==observed.ino ||
          before.size!==observed.size) return {status:'source-changed'};
      let count=0, exceeded=false;
      const hash=createHash('sha256');
      await pipeline(fd.createReadStream({autoClose:false}),new Transform({
        transform(bytes,_,done) {
          count+=bytes.length;
          if (count>size) { exceeded=true; return done(new Error('Upload source grew during staging.')); }
          hash.update(bytes);done(null,bytes);
        },
      }),createWriteStream(target,{flags:'wx',mode:0o600}),{signal:runSignal})
        .catch(error=>{if(!exceeded) throw error;});
      const after=await fd.stat({bigint:true});
      if (exceeded || count!==size || before.mtimeNs!==after.mtimeNs ||
          before.ctimeNs!==after.ctimeNs || hash.digest('hex')!==sha256) return {status:'source-changed'};
    } finally { await fd.close(); }
    runSignal.throwIfAborted();
    url.pathname='/api/desktop-sync/create-file';
    url.searchParams.set('path',path);
    return await send(url,target,{token:createToken,ca,signal:runSignal,path,sha256,size});
  } finally { await rm(stage,{recursive:true,force:true}); }
}
