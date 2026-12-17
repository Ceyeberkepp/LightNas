import { createHash, createPrivateKey, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, opendir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';

const MANIFEST = 'manifest.json';
const MAX_MANIFEST = 64 * 1024;
const MAX_ARTIFACT = 256 * 1024 * 1024;
const MAX_BUNDLE = 1024 * 1024 * 1024;
const DIR = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const LINUX_O_PATH = constants.O_PATH ?? 0o10000000;
const SOURCE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const ARTIFACT = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const signaturePayload = (sourceId, bundleId, manifestSha256) =>
  Buffer.from(`LightNAS external backup intake v1\n${sourceId}\n${bundleId}\n${manifestSha256}\n`, 'utf8');
const contained = (root, path) => root === path || path.startsWith(root + '/');
const localPath = path => typeof path === 'string' && isAbsolute(path) && path !== '/' &&
  !path.endsWith('/') && normalize(path) === path && !path.includes('\0');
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
    if (!exact(entry, ['name', 'size', 'sha256']) || !valid(ARTIFACT, entry.name) ||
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

async function checkedFile(dir, name, device, limit, { expectedSize, collect = false, copyPath, expectedLinks = 1n, privateFile = false } = {}) {
  const path = at(dir, name);
  const pinned = await open(path, LINUX_O_PATH | constants.O_NOFOLLOW);
  let file, copy;
  try {
    const initial = await pinned.stat(big);
    if (!initial.isFile() || (privateFile && (initial.uid !== BigInt(process.getuid()) || (initial.mode & 0o077n) !== 0n)) || initial.dev !== device || initial.nlink !== expectedLinks ||
        initial.size < 0n || initial.size > BigInt(limit) ||
        (expectedSize !== undefined && initial.size !== BigInt(expectedSize))) throw invalid();
    file = await open(at(pinned), constants.O_RDONLY | constants.O_NONBLOCK);
    if (!sameFile(initial, await file.stat(big))) throw invalid();
    if (copyPath) copy = await open(copyPath, 'wx', 0o600);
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
      if (copy) await copy.writeFile(part);
      if (bytes) bytes.set(part, offset);
      offset += bytesRead;
    }
    if ((await file.read(buffer, 0, 1, size)).bytesRead !== 0 ||
        !sameFile(initial, await file.stat(big)) || !sameFile(initial, await lstat(path, big))) throw invalid();
    if (copy) await copy.sync();
    return { bytes, hash: hash.digest('hex'), initial, path };
  } finally {
    await Promise.allSettled([copy, file, pinned].filter(Boolean).map(handle => handle.close()));
  }
}

// The producer key comes from trusted appliance configuration, never a bundle.
export function createExternalBackupIntake(config) {
  return createVerifier(config);
}

function createVerifier({ root, sourceId, producerPublicKey }, copyDirectory, verifiedRoot) {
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
    const payload = signaturePayload(sourceId, bundleId, manifestSha256);
    if (!verify(null, payload, key, decoded)) throw invalid();
    const handles = [];
    try {
      const intake = verifiedRoot ?? await open(root, DIR);
      if (!verifiedRoot) handles.push(intake);
      const device = (await intake.stat(big)).dev;
      const source = await open(at(intake, sourceId), DIR);handles.push(source);
      if ((await source.stat(big)).dev !== device) throw invalid();
      const bundle = await open(at(source, bundleId), DIR);handles.push(bundle);
      const initial = await bundle.stat(big);
      if (initial.dev !== device) throw invalid();
      const manifest = await checkedFile(bundle, MANIFEST, device, MAX_MANIFEST, { collect: true, copyPath: copyDirectory && join(copyDirectory, MANIFEST) });
      if (manifest.hash !== manifestSha256) throw invalid();
      const { artifacts, totalBytes } = parseManifest(manifest.bytes, sourceId, bundleId);
      const expectedEntries = new Set([MANIFEST, ...artifacts.map(entry => entry.name)]);
      for await (const entry of await opendir(at(bundle))) {
        if (!expectedEntries.delete(entry.name) || !entry.isFile()) throw invalid();
      }
      if (expectedEntries.size) throw invalid();
      const checked = [manifest];
      for (const artifact of artifacts) {
        const verified = await checkedFile(bundle, artifact.name, device, MAX_ARTIFACT, { expectedSize: artifact.size,
          copyPath: copyDirectory && join(copyDirectory, artifact.name) });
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

async function syncDirectory(path) {
  const fd = await open(path, DIR);
  try { await fd.sync(); } finally { await fd.close(); }
}

// The storage administrator controls both roots, their ancestors and mount layout.
// Never expose the private store to producers or modify it outside the service.
export function createExternalBackupSealer({ storeRoot, ...config }) {
  createVerifier(config); // Validate source and key before touching storage.
  if (typeof storeRoot !== 'string' || !isAbsolute(storeRoot) || normalize(storeRoot) !== storeRoot || storeRoot === '/') {
    throw new TypeError('A separate operator-controlled backup store is required.');
  }
  return async function sealIncomingBundle(input) {
    if (!exact(input, ['version', 'sourceId', 'bundleId', 'manifestSha256', 'signature'])) throw invalid();
    const proof = { ...input };
    if (!valid(UUID, proof.bundleId)) throw invalid();
    const [incoming, store] = await Promise.all([realpath(config.root), realpath(storeRoot)]);
    const storeStat = await lstat(storeRoot);
    if (!storeStat.isDirectory() || storeStat.uid !== process.getuid() || (storeStat.mode & 0o077) !== 0 ||
        store === incoming || store.startsWith(incoming + '/') || incoming.startsWith(store + '/')) {
      throw new Error('A separate private backup store owned by the service is required.');
    }
    const stage = await mkdtemp(join(store, '.bundle-'));
    const receiptPath = join(store, `${config.sourceId}.${proof.bundleId}.json`);
    let published = false;
    try {
      const source = join(stage, config.sourceId);
      const bundle = join(source, proof.bundleId);
      await mkdir(source, { mode: 0o700 });
      await mkdir(bundle, { mode: 0o700 });
      const expected = await createVerifier(config, bundle)(proof);
      const actual = await createVerifier({ ...config, root: stage })(proof);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw invalid();
      const receipt = { version: 1, ...actual, state: 'sealed-and-verified', object: basename(stage), proof };
      const stagingReceipt = join(stage, 'receipt.json');
      const receiptFile = await open(stagingReceipt, 'wx', 0o600);
      try {
        await receiptFile.writeFile(JSON.stringify(receipt) + '\n');
        await receiptFile.sync();
      } finally { await receiptFile.close(); }
      await syncDirectory(bundle);
      await syncDirectory(source);
      await syncDirectory(stage);
      // Persist the data first. The atomic, no-replace index link makes it visible.
      await syncDirectory(store);
      try { await link(stagingReceipt, receiptPath); }
      catch (error) {
        if (error.code === 'EEXIST') throw new Error('This backup bundle is already sealed.');
        throw error;
      }
      published = true;
      try { await syncDirectory(store); }
      catch { throw new Error('The backup receipt was published, but its durability could not be confirmed.'); }
      return receipt;
    } finally {
      if (!published) await rm(stage, { recursive: true, force: true });
    }
  };
}

// Rechecks a receipt-indexed object without creating any file or contacting the
// producer. A successful check is byte-level evidence, not a restore.
export function createExternalBackupRecoveryCheck(config) {
  return createRecoveryCheck(config);
}

// List only operator-indexed receipt identifiers, not filenames or backup data.
// The picker is not integrity evidence; selection still requires a full recheck.
export async function listIndexedExternalBackups({storeRoot, sourceId, producerPublicKey}) {
  createVerifier({root:storeRoot, sourceId, producerPublicKey});
  let store, directory;
  try {
    store = await open(storeRoot, DIR);
    const stat = await store.stat(big);
    if (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) !== 0n) throw invalid();
    directory = await opendir(at(store));
    const candidates = [];
    const prefix = sourceId + '.';
    let scanned = 0, limited = false;
    for (;;) {
      const entry = await directory.read();
      if (!entry) break;
      if (++scanned > 4096) { limited = true; break; }
      if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.json')) continue;
      const bundleId = entry.name.slice(prefix.length,-5);
      if (!valid(UUID,bundleId)) continue;
      try {
        const info = await lstat(at(store,entry.name),big);
        if (!info.isFile() || info.dev !== stat.dev || info.uid !== stat.uid ||
            (info.mode & 0o077n) !== 0n || info.nlink !== 2n || info.size < 1n || info.size > 4096n) continue;
        candidates.push({bundleId, indexedAtMs:Number(info.mtimeMs)});
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    candidates.sort((a,b)=>b.indexedAtMs-a.indexedAtMs || a.bundleId.localeCompare(b.bundleId));
    return {entries:candidates.slice(0,50),limited:limited || candidates.length>50};
  } finally {
    await directory?.close().catch(()=>{});
    await store?.close().catch(()=>{});
  }
}

function createRecoveryCheck({ storeRoot, sourceId, producerPublicKey }, copyTo, includeProof = false) {
  const config = { root: storeRoot, sourceId, producerPublicKey };
  createVerifier(config);
  return async function checkSealedBundle(bundleId) {
    if (!valid(UUID, bundleId)) throw invalid();
    let store, object;
    try {
      store = await open(storeRoot, DIR);
      const stat = await store.stat(big);
      if (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) !== 0n) throw invalid();
      const name = `${sourceId}.${bundleId}.json`;
      const receiptFile = await checkedFile(store, name, stat.dev, 4096, { collect: true, expectedLinks: 2n });
      const receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(receiptFile.bytes));
      if (!exact(receipt, ['version', 'state', 'object', 'sourceId', 'bundleId', 'artifactCount', 'totalBytes',
          'producerKeySha256', 'manifestSha256', 'restoreTested', 'proof']) || receipt.version !== 1 ||
          receipt.state !== 'sealed-and-verified' || receipt.sourceId !== sourceId || receipt.bundleId !== bundleId ||
          receipt.restoreTested !== false || !valid(/^\.bundle-[a-zA-Z0-9]{6}$/, receipt.object) ||
          receipt.proof?.bundleId !== bundleId) throw invalid();
      object = await open(at(store, receipt.object), DIR);
      const original = await object.stat(big);
      if (original.dev !== stat.dev || original.uid !== stat.uid || (original.mode & 0o077n) !== 0n ||
          !sameFile(receiptFile.initial, await lstat(at(object, 'receipt.json'), big))) throw invalid();
      const copy = copyTo && await copyTo(bundleId);
      const evidence = await createVerifier(config, copy?.bundle, object)(receipt.proof);
      for (const key of ['producerKeySha256', 'artifactCount', 'totalBytes', 'manifestSha256']) {
        if (evidence[key] !== receipt[key]) throw invalid();
      }
      if (!sameFile(receiptFile.initial, await lstat(receiptFile.path, big)) ||
          !sameFile(receiptFile.initial, await lstat(at(object, 'receipt.json'), big)) ||
          !sameDir(original, await lstat(at(store, receipt.object), big))) throw invalid();
      if (copy) {
        const copied = await createVerifier({ ...config, root: copy.stage })(receipt.proof);
        if (JSON.stringify(copied) !== JSON.stringify(evidence)) throw invalid();
        return { ...evidence, state: 'artifact-recovery-rehearsal-passed', artifactCopyTested: true,
          ...(includeProof ? { proof:receipt.proof } : {}) };
      }
      return { ...evidence, state: 'sealed-copy-reverified' };
    } catch {
      throw new Error('The sealed backup did not pass recovery verification.');
    } finally {
      await Promise.allSettled([object, store].filter(Boolean).map(handle => handle.close()));
    }
  };
}

// Copies only raw artifacts to a new private scratch directory, rechecks them,
// and then removes that directory. The application itself is never restored.
export function createExternalBackupRecoveryRehearsal({ rehearsalRoot, ...config }) {
  createRecoveryCheck(config);
  if (typeof rehearsalRoot !== 'string' || !isAbsolute(rehearsalRoot) || normalize(rehearsalRoot) !== rehearsalRoot ||
      rehearsalRoot === '/' || rehearsalRoot.endsWith('/')) throw new TypeError('A private rehearsal root is required.');
  return async function rehearseSealedBundle(bundleId) {
    const [scratchPath, storePath] = await Promise.all([realpath(rehearsalRoot), realpath(config.storeRoot)]);
    if (scratchPath === storePath || scratchPath.startsWith(storePath + '/') || storePath.startsWith(scratchPath + '/')) {
      throw new Error('The rehearsal root must be separate from the backup store.');
    }
    const scratch = await open(rehearsalRoot, DIR);
    let stage;
    try {
      const info = await scratch.stat(big);
      const storeInfo = await lstat(storePath, big);
      if (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n ||
          (storeInfo.ino === info.ino && storeInfo.dev === info.dev)) throw new Error('A private rehearsal root is required.');
      return await createRecoveryCheck(config, async id => {
        stage = await mkdtemp(at(scratch, '.rehearsal-'));
        const source = join(stage, config.sourceId);
        const bundle = join(source, id);
        await mkdir(source, { mode: 0o700 });
        await mkdir(bundle, { mode: 0o700 });
        return { stage, bundle };
      })(bundleId);
    } finally {
      try { if (stage) await rm(stage, { recursive: true, force: true }); }
      finally { await scratch.close(); }
    }
  };
}

// Export an already sealed, authenticated archive to an admin-selected
// private directory without extracting it or overwriting an existing export.
export function createExternalBackupRecoveryExport({ exportRoot, root, rehearsalRoot, ...config }) {
  createRecoveryCheck(config);
  if (![exportRoot, root, rehearsalRoot, config.storeRoot].every(localPath)) {
    throw new TypeError('Use separate operator-controlled paths for backup exports.');
  }
  return async function exportSealedBundle(bundleId) {
    if (!valid(UUID, bundleId)) throw invalid();
    const destination = await realpath(exportRoot);
    if (destination !== exportRoot) throw new Error('Use the canonical private backup export root.');
    // The original incoming source may be offline. Use its configured
    // canonical path if temporarily absent, while all present roots must
    // resolve away from the export folder.
    const separate = await Promise.all([root,rehearsalRoot,config.storeRoot].map(async path => {
      try { return await realpath(path); }
      catch (error) { if (error.code === 'ENOENT') return path; throw error; }
    }));
    if (separate.some(path => contained(path,destination) || contained(destination,path))) {
      throw new Error('Keep backup exports separate from intake, store and rehearsal directories.');
    }
    const exportDir = await open(destination,DIR);
    let stage, committed = false;
    try {
      const info = await exportDir.stat(big);
      for (const path of separate) {
        try {
          const other = await lstat(path,big);
          if (other.ino === info.ino && other.dev === info.dev) {
            throw new Error('The export root aliases another backup directory.');
          }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      if (info.uid !== BigInt(process.getuid()) || (info.mode & 0o077n) !== 0n) {
        throw new Error('A private backup export root owned by the operator is required.');
      }
      let bundle, parent;
      const {proof,...evidence} = await createRecoveryCheck(config, async id => {
        stage = await mkdtemp(at(exportDir,'recovery-'));
        parent = join(stage,config.sourceId);
        bundle = join(parent,id);
        await mkdir(parent,{mode:0o700});
        await mkdir(bundle,{mode:0o700});
        return {stage,bundle};
      },true)(bundleId);
      const receipt = {
        ...evidence, state:'artifact-export-verified', restoreTested:false,
        proof, artifactDirectory:config.sourceId+'/'+bundleId,
      };
      const draft = join(stage,'.export-pending');
      const file = await open(draft,'wx',0o600);
      try { await file.writeFile(JSON.stringify(receipt)+'\n'); await file.sync(); }
      finally { await file.close(); }
      await syncDirectory(bundle);
      await syncDirectory(parent);
      await syncDirectory(stage);
      await syncDirectory(destination);
      await link(draft,join(stage,'export.json'));
      committed = true;
      await rm(draft);
      try { await syncDirectory(stage); await syncDirectory(destination); }
      catch { throw new Error('The export was recorded, but its durability could not be confirmed.'); }
      const {proof:_,...summary} = receipt;
      return {...summary,exportDirectory:join(destination,basename(stage))};
    } finally {
      try { if (stage && !committed) await rm(stage,{recursive:true,force:true}); }
      finally { await exportDir.close(); }
    }
  };
}

// Recheck a completed portable export on an independent Linux machine.
// The source ID, expected bundle ID and producer key come from the operator,
// not from export.json. The export is read only, never unpacked or restored.
export async function verifyExternalBackupExport({ exportDirectory, sourceId, bundleId, producerPublicKey }) {
  let directory;
  try {
    if (!localPath(exportDirectory) || !valid(SOURCE, sourceId) || !valid(UUID, bundleId) ||
        await realpath(exportDirectory) !== exportDirectory) throw invalid();
    directory = await open(exportDirectory, DIR);
    const before = await directory.stat(big);
    const file = await checkedFile(directory, 'export.json', before.dev, 4096, { collect: true });
    const receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes));
    if (!exact(receipt, ['state', 'sourceId', 'bundleId', 'artifactCount', 'totalBytes', 'producerKeySha256',
      'manifestSha256', 'restoreTested', 'artifactCopyTested', 'proof', 'artifactDirectory']) ||
      receipt.state !== 'artifact-export-verified' || receipt.sourceId !== sourceId ||
      receipt.bundleId !== bundleId || receipt.proof?.bundleId !== bundleId ||
      receipt.restoreTested !== false || receipt.artifactCopyTested !== true ||
      receipt.artifactDirectory !== sourceId + '/' + bundleId) throw invalid();
    const evidence = await createVerifier({ root: exportDirectory, sourceId, producerPublicKey }, undefined, directory)(receipt.proof);
    for (const key of ['producerKeySha256', 'artifactCount', 'totalBytes', 'manifestSha256']) {
      if (evidence[key] !== receipt[key]) throw invalid();
    }
    if (!sameFile(file.initial, await lstat(file.path, big)) ||
        !sameDir(before, await directory.stat(big)) ||
        !sameDir(before, await lstat(exportDirectory,big))) throw invalid();
    return { ...evidence, state: 'export-bytes-reverified', restoreTested: false };
  } catch {
    throw new Error('The portable backup export did not pass verification.');
  } finally { await directory?.close(); }
}

// Run on the producer using finished exports in a dedicated input directory.
// Only regular, bounded artifacts are copied; nothing is sent over the network.
export async function prepareExternalBackup({ input, outputRoot, keyPath, sourceId }) {
  if (process.platform !== 'linux' || !valid(SOURCE, sourceId) ||
      ![input, outputRoot, keyPath].every(localPath)) throw new Error('Use absolute producer paths and a valid source ID.');
  const [incoming, outgoing, keyParent] = await Promise.all([
    realpath(input), realpath(outputRoot), realpath(dirname(keyPath)),
  ]);
  if (contained(incoming, outgoing) || contained(outgoing, incoming) ||
      contained(incoming, keyParent) || contained(outgoing, keyParent)) {
    throw new Error('Keep the producer key and output outside the artifact directory.');
  }
  let source, destination, keys, stage, retain = false;
  try {
    source = await open(input, DIR);
    destination = await open(outputRoot, DIR);
    keys = await open(keyParent, DIR);
    const start = await source.stat(big);
    const output = await destination.stat(big);
    if (output.uid !== BigInt(process.getuid()) || (output.mode & 0o077n) !== 0n ||
        (start.dev === output.dev && start.ino === output.ino)) throw invalid();
    const keyStat = await keys.stat(big);
    if (keyStat.dev === start.dev && keyStat.ino === start.ino) throw invalid();
    const secret = await checkedFile(keys, basename(keyPath), keyStat.dev, 4096, { collect: true, privateFile: true });
    let privateKey;
    try {
      privateKey = createPrivateKey(secret.bytes);
      if (privateKey.asymmetricKeyType !== 'ed25519') throw invalid();
    } finally { secret.bytes.fill(0); }
    const files = [];
    const names = new Set([MANIFEST]);
    let total = 0;
    for await (const entry of await opendir(at(source))) {
      const name = entry.name;
      if (files.length === 64 || !entry.isFile() || !valid(ARTIFACT, name) || name.endsWith('.') ||
          names.has(name.toLowerCase())) throw invalid();
      const info = await lstat(at(source, name), big);
      if (!info.isFile() || info.dev !== start.dev || info.nlink !== 1n || info.size > BigInt(MAX_ARTIFACT) ||
          (info.dev === secret.initial.dev && info.ino === secret.initial.ino)) throw invalid();
      total += Number(info.size);
      if (total > MAX_BUNDLE) throw invalid();
      names.add(name.toLowerCase());
      files.push({ name, info });
    }
    if (!files.length) throw invalid();
    files.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
    const bundleId = randomUUID();
    stage = await mkdtemp(at(destination, '.prepared-'));
    const sourceDir = join(stage, sourceId);
    const bundle = join(sourceDir, bundleId);
    await mkdir(sourceDir, { mode: 0o700 });
    await mkdir(bundle, { mode: 0o700 });
    const artifacts = [];
    for (const { name, info } of files) {
      const content = await checkedFile(source, name, start.dev, MAX_ARTIFACT,
        { expectedSize: Number(info.size), copyPath: join(bundle, name) });
      if (!sameFile(content.initial, info)) throw invalid();
      artifacts.push({ name, size: Number(info.size), sha256: content.hash });
    }
    for (const { name, info } of files) if (!sameFile(info, await lstat(at(source, name), big))) throw invalid();
    if (!sameDir(start, await source.stat(big))) throw invalid();
    const manifest = Buffer.from(JSON.stringify({ version: 1, sourceId, bundleId, artifacts }));
    const manifestSha256 = createHash('sha256').update(manifest).digest('hex');
    const proof = { version: 1, sourceId, bundleId, manifestSha256,
      signature: sign(null, signaturePayload(sourceId, bundleId, manifestSha256), privateKey).toString('base64url') };
    const manifestFile = await open(join(bundle, MANIFEST), 'wx', 0o600);
    try { await manifestFile.writeFile(manifest); await manifestFile.sync(); }
    finally { await manifestFile.close(); }
    const producerPublicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
    await createExternalBackupIntake({ root: stage, sourceId, producerPublicKey })(proof);
    await syncDirectory(bundle);
    await syncDirectory(sourceDir);
    await syncDirectory(stage);
    await destination.sync();
    retain = true;
    return { bundleDirectory: join(outgoing, basename(stage), sourceId, bundleId), proof };
  } finally {
    try { if (stage && !retain) await rm(stage, { recursive: true, force: true }); }
    finally { await Promise.allSettled([keys, destination, source].filter(Boolean).map(fd => fd.close())); }
  }
}
