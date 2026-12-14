import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createS3BackupCatalog } from '../src/s3-backup-catalog.mjs';
import { probeS3BackupDestination, putS3BackupObject } from '../src/s3-backup-destination.mjs';
import { createS3FileBackupJob } from '../src/s3-backup-file-job.mjs';
import { s3IndexRecoverySettings, stageS3FileFromExport } from '../src/s3-backup-index-recovery.mjs';

async function main() {
  const settings = s3IndexRecoverySettings();
  // This executable is intentionally restricted to a locally configured
  // disposable store. It does not discover or contact any production bucket.
  if (process.env.LIGHTNAS_S3_PROVIDER_SMOKE !== '1' ||
      !/^https:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(settings.configuredEndpoint || '') ||
      !settings.destination.bucket?.startsWith('fixture-')) {
    throw new Error('Use an explicitly enabled loopback HTTPS provider with a disposable fixture-* bucket.');
  }
  settings.destination.prefix = 'lightnas-provider-qa/' + randomUUID();
  const { destination, credentials } = settings;
  const tmp = await mkdtemp(join(tmpdir(), 'ln-s3-provider-qa-'));
  try {
    const catalogRoot = join(tmp, 'catalog'), exportRoot = join(tmp, 'export'), stagingRoot = join(tmp, 'staging');
    for (const dir of [catalogRoot, exportRoot, stagingRoot]) await mkdir(dir, { mode: 0o700 });
    const catalog = createS3BackupCatalog(catalogRoot);
    const bytes = Buffer.from('lightnas-provider-fixture ' + randomUUID());
    const probe = await probeS3BackupDestination(destination, credentials, settings);
    assert.equal(probe.state, 'reachable');
    assert.equal((await putS3BackupObject(destination, credentials, bytes, settings)).state, 'uploaded');
    assert.equal((await putS3BackupObject(destination, credentials, bytes, settings)).state, 'already-present');
    const job = createS3FileBackupJob({ catalog, ...settings });
    const path = 'fictional-fixture/test.txt';
    const point = await job.backup({ path, bytes });
    const indexName = 'recovery-index.json', name = 'verified-output.txt';
    const { sha256: expectedSha256 } = await catalog.exportTo({ outputRoot: exportRoot, name: indexName });
    // Hide the original catalog so the test cannot fall back to live metadata.
    await rename(catalogRoot, join(tmp, 'unavailable-catalog'));
    const recovered = await stageS3FileFromExport({ exportRoot, indexName, expectedSha256, stagingRoot,
      id: point.id, path, name }, settings);
    assert.equal(recovered.state, 'file-staged-and-verified');
    assert.equal(recovered.size, bytes.length);
    assert.deepEqual(await readFile(join(stagingRoot, name)), bytes);
    process.stdout.write(JSON.stringify({ state: 'provider-smoke-passed', prefix: destination.prefix, recovery: 'staged-from-export' }) + '\n');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

try { await main(); }
catch {
  process.stderr.write('Provider smoke test failed. Check local HTTPS trust, disposable bucket settings, and conditional write/readback support.\n');
  process.exitCode = 1;
}
