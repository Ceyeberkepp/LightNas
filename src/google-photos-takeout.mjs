import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { chmod, copyFile, lstat, mkdir, mkdtemp, open, opendir, realpath, link, rm } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const extensions = new Set('.jpg .jpeg .png .webp .gif .heic .heif .avif .tif .tiff .dng .mp4 .m4v .mov .avi .webm .mkv .3gp'.split(' '));
const beneath = (root, target) => {
  const name = relative(root, target);
  return name && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
};

async function checkedDirectory(path) {
  if (!isAbsolute(path) || resolve(path) !== await realpath(path) || !(await lstat(path)).isDirectory()) {
    throw new Error('Select an existing directory without symlinks.');
  }
  return resolve(path);
}

async function hash(path, signal) {
  signal?.throwIfAborted();
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await fd.stat()).isFile()) throw new Error('Expected a regular media file.');
    const sum = createHash('sha256');
    for await (const data of fd.createReadStream({autoClose:false,signal})) sum.update(data);
    return sum.digest('hex');
  } finally { await fd.close(); }
}

// For a server worker, after owner approval. Use an isolated, immutable,
// already-extracted Takeout/Google Photos tree and an approved private pool.
// This function does not unpack archives or accept arbitrary paths from a request.
export async function importGooglePhotosTakeout({ source, approvedPool, destination, signal, onProgress }) {
  signal?.throwIfAborted();
  const input = await checkedDirectory(source);
  const pool = await checkedDirectory(approvedPool);
  const target = await checkedDirectory(destination);
  if (!beneath(pool, target) || input === target || beneath(input, target) || beneath(target, input)) {
    throw new Error('Use separate staging and an import folder below the approved pool.');
  }
  const counts = { copied:0, unchanged:0, conflicts:0, skipped:0 };
  async function walk(dir, depth) {
    signal?.throwIfAborted();
    if (depth > 32) throw new Error('Takeout folder nesting exceeds the import limit.');
    for await (const entry of await opendir(dir)) {
      signal?.throwIfAborted();
      const from = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(await checkedDirectory(from), depth + 1);
        continue;
      }
      if (!entry.isFile() || !extensions.has(extname(entry.name).toLowerCase())) {
        counts.skipped++;
        onProgress?.({...counts});
        continue;
      }
      let parent = target;
      const folders = relative(input, dir).split(sep).filter(Boolean);
      for (const folder of folders) {
        const next = join(parent, folder);
        await mkdir(next, { mode:0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
        parent = await checkedDirectory(next);
      }
      const to = join(parent, entry.name);
      const staged = await mkdtemp(join(dirname(to), '.ln-import-'));
      try {
        const tempFile = join(staged, 'media');
        if (!(await lstat(from)).isFile()) throw new Error('Source no longer contains a regular media file.');
        await copyFile(from, tempFile, constants.COPYFILE_EXCL);
        signal?.throwIfAborted();
        await chmod(tempFile, 0o600);
        const sourceHash = await hash(from, signal);
        if (await hash(tempFile, signal) !== sourceHash) throw new Error('The copied media did not match the source.');
        signal?.throwIfAborted();
        try {
          await link(tempFile, to);
          counts.copied++;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          if ((await lstat(to)).isFile() && await hash(to, signal) === sourceHash) counts.unchanged++;
          else counts.conflicts++;
        }
      } finally { await rm(staged, {recursive:true, force:true}); }
      onProgress?.({...counts});
    }
  }
  await walk(input, 0);
  return counts;
}
