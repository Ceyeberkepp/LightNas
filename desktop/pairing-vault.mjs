import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, rename, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { portableParts } from './sync-plan.mjs';

const limit = 64 * 1024;
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/.test(value);
const tokenSuffix = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\\.[A-Za-z0-9_-]{43}';
const readToken = new RegExp('^lnsync1\\.' + tokenSuffix + '$');
const createToken = new RegExp('^lncreate1\\.' + tokenSuffix + '$');
const tokenMatches = (token, expected) => typeof token === 'string' && expected.test(token);
const unavailable = () => Object.assign(new Error('Protected desktop pairing storage is unavailable.'), { code: 'DESKTOP_VAULT_UNAVAILABLE' });
const invalid = () => new Error('Saved desktop pairing is invalid or belongs to another connection.');

function vaultIO(directory,safeStorage,platform) {
  if (!isAbsolute(directory)) throw invalid();
  const path=join(directory,'desktop-pairing.sealed');
  const privateFile = stat => platform === 'win32' || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
  async function privateDirectory() {
    if (!['win32', 'darwin'].includes(platform)) throw unavailable();
    const stat = await lstat(directory);
    if (!stat.isDirectory() || !privateFile(stat) || await realpath(directory) !== resolve(directory)) throw unavailable();
  }
  async function ready() {
    if (typeof safeStorage?.isAsyncEncryptionAvailable !== 'function' ||
        typeof safeStorage?.encryptStringAsync !== 'function' ||
        typeof safeStorage?.decryptStringAsync !== 'function') throw unavailable();
    try { if (!await safeStorage.isAsyncEncryptionAvailable()) throw unavailable(); }
    catch { throw unavailable(); }
    await privateDirectory();
  }
  async function readRecord(recordPath=path) {
    await ready();
    const before = await lstat(recordPath).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!before) return null;
    if (!before.isFile() || !privateFile(before) || before.size < 1 || before.size > limit) throw invalid();
    const fd = await open(recordPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let sealed;
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || !privateFile(stat) || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) throw invalid();
      sealed = Buffer.alloc(stat.size);
      const { bytesRead } = await fd.read(sealed, 0, sealed.length, 0);
      if (bytesRead !== sealed.length || (await fd.stat()).size !== stat.size) throw invalid();
    } finally { await fd.close(); }
    let record;
    try {
      const decoded = await safeStorage.decryptStringAsync(sealed);
      // Re-pair for now instead of keeping stale encrypted material.
      if (decoded?.shouldReEncrypt) throw invalid();
      record = JSON.parse(decoded?.result);
    } catch { throw invalid(); }
    return record;
  }
  return {path,privateFile,privateDirectory,ready,readRecord};
}

// Read connection metadata only from the same authenticated OS vault as the
// credentials. Never return the credential to callers doing just discovery.
export async function discoverDesktopPairingConnection({directory,safeStorage,platform=process.platform}={}) {
  const record=await vaultIO(directory,safeStorage,platform).readRecord();
  if (!record || record.version===1) return null;
  if (record.version!==2 || !id(record.identity) || !id(record.deviceId) ||
      typeof record.origin!=='string' || typeof record.certificate!=='string' ||
      Buffer.byteLength(record.certificate)>32*1024) throw invalid();
  const origin=new URL(record.origin);
  if (origin.protocol!=='https:' || origin.origin!==record.origin) throw invalid();
  const ca=record.certificate||undefined;
  if ((ca?createHash('sha256').update(ca).digest('hex'):null)!==record.trust) throw invalid();
  return {origin:origin.origin,expectedIdentity:record.identity,deviceId:record.deviceId,ca};
}

