// Test-only transport for temporary files on a loopback HTTPS listener.
// The appliance routes still use their Linux-specific descriptor protections.
import { createHash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { authorizeDesktopRead } from '../src/desktop-read-grant.mjs';
import { authorizeDesktopCreate } from '../src/desktop-create-grant.mjs';
import { desktopDownloadPath } from '../src/desktop-download-route.mjs';
import { desktopCreatePath } from '../src/desktop-create-route.mjs';

const names=new Set([
  'approved.txt','local-only.txt','after-revoke.txt','after-revoke-local.txt',
  'from-a.txt','from-b.txt','revoked-local.txt','still-paired.txt',
]);
export function portableTransferFixture({root,lookupRecord,lookupScope}) {
  return async (req,res)=>{
    const url=new URL(req.url,'https://fixture.invalid');
    const download=url.pathname===desktopDownloadPath;
    if (!download && url.pathname!==desktopCreatePath) return false;
    const send=(status,value)=>{
      res.writeHead(status,{'Content-Type':Buffer.isBuffer(value)?'application/octet-stream':'application/json',
        'Cache-Control':'no-store',Connection:'close'});
      res.end(Buffer.isBuffer(value)?value:JSON.stringify(value));
      return true;
    };
    const secret=req.headers.authorization?.replace(/^Bearer /,'');
    const authorization=download?authorizeDesktopRead:authorizeDesktopCreate;
    const check=()=>authorization({secret,operation:download?'download':'create-file',lookupRecord,lookupScope});
    if (!req.socket.encrypted || (await check())?.root!==root) return send(403,{error:'Fixture authorization denied'});
    const path=url.searchParams.get('path');
    if (!names.has(path)) return send(404,{error:'Not a disposable fixture file'});
    const destination=join(root,path);
    try {
      if (download) {
        if (req.method!=='GET') return send(405,{});
        return send(200,await readFile(destination));
      }
      if (req.method!=='POST' || req.headers['if-none-match']!=='*' ||
          req.headers['content-type']!=='application/octet-stream') return send(400,{});
      let size=0;
      const chunks=[];
      for await (const chunk of req) {
        size+=chunk.length;
        if (size>64) return send(413,{});
        chunks.push(chunk);
      }
      const data=Buffer.concat(chunks);
      const sha256=createHash('sha256').update(data).digest('hex');
      if (!req.complete || req.headers['content-length']!==String(size) ||
          req.headers['x-lightnas-content-sha256']!==sha256) return send(422,{});
      if ((await check())?.root!==root) return send(403,{});
      await writeFile(destination,data,{flag:'wx'});
      return send(201,{path,size,sha256});
    } catch(error) {
      return send(error.code==='ENOENT'?404:error.code==='EEXIST'?409:500,{error:'Fixture transfer failed'});
    }
  };
}
