#!/usr/bin/env node
// Check independently from staging with a pinned public key. No writes or network.
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { parseReleaseVersion } from '../src/secure-updates.mjs';

async function readRegular(path, limit, consume) {
  const file = await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const initial = await file.stat({bigint:true});
    if (!initial.isFile() || initial.size < 1n || initial.size > BigInt(limit)) {
      throw new Error('Unexpected staged file type or size.');
    }
    const buffer = Buffer.alloc(Math.min(1024*1024,limit));
    let size = 0;
    for (;;) {
      const {bytesRead} = await file.read(buffer,0,buffer.length,null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > limit) throw new Error('Staged file exceeds signed size.');
      consume(buffer.subarray(0,bytesRead));
    }
    const end = await file.stat({bigint:true});
    if (BigInt(size) !== initial.size || initial.size !== end.size ||
        initial.mtimeNs !== end.mtimeNs || initial.ctimeNs !== end.ctimeNs) {
      throw new Error('Staged file changed during verification.');
    }
    return size;
  } finally { await file.close(); }
}

async function readSmall(path, max) {
  const chunks = [];
  await readRegular(path,max,chunk=>chunks.push(Buffer.from(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

async function checkedPath(root,...parts) {
  const path = join(root,...parts);
  if (await realpath(path) !== path) throw new Error('Symlink inside staged release tree.');
  return path;
}

export async function verifyStagedUpdateRepositories({root,version,publicKey,now=Date.now()}) {
  parseReleaseVersion(version);
  if (!root || !publicKey) throw new Error('Need a staged root and an independently trusted public key.');
  const directory = await realpath(resolve(root));
  const pem = await readSmall(publicKey,16384);
  if (!pem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Supply the pinned public key, never a private key.');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Update verification requires an Ed25519 public key.');
  const marker = await checkedPath(directory,'STAGING_COMPLETE');
  if (await readSmall(marker,256) !== version+'\n') throw new Error('Staging marker does not match the expected release version.');
  const verified = [];
  for (const tier of ['community','enterprise']) {
    const scope = [tier,'stable','linux','x64',version];
    const manifest = await checkedPath(directory,...scope,'manifest.json');
    const {payload,signature} = JSON.parse(await readSmall(manifest,65536));
    if (!payload || typeof signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
      throw new Error(tier+': missing signed metadata.');
    }
    const signed = Buffer.from(signature,'base64');
    if (signed.length !== 64 || !verify(null,Buffer.from(JSON.stringify(payload)),key,signed)) {
      throw new Error(tier+': release signature failed verification.');
    }
    if (payload.product !== 'lightnas-nas' || payload.tier !== tier || payload.channel !== 'stable' ||
        payload.platform !== 'linux' || payload.arch !== 'x64' || payload.version !== version) {
      throw new Error(tier+': signed metadata does not match the expected release scope.');
    }
    const expiry = Date.parse(payload.expiresAt);
    if (!Number.isFinite(expiry) || expiry <= now || expiry > now + 30 * 86400000) {
      throw new Error(tier+': signed metadata expiry is invalid.');
    }
    const artifact = payload.artifact;
    if (typeof artifact?.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
        !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1) {
      throw new Error(tier+': signed package digest or byte count is invalid.');
    }
    const filename = 'lightnas-' + artifact.sha256 + '.tar.gz';
    if (artifact.path !== [...scope,filename].join('/')) throw new Error(tier+': invalid content-addressed package path.');
    const file = await checkedPath(directory,...scope,filename);
    const hash = createHash('sha256');
    const size = await readRegular(file,artifact.bytes,chunk=>hash.update(chunk));
    if (size !== artifact.bytes || hash.digest('hex') !== artifact.sha256) {
      throw new Error(tier+': package bytes do not match the signed digest and size.');
    }
    verified.push({tier,version,bytes:size,sha256:artifact.sha256});
  }
  return verified;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({options:Object.fromEntries(['root','version','public-key'].map(k=>[k,{type:'string'}]))});
    const report = await verifyStagedUpdateRepositories({...values,publicKey:values['public-key']});
    console.log(JSON.stringify(report,null,2));
  } catch (error) {
    console.error('Staged release not verified:',error.message);
    process.exitCode=1;
  }
}