// Main-process only. The caller supplies a canonical app-owned private
// directory and chooses when to remember a pairing. No persistence occurs
// on construction. Until a Linux Secret Service/keyring is qualified, never
// write credentials there through Electron's potentially fallback backend.
export function createDesktopPairingVault({ directory, origin, identity, deviceId, ca, safeStorage, discoverable = false, platform = process.platform } = {}) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || !id(identity) || !id(deviceId) ||
      !isAbsolute(directory) || (ca !== undefined && !(typeof ca === 'string' || Buffer.isBuffer(ca)))) throw invalid();
  const trust = Buffer.isBuffer(ca) ? Buffer.from(ca) : ca;
  const certificate=discoverable && trust!==undefined ? Buffer.from(trust).toString('utf8') : '';
  if (Buffer.byteLength(certificate)>32*1024) throw invalid();
  const binding = { version: discoverable?2:1, origin, identity, deviceId,
    trust: trust === undefined ? null : createHash('sha256').update(trust).digest('hex'), ...(discoverable?{certificate}:{}) };
  const path = join(directory, 'desktop-pairing.sealed');
  const {privateFile,privateDirectory,ready,readRecord}=vaultIO(directory,safeStorage,platform);
  const matches = value => value && Object.entries(binding).every(([key, expected]) => value[key] === expected);
  function credentials(value) {
    if (!tokenMatches(value?.token, readToken) || (Object.hasOwn(value, 'createToken') && !tokenMatches(value.createToken, createToken))) throw invalid();
    return { token: value.token, ...(value.createToken ? { createToken: value.createToken } : {}) };
  }
  const folderPath=join(directory,'desktop-folder.sealed');
  const reviewPath=join(directory,'desktop-manual-review.sealed');
  const folderFields=value=>typeof value?.path==='string' && isAbsolute(value.path) &&
    Buffer.byteLength(value.path)<=4096 && !value.path.includes('\0') &&
    typeof value.fingerprint==='string' && /^-?\d+:-?\d+:-?\d+$/.test(value.fingerprint) && value.fingerprint.length<=100;
  const tokenRef=token=>createHash('sha256').update(token).digest('hex');
  async function pairedTokenRef() {
    const record=await readRecord();
    if (!matches(record)) throw invalid();
    return tokenRef(credentials(record).token);
  }
  async function removePrivate(file) {
    const info=await lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if (!info) return;
    if (!info.isFile() || !privateFile(info)) throw invalid();
    await unlink(file);
  }
  const fingerprint=value=>typeof value==='string' && value.length<=100 && /^-?\d+:-?\d+:-?\d+$/.test(value);
  const reviewFields=value=>typeof value?.name==='string' && portableParts(value.name)?.length===1 &&
    typeof value.sha256==='string' && /^[a-f0-9]{64}$/.test(value.sha256) && fingerprint(value.reviewFingerprint);
  async function reviewScope() {
    const pairing=await pairedTokenRef();
    const savedFolder=await readRecord(folderPath);
    if (savedFolder?.pairing!==pairing || !folderFields(savedFolder) || Object.keys(savedFolder).length!==3) throw invalid();
    // Bind the receipt to the exact remembered folder as well as the grant.
    return {pairing,folder:tokenRef(JSON.stringify([savedFolder.path,savedFolder.fingerprint]))};
  }
  async function reviewStillScoped(scope) {
    const next=await reviewScope();
    return next.pairing===scope.pairing && next.folder===scope.folder;
  }
  return Object.freeze({
    async saveFolder(folder) {
      if (!folderFields(folder)) throw invalid();
      const pairing=await pairedTokenRef();
      const record={pairing,path:folder.path,fingerprint:folder.fingerprint};
      const sealed=await safeStorage.encryptStringAsync(JSON.stringify(record));
      if (!Buffer.isBuffer(sealed) || !sealed.length || sealed.length>limit) throw unavailable();
      const temp=join(directory,'.desktop-folder-'+randomUUID()+'.tmp');
      const fd=await open(temp,'wx',0o600);
      try {
        try { await fd.writeFile(sealed); await fd.sync(); } finally { await fd.close(); }
        if (await pairedTokenRef()!==pairing) throw invalid();
        // Replacing this private reference never opens or edits files in the selected folder.
        await rename(temp,folderPath);
      } finally { await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;}); }
    },
    async loadFolder() {
      const pairing=await pairedTokenRef();
      const record=await readRecord(folderPath);
      if (!record || record.pairing!==pairing) return null;
      if (!folderFields(record) || Object.keys(record).length!==3) throw invalid();
      return {path:record.path,fingerprint:record.fingerprint};
    },
    // Dormant main-process contract. Only a trusted caller that has manually
    // saved a verified review copy and obtained separate consent may seal it.
    // No path, copy bytes, or NAS credentials are written in this record.
    async sealManualReviewDescriptor(descriptor,confirmRememberReview) {
      if (!reviewFields(descriptor) || typeof confirmRememberReview!=='function') throw invalid();
      const {name,sha256,reviewFingerprint}=descriptor;
      const scope=await reviewScope();
      if (await confirmRememberReview()!==true) return false;
      if (!await reviewStillScoped(scope)) throw invalid();
      const sealed=await safeStorage.encryptStringAsync(JSON.stringify({version:1,...scope,name,sha256,reviewFingerprint}));
      if (!Buffer.isBuffer(sealed) || !sealed.length || sealed.length>limit) throw unavailable();
      const temp=join(directory,'.desktop-review-'+randomUUID()+'.tmp');
      const fd=await open(temp,'wx',0o600);
      try {
        try { await fd.writeFile(sealed); await fd.sync(); } finally { await fd.close(); }
        if (!await reviewStillScoped(scope)) throw invalid();
        // A previously saved receipt is never silently overwritten.
        await link(temp,reviewPath);
      } finally { await unlink(temp); }
      return true;
    },
    // Caller must already have a new native folder selection, and must
    // explicitly revalidate this exact enrolled read grant before disclosure.
    // Receipt lookup returns bounded metadata only and neither opens the
    // review copy nor starts sync. File identity recheck is a later step.
    async readManualReviewDescriptor({reviewFingerprint,verifyActiveGrant}={}) {
      if (!fingerprint(reviewFingerprint) || typeof verifyActiveGrant!=='function') return null;
      const scope=await reviewScope();
      const record=await readRecord(reviewPath);
      if (!record || record.version!==1 || !reviewFields(record) || Object.keys(record).length!==6 ||
          record.pairing!==scope.pairing || record.folder!==scope.folder || record.reviewFingerprint!==reviewFingerprint) return null;
      const current=await readRecord();
      if (!matches(current)) throw invalid();
      const {token}=credentials(current);
      if (tokenRef(token)!==scope.pairing) return null;
      if (await verifyActiveGrant({origin,identity,deviceId,token,ca:Buffer.isBuffer(trust)?Buffer.from(trust):trust})!==true ||
          !await reviewStillScoped(scope)) return null;
      return {name:record.name,sha256:record.sha256};
    },
    async save(client) {
      if (!client || client.origin !== origin || client.identity !== identity || client.deviceId !== deviceId ||
          (client.ca === undefined) !== (trust === undefined) ||
          (trust !== undefined && (!(typeof client.ca === 'string' || Buffer.isBuffer(client.ca)) ||
            createHash('sha256').update(client.ca).digest('hex') !== binding.trust))) throw invalid();
      const record = { ...binding, ...credentials(client) };
      await ready();
      let sealed;
      try { sealed = await safeStorage.encryptStringAsync(JSON.stringify(record)); }
      catch { throw unavailable(); }
      if (!Buffer.isBuffer(sealed) || !sealed.length || sealed.length > limit) throw unavailable();
      const temp = join(directory, '.desktop-pairing-' + randomUUID() + '.tmp');
      const fd = await open(temp, 'wx', 0o600);
      try {
        try { await fd.writeFile(sealed); await fd.sync(); } finally { await fd.close(); }
        // Exclusive publication: an existing credential or link is not replaced.
        await link(temp, path);
      } finally { await unlink(temp); }
    },
    async forget() {
      // Local only; this never contacts the NAS or affects other devices.
      // Forget is available even if the OS no longer decrypts the old record.
      await privateDirectory();
      await removePrivate(folderPath);
      await removePrivate(path);
      // A malformed optional descriptor must not stop forgetting credentials.
      await removePrivate(reviewPath).catch(()=>{});
    },
    async load() {
      const record=await readRecord();
      if (record===null) return null;
      if (!matches(record) || Object.keys(record).length !== 6 + Number(discoverable) + Number(Object.hasOwn(record, 'createToken'))) throw invalid();
      return { origin, identity, deviceId, ca: Buffer.isBuffer(trust) ? Buffer.from(trust) : trust, ...credentials(record) };
    },
  });
}
