import { openExportedS3RecoveryIndex } from '../src/s3-backup-catalog.mjs';

const [exportRoot, name, expectedSha256, ...extra] = process.argv.slice(2);
if (!expectedSha256 || extra.length) {
  process.stderr.write('Usage: check-s3-recovery-index.mjs PRIVATE_EXPORT_DIR FILENAME TRUSTED_SHA256\n');
  process.exitCode = 1;
} else {
  try {
    const { count, exportedAt } = await openExportedS3RecoveryIndex({ exportRoot, name, expectedSha256 });
    process.stdout.write(JSON.stringify({ state: 'index-verified', count, exportedAt }) + '\n');
  } catch {
    process.stderr.write('Could not verify the recovery index. Check file access, integrity, and the separately saved digest.\n');
    process.exitCode = 1;
  }
}
