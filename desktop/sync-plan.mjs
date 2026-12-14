const sha256 = /^[a-f0-9]{64}$/;
const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?:\s*\.|$)/i;

export function portableParts(path) {
  if (typeof path !== 'string' || !path || path.length > 4096 ||
      /[\\:*?"<>|\u0000-\u001f\u007f]/.test(path)) return null;
  const parts = path.split('/');
  return parts.every(part => part && !/[. ]$/.test(part) && !reserved.test(part) &&
    Buffer.byteLength(part) <= 255) ? parts : null;
}

function observe(snapshot) {
  if (snapshot?.complete !== true || !(snapshot.files instanceof Map)) {
    throw new Error('Sync requires a complete inventory. Offline or partial listings cannot be reconciled.');
  }
  for (const hash of snapshot.files.values()) {
    if (typeof hash !== 'string' || !sha256.test(hash)) throw new Error('Sync inventories require SHA-256 content identities.');
  }
  return snapshot.files;
}

// Pure plan only. Execution must verify both hashes (including absence)
// immediately before committing each operation, and advance the baseline
// only after success. No deletions are authorized by this planner.
export function planDesktopSync({ baseline, local, remote }) {
  const b = observe(baseline), l = observe(local), r = observe(remote);
  const paths = new Set([...b.keys(), ...l.keys(), ...r.keys()]);
  const portable = new Map();
  const prefixes = new Map();
  for (const path of paths) {
    const parts = portableParts(path);
    if (!parts) continue;
    let prefix = '', key = '';
    const keys = [];
    for (const [index, part] of parts.entries()) {
      prefix += '/' + part;
      key += '/' + part.normalize('NFC').toUpperCase();
      keys.push(key);
      const entry = prefixes.get(key) ?? { spellings:new Set(), containsFile:false, containsDirectory:false };
      entry.spellings.add(prefix);
      if (index === parts.length-1) entry.containsFile = true;
      else entry.containsDirectory = true;
      prefixes.set(key, entry);
    }
    portable.set(path, keys);
  }
  const plan = [];
  for (const path of [...paths].sort()) {
    const base = b.get(path) ?? null, left = l.get(path) ?? null, right = r.get(path) ?? null;
    if (left === null && right === null) continue;
    const row = {path, baseline:base, local:left, remote:right};
    const keys = portable.get(path);
    let action;
    if (!keys) action = 'review-name';
    else if (keys.some(key => {
      const entry = prefixes.get(key);
      return entry.spellings.size > 1 || (entry.containsFile && entry.containsDirectory);
    })) action = 'review-path-collision';
    else if (left === right) action = 'in-sync';
    else if (left !== base && right !== base) action = 'preserve-conflict';
    else if (left === null && right === base || right === null && left === base) action = 'review-deletion';
    else if (right === base) action = 'upload';
    else action = 'download';
    plan.push({...row, action});
  }
  return plan;
}
