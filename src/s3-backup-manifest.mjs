import { createHash } from 'node:crypto';
import { NATIVE_S3_OBJECT_LIMIT } from './s3-backup-destination.mjs';

const MAX_MANIFEST = 4 * 1024 * 1024;
// Keep full-buffer consumers capped independently of staged IO.
export const S3_MANIFEST_FILE_LIMIT = 32 * 1024 * 1024;
export const S3_STAGED_FILE_LIMIT = 128 * 1024 * 1024;
const EMPTY_DIGEST = createHash('sha256').update('').digest('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isSize = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const exact = (object, keys) => object !== null && typeof object === 'object' && !Array.isArray(object) &&
  Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
const badManifest = () => new TypeError('Invalid or unsupported native S3 backup manifest.');

export function s3BackupPathComponents(path) {
  if (typeof path !== 'string' || !path.isWellFormed() || path.normalize('NFC') !== path || Buffer.byteLength(path) > 1024) {
    throw badManifest();
  }
  const components = path.split('/');
  if (components.length > 32 || components.some(part => !part || Buffer.byteLength(part) > 255 ||
      /[\\:\u0000-\u001f\u007f<>|?*"]|[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))) throw badManifest();
  return components;
}

function checkedManifest(value) {
  if (!exact(value, ['version', 'files']) || value.version !== 1 || !Array.isArray(value.files) || value.files.length > 1024) throw badManifest();
  let totalChunks = 0;
  const paths = new Map();
  const files = Array.from(value.files, (file) => {
    if (!exact(file, ['path', 'size', 'sha256', 'objects']) || !isSize(file.size, S3_STAGED_FILE_LIMIT) ||
        !isDigest(file.sha256) || !Array.isArray(file.objects) || file.objects.length > 128) throw badManifest();
    const components = s3BackupPathComponents(file.path);
    for (let depth = 1; depth <= components.length; depth++) {
      const spelling = components.slice(0, depth).join('/');
      const folded = spelling.toLowerCase().normalize('NFC');
      const isFile = depth === components.length;
      const previous = paths.get(folded);
      if (previous && (previous.spelling !== spelling || previous.isFile || isFile)) throw badManifest();
      if (!previous) paths.set(folded, { spelling, isFile });
    }
    totalChunks += file.objects.length;
    if (totalChunks > 4096) throw badManifest();
    let size = 0;
    const objects = Array.from(file.objects, object => {
      if (!exact(object, ['sha256', 'size']) || !isDigest(object.sha256) ||
          !isSize(object.size, NATIVE_S3_OBJECT_LIMIT) || object.size === 0) throw badManifest();
      size += object.size;
      return Object.freeze({ sha256: object.sha256, size: object.size });
    });
    if (size !== file.size || (size === 0 && file.sha256 !== EMPTY_DIGEST)) throw badManifest();
    return Object.freeze({ path: file.path, size: file.size, sha256: file.sha256, objects: Object.freeze(objects) });
  });
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return Object.freeze({ version: 1, files: Object.freeze(files) });
}

// Store the receipt separately in a trusted catalog, not beside the manifest
// as the only source of truth. A digest supplied by the same object store
// cannot authenticate which recovery point the operator selected.
export function encodeS3BackupManifest(files) {
  const bytes = Buffer.from(JSON.stringify(checkedManifest({ version: 1, files })));
  if (bytes.length > MAX_MANIFEST) throw badManifest();
  return { bytes, receipt: Object.freeze({ sha256: sha256(bytes), size: bytes.length }) };
}

export function readS3BackupManifest(bytes, receipt) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_MANIFEST ||
      !isDigest(receipt?.sha256) || receipt.size !== bytes.byteLength) throw badManifest();
  const snapshot = Buffer.from(bytes);
  if (sha256(snapshot) !== receipt.sha256) throw new Error('Backup manifest failed integrity verification.');
  let decoded;
  try { decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot)); }
  catch { throw badManifest(); }
  const manifest = checkedManifest(decoded);
  if (!Buffer.from(JSON.stringify(manifest)).equals(snapshot)) throw badManifest();
  return manifest;
}

// This library returns only complete, verified bytes. It does not open a
// restore destination, follow symlinks, or overwrite any filesystem paths.
async function inspectS3BackupFile(manifestBytes, manifestReceipt, path, readObject, collect, temporaryHandle) {
  const manifest = readS3BackupManifest(manifestBytes, manifestReceipt);
  s3BackupPathComponents(path);
  const file = manifest.files.find(entry => entry.path === path);
  if (!file) throw new Error('This file is not in the selected backup.');
  if (collect && file.size > S3_MANIFEST_FILE_LIMIT) {
    throw new Error('Files over 32 MiB must be recovered into private staging.');
  }
  const bytes = collect ? Buffer.alloc(file.size) : null;
  const whole = createHash('sha256');
  let offset = 0;
  for (const receipt of file.objects) {
    const candidate = await readObject(receipt);
    if (!(candidate instanceof Uint8Array) || candidate.byteLength !== receipt.size) {
      throw new Error('A backup object failed integrity verification.');
    }
    const chunk = Buffer.from(candidate);
    if (sha256(chunk) !== receipt.sha256) throw new Error('A backup object failed integrity verification.');
    whole.update(chunk);
    if (bytes) bytes.set(chunk, offset);
    if (temporaryHandle) await temporaryHandle.writeFile(chunk);
    offset += chunk.length;
  }
  if (offset !== file.size || whole.digest('hex') !== file.sha256) throw new Error('The restored file failed integrity verification.');
  return bytes ?? { size: file.size };
}

export function reconstructS3BackupFile(manifestBytes, manifestReceipt, path, readObject) {
  return inspectS3BackupFile(manifestBytes, manifestReceipt, path, readObject, true);
}

// Read and discard each verified chunk. No assembled file stays in memory.
export function verifyS3BackupFile(manifestBytes, manifestReceipt, path, readObject) {
  return inspectS3BackupFile(manifestBytes, manifestReceipt, path, readObject, false);
}

// Only pass an exclusive private temporary file. Earlier verified chunks
// may be written before a later chunk or the final digest fails.
export function writeS3BackupFileToTemporaryHandle(manifestBytes, manifestReceipt, path, readObject, handle) {
  return inspectS3BackupFile(manifestBytes, manifestReceipt, path, readObject, false, handle);
}
