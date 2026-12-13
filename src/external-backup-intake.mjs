import { createHash, createPublicKey, verify } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';

const MANIFEST = 'manifest.json';
const MAX_MANIFEST = 64 * 1024;
const MAX_ARTIFACT = 256 * 1024 * 1024;
const MAX_BUNDLE = 1024 * 1024 * 1024;
const DIR = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const LINUX_O_PATH = constants.O_PATH ?? 0o10000000;
const SOURCE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const at = (fd, name = '') => join('/proc/self/fd', String(fd.fd), name);
const big = { bigint: true };
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const valid = (pattern, value) => typeof value === 'string' && pattern.test(value);
const sameFile = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].every(key => a[key] === b[key]);
const sameDir = (a, b) => a.isDirectory() && b.isDirectory() && ['dev', 'ino', 'mtimeNs', 'ctimeNs'].every(key => a[key] === b[key]);
const invalid = () => new Error('The incoming backup bundle did not pass verification.');

function parseManifest(bytes, sourceId, bundleId) {
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw invalid(); }
  if (!exact(value, ['version', 'sourceId', 'bundleId', 'artifacts']) || value.version !== 1 ||
      value.sourceId !== sourceId || value.bundleId !== bundleId || !Array.isArray(value.artifacts) ||
      value.artifacts.length < 1 || value.artifacts.length > 64) throw invalid();
  const names = new Set([MANIFEST]);
  let totalBytes = 0;
  const artifacts = value.artifacts.map(entry => {
    if (!exact(entry, ['name', 'size', 'sha256']) || !valid(/^[a-z0-9][a-z0-9._-]{0,127}$/i, entry.name) ||
        entry.name.endsWith('.') || names.has(entry.name.toLowerCase()) ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_ARTIFACT ||
        !valid(SHA, entry.sha256)) throw invalid();
    totalBytes += entry.size;
    if (totalBytes > MAX_BUNDLE) throw invalid();
    names.add(entry.name.toLowerCase());
    return { name: entry.name, size: entry.size, sha256: entry.sha256 };
  });
  return { artifacts, totalBytes };
}

async function checkedFile(dir, name, device, limit, { expectedSize, collect = false } = {}) {
  const path = at(dir, name);
  const pinned = await open(path, LINUX_O_PATH | constants.O_NOFOLLOW);
  let file;
  try {
    const initial = await pinned.stat(big);
    if (!initial.isFile() || initial.dev !== device || initial.nlink !== 1n ||
        initial.size < 0n || initial.size > BigInt(limit) ||
        (expectedSize !== undefined && initial.size !== BigInt(expectedSize))) throw invalid();
    file = await open(at(pinned), constants.O_RDONLY | constants.O_NONBLOCK);
    if (!sameFile(initial, await file.stat(big))) throw invalid();
    const size = Number(initial.size);
    const bytes = collect ? Buffer.alloc(size) : undefined;
    const buffer = Buffer.alloc(Math.min(256 * 1024, size + 1));
    const hash = createHash('sha256');
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
      if (!bytesRead) throw invalid();
      const part = buffer.subarray(0, bytesRead);
      hash.update(part);
      if (bytes) bytes.set(part, offset);
      offset += bytesRead;
    }
    if ((await file.read(buffer, 0, 1, size)).bytesRead !== 0 ||
        !sameFile(initial, await file.stat(big)) || !sameFile(initial, await lstat(path, big))) throw invalid();
    return { bytes, hash: hash.digest('hex'), initial, path };
  } finally {
    try { if (file) await file.close(); } finally { await pinned.close(); }
  }
}

// The producer key comes from trusted appliance configuration, never a bundle.
export function createExternalBackupIntake({ root, sourceId, producerPublicKey }) {
  if (process.platform !== 'linux' || typeof root !== 'string' || !isAbsolute(root) || root === '/' ||
      normalize(root) !== root || root.endsWith('/') || !valid(SOURCE, sourceId)) {
    throw new TypeError('An operator-configured Linux intake root and source are required.');
  }
  let key;
  try {
    if (typeof producerPublicKey !== 'string' || producerPublicKey.length > 256 ||
        !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=]+\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(producerPublicKey)) throw invalid();
    key = createPublicKey(producerPublicKey);
    if (key.asymmetricKeyType !== 'ed25519') throw invalid();
  } catch {
    throw new TypeError('An operator-registered Ed25519 public key is required.');
  }
  const producerKeySha256 = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  return async function verifyIncomingBundle(proof) {
    if (!exact(proof, ['version', 'sourceId', 'bundleId', 'manifestSha256', 'signature'])) throw invalid();
    const { version, sourceId: claimedSource, bundleId, manifestSha256, signature } = proof;
    if (version !== 1 || claimedSource !== sourceId || !valid(UUID, bundleId) || !valid(SHA, manifestSha256) ||
        !valid(/^[A-Za-z0-9_-]{86}$/, signature)) throw invalid();
    const decoded = Buffer.from(signature, 'base64url');
    if (decoded.length !== 64 || decoded.toString('base64url') !== signature) throw invalid();
    const payload = Buffer.from(`LightNAS external backup intake v1\n${sourceId}\n${bundleId}\n${manifestSha256}\n`, 'utf8');
    if (!verify(null, payload, key, decoded)) throw invalid();
    const handles = [];
    try {
      const intake = await open(root, DIR);handles.push(intake);
      const device = (await intake.stat(big)).dev;
      const source = await open(at(intake, sourceId), DIR);handles.push(source);
      if ((await source.stat(big)).dev !== device) throw invalid();
      const bundle = await open(at(source, bundleId), DIR);handles.push(bundle);
      const initial = await bundle.stat(big);
      if (initial.dev !== device) throw invalid();
      const manifest = await checkedFile(bundle, MANIFEST, device, MAX_MANIFEST, { collect: true });
      if (manifest.hash !== manifestSha256) throw invalid();
      const { artifacts, totalBytes } = parseManifest(manifest.bytes, sourceId, bundleId);
      const expectedEntries = new Set([MANIFEST, ...artifacts.map(entry => entry.name)]);
      for await (const entry of await opendir(at(bundle))) {
        if (!expectedEntries.delete(entry.name) || !entry.isFile()) throw invalid();
      }
      if (expectedEntries.size) throw invalid();
      const checked = [manifest];
      for (const artifact of artifacts) {
        const verified = await checkedFile(bundle, artifact.name, device, MAX_ARTIFACT, { expectedSize: artifact.size });
        if (verified.hash !== artifact.sha256) throw invalid();
        checked.push(verified);
      }
      for (const file of checked) if (!sameFile(file.initial, await lstat(file.path, big))) throw invalid();
      if (!sameDir(initial, await bundle.stat(big)) || !sameDir(initial, await lstat(at(source, bundleId), big))) throw invalid();
      return { state: 'producer-and-checksums-verified', producerKeySha256, sourceId, bundleId, artifactCount: artifacts.length, totalBytes, manifestSha256, restoreTested: false };
    } catch {
      // Untrusted pathnames and operating system errors stay off user-facing results.
      throw invalid();
    } finally {
      await Promise.allSettled(handles.reverse().map(handle => handle.close()));
    }
  };
}
