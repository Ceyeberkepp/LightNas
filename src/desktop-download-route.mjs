import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { portableParts } from '../desktop/sync-plan.mjs';
import { authorizeDesktopRead } from './desktop-read-grant.mjs';

export const desktopDownloadPath = '/api/desktop-sync/download';
const headers = { 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' };
function reply(res,status,message) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status,{...headers,'Content-Type':'application/json'});
  res.end(JSON.stringify({error:message}));
}

// Linux appliance only; live wiring must provide the persisted grant and
// current share ACL, plus normal API throttling. Never forward to Files APIs.
export function createDesktopDownloadRoute({ lookupRecord, lookupScope }) {
  return async (req,res) => {
    const url = new URL(req.url || '/', 'https://lightnas.invalid');
    if (url.pathname !== desktopDownloadPath) return false;
    if (req.socket.encrypted !== true) {
      reply(res,403,'Desktop sync requires HTTPS.');
      return true;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow','GET');
      reply(res,405,'Method not allowed.');
      return true;
    }
    const header = req.headers.authorization;
    const secret = typeof header==='string' && /^Bearer /i.test(header) ? header.slice(7) : null;
    const check = () => authorizeDesktopRead({secret,operation:'download',lookupRecord,lookupScope});
    let fd;
    try {
      const scope = await check();
      if (!scope) { reply(res,403,'Desktop access is not authorized.'); return true; }
      const keys = [...url.searchParams.keys()];
      const parts = portableParts(url.searchParams.get('path'));
      if (!parts || keys.length !== 1 || keys[0] !== 'path') {
        reply(res,400,'Use a relative file path in the approved share.');
        return true;
      }
      const root = await realpath(scope.root);
      if (root !== resolve(scope.root) || !(await lstat(root)).isDirectory()) {
        reply(res,404,'The planned file is not available.');
        return true;
      }
      const path = join(root,...parts);
      const info = await lstat(path);
      if (!info.isFile() || await realpath(path) !== path) {
        reply(res,404,'The planned file is not available.');
        return true;
      }
      fd = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const opened = await fd.stat();
      // Check the actual opened descriptor, not only the input pathname.
      // Fail closed if the Linux appliance cannot verify it.
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino ||
          !Number.isSafeInteger(opened.size) || await realpath('/proc/self/fd/' + fd.fd) !== path) {
        reply(res,404,'The planned file is not available.');
        return true;
      }
      const current = await check();
      if (current?.identity !== scope.identity || current.root !== scope.root) {
        reply(res,403,'Desktop access changed before download.');
        return true;
      }
      if (res.destroyed) return true;
      res.writeHead(200,{...headers,'Content-Type':'application/octet-stream','Content-Length':opened.size});
      if (opened.size===0) res.end();
      else await pipeline(fd.createReadStream({autoClose:false,start:0,end:opened.size-1}),res);
    } catch (error) {
      if (res.headersSent) res.destroy();
      else reply(res,error.code==='ENOENT' ? 404 : 503,'The planned file is not available.');
    } finally {
      await fd?.close().catch(()=>{});
    }
    return true;
  };
}
