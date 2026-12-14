import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { get } from 'node:https';
import { isAbsolute, join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { portableParts } from './sync-plan.mjs';

function download(url, { token, ca, signal }) {
  return new Promise((resolve, reject) => {
    const request = get(url,{
      headers:{ Authorization:'Bearer ' + token, 'Accept-Encoding':'identity' },
      ca, rejectUnauthorized:true, minVersion:'TLSv1.2', signal, agent:false,
    }, response => {
      if (response.statusCode !== 200 || (response.headers['content-encoding'] &&
          response.headers['content-encoding'] !== 'identity')) {
        response.destroy();
        reject(new Error('The NAS did not return an authorized raw file download.'));
        return;
      }
      resolve(response);
    });
    request.once('error', reject);
    request.setTimeout(60_000, () => request.destroy(new Error('NAS file download stopped responding.')));
  });
}

// A confirmed enrollment supplies the HTTPS origin, scoped read token and,
// when needed, the trusted local CA. No redirects or insecure fallback.
// The caller supplies private local staging outside the visible sync folder.
export async function withVerifiedNasDownload({
  origin, token, ca, file, sha256, size, stagingDirectory, signal,
}, consume) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use the enrolled NAS HTTPS origin.');
  }
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~-]{1,4096}$/.test(token) ||
      !portableParts(file) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) || size < 0 || typeof consume !== 'function' ||
      typeof stagingDirectory !== 'string' || !isAbsolute(stagingDirectory)) {
    throw new Error('A scoped credential and a valid planned file download are required.');
  }
  signal?.throwIfAborted();
  url.pathname = '/api/desktop-sync/download';
  url.searchParams.set('path',file);
  const folder = await mkdtemp(join(stagingDirectory,'.ln-nas-'));
  try {
    const response = await download(url,{token,ca,signal});
    const target = join(folder,'file');
    let count = 0;
    const hash = createHash('sha256');
    await pipeline(response,new Transform({
      transform(data, _, done) {
        count += data.length;
        if (count > size) return done(new Error('NAS sent more data than was planned.'));
        hash.update(data);
        done(null,data);
      },
    }),createWriteStream(target,{flags:'wx',mode:0o600}),{signal});
    if (count !== size || hash.digest('hex') !== sha256) throw new Error('Downloaded content did not match the verified inventory.');
    signal?.throwIfAborted();
    return await consume({ path:target, sha256, size:count });
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
}
