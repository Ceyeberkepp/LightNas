import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { withStagedControlCenterPackage } from './control-center-package-stage.mjs';

const exec = promisify(execFile);
const prepare = fileURLToPath(new URL('../scripts/prepare-verified-nas-source.py', import.meta.url));

export async function prepareVerifiedSourceTree(artifact, directory) {
  try {
    await exec('python3', [prepare, artifact.path, directory, artifact.sha256, artifact.version],
      {timeout:30000, maxBuffer:32*1024});
  } catch {
    throw new Error('The downloaded release did not pass source package validation.');
  }
}

// Internal preparation only. A production install transaction is a separate
// consumer and must not treat this temporary tree as its active release slot.
export async function withPreparedControlCenterRelease(options, consume) {
  if (typeof consume !== 'function') throw new Error('A prepared release consumer is required.');
  return withStagedControlCenterPackage(options, async artifact => {
    const directory = await mkdtemp(join(tmpdir(), 'lightnas-prepared-source-'));
    try {
      await chmod(directory, 0o700);
      await prepareVerifiedSourceTree(artifact, directory);
      return await consume(Object.freeze({directory, version:artifact.version, tier:artifact.tier,
        sha256:artifact.sha256}));
    } finally {
      await rm(directory, {recursive:true, force:true});
    }
  });
}
