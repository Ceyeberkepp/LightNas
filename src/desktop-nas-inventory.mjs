import { scanDesktopFolder } from '../desktop/sync-scan.mjs';

const MAX_FILES = 50_000;
const MAX_PATH_UNITS = 4_000_000;
const SHA256 = /^[a-f0-9]{64}$/;

function validIdentity(value) {
  return typeof value === 'string' && value.length <= 512 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value);
}

// Scope is supplied by the future authorization layer, never a folder selected
// by a request parameter. No HTTP route or automatic scan is enabled here.
export async function buildDesktopNasInventory({ authorizedScope, signal, maxBytes = 8 * 1024 ** 3 } = {}) {
  if (!validIdentity(authorizedScope?.identity) || typeof authorizedScope?.root !== 'string') {
    throw new Error('Select an authorized sync scope before producing an inventory.');
  }
  const snapshot = await scanDesktopFolder(authorizedScope.root,{signal,maxEntries:MAX_FILES,maxBytes});
  const files = [...snapshot.files].map(([path,sha256]) => ({path,sha256,size:snapshot.sizes.get(path)}));
  const document = {version:1,complete:true,identity:authorizedScope.identity,files};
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
  return {complete:true,files,sizes};
}
