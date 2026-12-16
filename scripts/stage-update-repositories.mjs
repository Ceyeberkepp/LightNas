#!/usr/bin/env node
// Offline staging only. Does not publish, install, select packages or change
// a NAS. The operator's distribution service must authorize Enterprise reads.
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { parseReleaseVersion } from '../src/secure-updates.mjs';

const maxAge = 30 * 24 * 60 * 60 * 1000;

async function copyArtifact(source, destination) {
  // O_NONBLOCK lets us reject special files without blocking on their open.
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let output;
  try {
    const before = await input.stat({bigint:true});
    if (!before.isFile() || before.size <= 0n || before.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Artifact must be a nonempty regular file.');
    }
    output = await open(destination, 'wx', 0o600);
    const hash = createHash('sha256');
    let bytes = 0n;
    const buffer = Buffer.alloc(1024 * 1024);
    for (;;) {
      const {bytesRead} = await input.read(buffer,0,buffer.length,null);
      if (bytesRead === 0) break;
      bytes += BigInt(bytesRead);
      if (bytes > before.size) throw new Error('Artifact grew during staged copy.');
      hash.update(buffer.subarray(0,bytesRead));
      for (let offset=0; offset<bytesRead;) {
        const {bytesWritten} = await output.write(buffer,offset,bytesRead-offset,null);
        if (!bytesWritten) throw new Error('Artifact could not be written fully.');
        offset += bytesWritten;
      }
    }
    const after = await input.stat({bigint:true});
    if (bytes !== before.size || after.size !== before.size ||
        after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) {
      throw new Error('Artifact changed during staged copy.');
    }
    await output.sync();
    return { bytes:Number(bytes), sha256:hash.digest('hex') };
  } finally {
    await Promise.all([input.close(), output?.close()]);
  }
}

export async function stageUpdateRepositories({output,version,arch,expiresAt,community,enterprise,key,now=Date.now()}) {
  parseReleaseVersion(version);
  if (arch !== 'x64') throw new Error('Only the AMD64 Linux server release is in scope.');
  const expires = Date.parse(expiresAt);
  if (!Number.isFinite(expires) || expires <= now || expires > now+maxAge) {
    throw new Error('Expiry must be in the next 30 days.');
  }
  if (!output || !community || !enterprise || !key) throw new Error('Need output, both artifacts and an offline signing key.');
  const privateKey = createPrivateKey(await readFile(key, 'utf8'));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Update signing key must be Ed25519.');
  const root = resolve(output);
  // Refuse existing destinations, even empty directories or symlinks.
  await mkdir(root, {mode:0o700});
  try {
    const indexes = [];
    for (const [tier, source] of [['community',community],['enterprise',enterprise]]) {
      const directory = join(root,tier,'stable','linux',arch,version);
      await mkdir(directory,{mode:0o700,recursive:true});
      const candidate = join(directory,'.artifact');
      const artifact = await copyArtifact(source,candidate);
      const filename = 'lightnas-' + artifact.sha256 + '.tar.gz';
      await rename(candidate,join(directory,filename));
      const payload = {
        product:'lightnas-nas',tier,channel:'stable',arch,platform:'linux',
        version,expiresAt:new Date(expires).toISOString(),
        artifact:{path:[tier,'stable','linux',arch,version,filename].join('/'), ...artifact},
      };
      const signature = sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64');
      const manifestPath = join(directory,'manifest.json');
      await writeFile(manifestPath,JSON.stringify({payload,signature})+'\n',{flag:'wx',mode:0o600});
      indexes.push(manifestPath);
    }
    // A marker is only written after both independent tiers are complete.
    await writeFile(join(root,'STAGING_COMPLETE'),version+'\n',{flag:'wx',mode:0o600});
    return indexes;
  } catch (error) {
    await rm(root,{recursive:true,force:true});
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({options:Object.fromEntries(
      ['output','version','arch','expires-at','community','enterprise','key'].map(name=>[name,{type:'string'}])
    )});
    const paths = await stageUpdateRepositories({...values,expiresAt:values['expires-at']});
    console.log(paths.join('\n'));
  } catch (error) {
    console.error('No release published:',error.message);
    process.exitCode=1;
  }
}
