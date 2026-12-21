// Build-time protection for an explicitly staged distribution, never live data.
// Signing authenticates release files; it does not make distributed code secret.
import {createHash, createPrivateKey, createPublicKey, sign, verify} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat, readdir, readFile, writeFile, realpath} from 'node:fs/promises';
import {join, resolve, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';

const MAX_FILES = 100000;
const MAX_MANIFEST = 32 * 1024 * 1024;
const privateKeyPattern = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
const forbidden = /(^|\/)(?:\.git|\.env(?:\..*)?|id_rsa|id_ed25519)(?:\/|$)|\.(?:map|pdb|dSYM|key)$/i;

async function fingerprint(path) {
  const hash = createHash('sha256');
  let tail = '', size = 0, keyFound = false;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    size += chunk.length;
    const text = tail + chunk.toString('latin1');
    if (privateKeyPattern.test(text)) keyFound = true;
    tail = text.slice(-128);
  }
  return {size, sha256: hash.digest('hex'), keyFound};
}

export async function inventoryRelease(root) {
  root = await realpath(root);
  const records = [];
  async function walk(dir, prefix = '') {
    for (const name of (await readdir(dir)).sort()) {
      const path = join(dir,name), rel = prefix + name;
      if (forbidden.test(rel) || /[\x00-\x1f\\]/.test(rel)) throw Error('Forbidden release artifact: ' + rel);
      const info = await lstat(path);
      if (info.isSymbolicLink()) throw Error('Symbolic links are not allowed in protected release staging: ' + rel);
      if (info.isDirectory()) { await walk(path,rel+'/'); continue; }
      if (!info.isFile()) throw Error('Non-regular release artifact: ' + rel);
      if (records.length >= MAX_FILES) throw Error('Release contains too many files');
      const {keyFound,...fingerprintFields} = await fingerprint(path);
      if (keyFound) throw Error('Private key marker detected in release artifact: ' + rel);
      const after = await lstat(path);
      if (after.ino !== info.ino || after.dev !== info.dev || after.size !== fingerprintFields.size || after.mtimeMs !== info.mtimeMs)
        throw Error('Release artifact changed while hashing: ' + rel);
      records.push({path:rel,...fingerprintFields});
    }
  }
  await walk(root);
  if (!records.length) throw Error('Release staging is empty');
  return records.sort((a,b)=>a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function keyOf(value, type) {
  const key = type === 'private' ? createPrivateKey(value) : createPublicKey(value);
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Release signing requires Ed25519');
  return key;
}

export async function sealRelease(root, privateKey) {
  const payload = JSON.stringify({format:'lightnas-release-v1',files:await inventoryRelease(root)});
  if (Buffer.byteLength(payload)>MAX_MANIFEST) throw Error('Release manifest exceeds size limit');
  return {payload,signature:sign(null,Buffer.from(payload),keyOf(privateKey,'private')).toString('base64url')};
}

export async function verifyRelease(root,envelope,publicKey) {
  if (!envelope || typeof envelope.payload !== 'string' || Buffer.byteLength(envelope.payload)>MAX_MANIFEST ||
      typeof envelope.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(envelope.signature))
    throw Error('Invalid release manifest');
  const signature = Buffer.from(envelope.signature,'base64url');
  if (signature.toString('base64url') !== envelope.signature || !verify(null,Buffer.from(envelope.payload),keyOf(publicKey,'public'),signature))
    throw Error('Release manifest signature invalid');
  const expected = JSON.stringify({format:'lightnas-release-v1',files:await inventoryRelease(root)});
  if (expected !== envelope.payload) throw Error('Release files do not match signed manifest');
  return true;
}

function outside(root,path) {
  const rel = relative(root,path);
  return rel === '..' || rel.startsWith('../') || isAbsolute(rel);
}
async function cli() {
  const [action,rootArg,keyArg,manifestArg,...extra] = process.argv.slice(2);
  if (!['seal','verify'].includes(action)||!rootArg||!keyArg||!manifestArg||extra.length)
    throw Error('Usage: node scripts/release-protection.mjs seal|verify STAGING KEY_PEM MANIFEST_JSON');
  const root = await realpath(rootArg);
  const keyPath = await realpath(keyArg);
  const manifestPath = join(await realpath(resolve(manifestArg,'..')),manifestArg.split('/').at(-1));
  if (!outside(root,keyPath)||!outside(root,manifestPath)) throw Error('Keys and manifests must be outside release staging');
  const key = await readFile(keyPath);
  if (action==='seal') {
    await writeFile(manifestPath, JSON.stringify(await sealRelease(root,key))+'\n',{flag:'wx',mode:0o600});
  } else {
    const info = await lstat(manifestPath);
    if (!info.isFile()||info.size>MAX_MANIFEST) throw Error('Manifest is not a bounded regular file');
    await verifyRelease(root,JSON.parse(await readFile(manifestPath,'utf8')),key);
  }
  console.log('Release protection '+action+' succeeded');
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) cli().catch(e=>{console.error(e.message);process.exitCode=1;});
