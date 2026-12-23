import { portableParts } from '../desktop/sync-plan.mjs';
import { scanDesktopFolder } from '../desktop/sync-scan.mjs';

const MAX_FILES = 50_000;
const MAX_PATH_UNITS = 4_000_000;
const SHA256 = /^[a-f0-9]{64}$/;

function validIdentity(value) {
  return typeof value === 'string' && value.length <= 512 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value);
}

const folderKey=path=>path.normalize('NFC').toUpperCase();
const parentOf=path=>path.slice(0,Math.max(0,path.lastIndexOf('/')));
const readablePath=path=>typeof path==='string' && path.length<=4096 &&
  !path.includes(String.fromCharCode(0)) && path.split('/').every(part=>part && part!=='.' && part!=='..');

// Scope is supplied by the future authorization layer, never a folder selected
// by a request parameter. No HTTP route or automatic scan is enabled here.
export async function buildDesktopNasInventory({ authorizedScope, signal, maxBytes = 8 * 1024 ** 3 } = {}) {
  if (!validIdentity(authorizedScope?.identity) || typeof authorizedScope?.root !== 'string') {
    throw new Error('Select an authorized sync scope before producing an inventory.');
  }
  const snapshot = await scanDesktopFolder(authorizedScope.root,{signal,maxEntries:MAX_FILES,maxBytes});
  const files = [...snapshot.files].map(([path,sha256]) => ({path,sha256,size:snapshot.sizes.get(path)}));
  const document = {version:1,complete:true,identity:authorizedScope.identity,files,directories:[...snapshot.directories]};
  readDesktopNasInventory(document,authorizedScope.identity);
  return document;
}

// Check a decoded response before treating absent paths as absent files.
// Transport must impose an HTTP body limit before decoding JSON.
export function readDesktopNasInventory(document, expectedIdentity) {
  if (!validIdentity(expectedIdentity) || document?.version !== 1 || document.complete !== true ||
      document.identity !== expectedIdentity || !Array.isArray(document.files) || document.files.length > MAX_FILES) {
    throw new Error('Invalid, incomplete, or unexpected NAS file inventory.');
  }
  const files = new Map(), sizes = new Map();
  let pathUnits = 0;
  for (const row of document.files) {
    const { path,sha256,size } = row || {};
    pathUnits += typeof path === 'string' ? path.length : 0;
    if (typeof path !== 'string' || path.length > 4096 || pathUnits > MAX_PATH_UNITS ||
        path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..') ||
        files.has(path) || typeof sha256 !== 'string' || !SHA256.test(sha256) ||
        !Number.isSafeInteger(size) || size < 0) {
      throw new Error('NAS inventory contains unsupported or duplicate entries.');
    }
    files.set(path,sha256);
    sizes.set(path,size);
  }
  // Older complete file inventories may omit folders. The client must
  // not mistake an omitted directory list for proof a write target exists.
  if (!Object.hasOwn(document,'directories')) return {complete:true,files,sizes};
  if (!Array.isArray(document.directories) || document.directories.length+files.size>MAX_FILES) {
    throw new Error('Invalid NAS directory inventory.');
  }
  const directories=new Set(), aliases=new Map();
  for (const name of files.keys()) aliases.set(folderKey(name),null);
  for (const path of document.directories) {
    if (!readablePath(path) || directories.has(path) || files.has(path) ||
        (pathUnits+=path.length)>MAX_PATH_UNITS) throw new Error('Invalid NAS directory inventory.');
    directories.add(path);
    const key=folderKey(path);
    aliases.set(key,aliases.has(key)?null:path);
  }
  const uploadableDirectories=new Set();
  for (const name of files.keys()) {
    if (parentOf(name) && !directories.has(parentOf(name))) throw new Error('Incomplete NAS directory inventory.');
  }
  for (const path of [...directories].sort()) {
    const parent=parentOf(path);
    if (parent && !directories.has(parent)) throw new Error('Incomplete NAS directory inventory.');
    if (portableParts(path) && aliases.get(folderKey(path))===path &&
        (!parent || uploadableDirectories.has(parent))) uploadableDirectories.add(path);
  }
  return {complete:true,files,sizes,uploadableDirectories,
    directoryNames:new Set([...directories].map(folderKey))};
}
