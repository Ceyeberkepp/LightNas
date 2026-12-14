import { createHash } from 'node:crypto';
import { constants,createWriteStream } from 'node:fs';
import { link,lstat,mkdtemp,open,opendir,realpath,rm } from 'node:fs/promises';
import { isAbsolute,join,relative,sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { portableParts } from '../desktop/sync-plan.mjs';
import { authorizeDesktopCreate } from './desktop-create-grant.mjs';

export const desktopCreatePath = '/api/desktop-sync/create-file';
const maxUpload = 64 * 1024 * 1024;
const directoryFlags=constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW;
const fdPath=fd=>'/proc/self/fd/'+fd.fd;
const inside = (a,b) => {
  const p = relative(a,b);
  return !isAbsolute(p) && p !== '..' && !p.startsWith('..'+sep);
};
const nameKey = name => name.normalize('NFC').toUpperCase();
function reply(res,status,value) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status,{'Cache-Control':'no-store','Content-Type':'application/json',
    'X-Content-Type-Options':'nosniff',Connection:'close'});
  res.end(JSON.stringify(value));
}

// Isolated Linux route; an appliance adapter must supply durable grants,
// current scope and a private same-filesystem staging directory outside shares.
// Only existing real directories are eligible. This route never makes folders.
export function createDesktopCreateRoute({lookupRecord,lookupScope,stagingDirectory,maxBytes=maxUpload}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > maxUpload) throw new Error('Invalid desktop upload limit.');
  let busy = false;
  return async (req,res) => {
    let url;
    try { url = new URL(req.url || '/','https://lightnas.invalid'); } catch { return false; }
    if (url.pathname !== desktopCreatePath) return false;
    let outcome;
    const error = (status,message) => { outcome=[status,{error:message}]; return true; };
    const early = (status,message) => { reply(res,status,{error:message}); return true; };
    if (req.socket.encrypted !== true) return early(403,'Desktop sync requires HTTPS.');
    if (req.method !== 'POST') {
      res.setHeader('Allow','POST');
      return early(405,'Method not allowed.');
    }
    if (busy) return early(503,'An upload is already in progress.');
    busy = true;
    let stage, fd, timer;
    const deadline = new AbortController();
    try {
      timer=setTimeout(()=>deadline.abort(),60_000).unref();
      const auth = req.headers.authorization;
      const secret = typeof auth==='string' && /^Bearer /i.test(auth) ? auth.slice(7) : null;
      const check = () => authorizeDesktopCreate({secret,operation:'create-file',lookupRecord,lookupScope});
      const scope = await check();
      if (!scope) return error(403,'File creation is not authorized.');
      const file = url.searchParams.get('path'), parts = portableParts(file);
      if (!parts || parts.length > 64 || [...url.searchParams.keys()].join(',') !== 'path') {
        return error(400,'Use a portable relative path within the approved share.');
      }
      if (req.headers['if-none-match'] !== '*') return error(428,'Create-only precondition required.');
      const length=req.headers['content-length'], digest=req.headers['x-lightnas-content-sha256'];
      if (typeof length !== 'string' || !/^(0|[1-9][0-9]*)$/.test(length) ||
          typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
          req.headers['content-type'] !== 'application/octet-stream' || req.headers['content-encoding'] ||
          req.headers['transfer-encoding']) return error(400,'Upload size and checksum are required.');
      const size=Number(length);
      if (!Number.isSafeInteger(size) || size>maxBytes) return error(413,'File exceeds the upload limit.');
      fd=await open(scope.root,directoryFlags);
      if (await realpath(fdPath(fd))!==scope.root) return error(409,'The approved share changed.');
      let expectedParent=scope.root;
      for (const component of parts.slice(0,-1)) {
        deadline.signal.throwIfAborted();
        const previous=fd;
        try { fd=await open(join(fdPath(previous),component),directoryFlags); }
        catch (e) {
          if (['ENOENT','ENOTDIR','ELOOP'].includes(e.code)) return error(404,'The destination folder is not available.');
          throw e;
        }
        await previous.close();
        expectedParent=join(expectedParent,component);
        if (await realpath(fdPath(fd))!==expectedParent) return error(409,'The destination folder changed.');
      }
      const pinned=fdPath(fd), leaf=parts.at(-1);
      const privateDir=await realpath(stagingDirectory), info=await lstat(privateDir);
      if (privateDir!==stagingDirectory || inside(scope.root,privateDir) || inside(privateDir,scope.root) ||
          !info.isDirectory() || (info.mode & 0o077)!==0 || info.uid!==process.getuid() ||
          info.dev!==(await fd.stat()).dev) return error(503,'Upload staging is not available.');
      stage=await mkdtemp(join(privateDir,'desktop-'));
      const temp=join(stage,'file'), hash=createHash('sha256');
      let count=0;
      await pipeline(req,new Transform({
        transform(data,_,done) {
          count+=data.length;
          if (count>size) return done(new Error('Declared upload size exceeded.'));
          hash.update(data);done(null,data);
        },
      }),createWriteStream(temp,{flags:'wx',mode:0o600}),{signal:deadline.signal});
      if (!req.complete || count!==size || hash.digest('hex')!==digest) return error(422,'Upload bytes did not match.');
      for await (const entry of await opendir(pinned)) {
        deadline.signal.throwIfAborted();
        if (nameKey(entry.name)===nameKey(leaf)) return error(409,'A file or folder already uses that name.');
      }
      const current=await check();
      if (current?.identity!==scope.identity || current.root!==scope.root) return error(403,'Upload approval changed.');
      if (await realpath(pinned)!==expectedParent) return error(409,'The destination folder changed.');
      deadline.signal.throwIfAborted();
      if (res.destroyed) return true;
      // Exclusive publication; a same-name concurrent change cannot be overwritten.
      await link(temp,join(pinned,leaf));
      outcome=[201,{path:file,sha256:digest,size}];
      return true;
    } catch (e) {
      return e.code==='EEXIST' ? error(409,'The destination already exists.') : error(503,'The upload could not be completed.');
    } finally {
      clearTimeout(timer);
      try { await fd?.close().catch(()=>{}); }
      finally {
        if (stage) await rm(stage,{recursive:true,force:true}).catch(()=>{});
        busy=false;
        if (outcome) reply(res,...outcome);
      }
    }
  };
}
