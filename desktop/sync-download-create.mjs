import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { withVerifiedNasDownload } from './nas-download.mjs';
import { publishMissingFile } from './sync-create.mjs';
import { portableParts } from './sync-plan.mjs';

// Execute one planned NAS-to-desktop creation. The enrolled connection and
// private staging directory are supplied by the caller, not by the share.
export async function downloadMissingDesktopFile({ client, localRoot, stagingDirectory, row, size, signal }) {
  signal?.throwIfAborted();
  if (row?.action !== 'download') return { status:'not-scheduled' };
  if (row.local !== null) return { status:'replacement-not-supported' };
  const parts = portableParts(row.path);
  if (!parts) throw new Error('Invalid planned path.');
  if (!isAbsolute(localRoot) || !isAbsolute(stagingDirectory)) throw new Error('Use absolute local folder paths.');
  const root = await realpath(localRoot);
  const staging = await realpath(stagingDirectory);
  const between = relative(root,staging);
  if (root !== localRoot || staging !== stagingDirectory || !between ||
      (!isAbsolute(between) && between !== '..' && !between.startsWith('..' + sep))) {
    throw new Error('Keep private download staging outside the visible sync folder.');
  }
  return withVerifiedNasDownload({
    ...client, file:row.path, sha256:row.remote, size, stagingDirectory:staging, signal,
  }, ({path, sha256}) => publishMissingFile({ from:path, destination:root, parts, expected:sha256, signal }));
}
