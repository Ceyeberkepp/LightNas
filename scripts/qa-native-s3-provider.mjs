import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createS3BackupCatalog } from '../src/s3-backup-catalog.mjs';
import { probeS3BackupDestination, putS3BackupObject } from '../src/s3-backup-destination.mjs';
import { createS3FileBackupJob } from '../src/s3-backup-file-job.mjs';
import { s3IndexRecoverySettings } from '../src/s3-backup-index-recovery.mjs';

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
    const catalog = createS3BackupCatalog(tmp);
    const bytes = Buffer.from('lightnas-provider-fixture ' + randomUUID());
    const probe = await probeS3BackupDestination(destination, credentials, settings);
    assert.equal(probe.state, 'reachable');
    assert.equal((await putS3BackupObject(destination, credentials, bytes, settings)).state, 'uploaded');
    assert.equal((await putS3BackupObject(destination, credentials, bytes, settings)).state, 'already-present');
    const job = createS3FileBackupJob({ catalog, ...settings });
    const path = 'fictional-fixture/test.txt';
    const point = await job.backup({ path, bytes });
    assert.deepEqual(await job.restore({ id: point.id, path }), bytes);
    process.stdout.write(JSON.stringify({ state: 'provider-smoke-passed', prefix: destination.prefix }) + '\n');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

try { await main(); }
catch {
  process.stderr.write('Provider smoke test failed. Check local HTTPS trust, disposable bucket settings, and conditional write/readback support.\n');
  process.exitCode = 1;
}
