import { createS3BackupCatalog } from '../src/s3-backup-catalog.mjs';

const [catalogRoot, outputRoot, name, ...extra] = process.argv.slice(2);
if (!name || extra.length) {
  process.stderr.write('Usage: export-s3-recovery-index.mjs PRIVATE_CATALOG PRIVATE_EXPORT_DIR NEW_FILENAME\n');
  process.exitCode = 1;
} else {
  try {
    const result = await createS3BackupCatalog(catalogRoot).exportTo({ outputRoot, name });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch {
    process.stderr.write('Could not export the recovery index. Check both private directories, catalog integrity, and that the filename does not exist.\n');
    process.exitCode = 1;
  }
}
