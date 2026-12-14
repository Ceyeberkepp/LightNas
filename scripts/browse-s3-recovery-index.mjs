import { openExportedS3RecoveryIndex } from '../src/s3-backup-catalog.mjs';
import { describeS3PointFromExport, s3IndexRecoverySettings } from '../src/s3-backup-index-recovery.mjs';

const [exportRoot, indexName, expectedSha256, command, id, ...extra] = process.argv.slice(2);
if (!expectedSha256 || extra.length || !((command === 'list' && id === undefined) || (command === 'files' && id))) {
  process.stderr.write('Usage: browse-s3-recovery-index.mjs PRIVATE_EXPORT_DIR INDEX TRUSTED_SHA256 (list | files RECOVERY_UUID)\n');
  process.exitCode = 1;
} else {
  try {
    let result;
    if (command === 'list') {
      const catalog = await openExportedS3RecoveryIndex({ exportRoot, name: indexName, expectedSha256 });
      result = { state: 'index-verified', count: catalog.count, recoveryPoints: catalog.listSummaries() };
    } else {
      result = await describeS3PointFromExport({ exportRoot, indexName, expectedSha256, id }, s3IndexRecoverySettings());
    }
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch {
    process.stderr.write('Could not browse the S3 recovery index. Check the trusted digest, id, and configured destination.\n');
    process.exitCode = 1;
  }
}
