import { prepareExternalBackup } from '../src/external-backup-intake.mjs';

const [sourceId, input, outputRoot, keyPath, ...extra] = process.argv.slice(2);
if (!keyPath || extra.length) {
  process.stderr.write('Usage: prepare-external-backup.mjs SOURCE_ID FINISHED_ARTIFACT_DIR PRIVATE_OUTPUT_DIR PRODUCER_KEY_FILE\n');
  process.exitCode = 1;
} else {
  try {
    const result = await prepareExternalBackup({ sourceId, input, outputRoot, keyPath });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch {
    process.stderr.write('Could not prepare a signed backup. Check the producer key, directory access, and completed artifact files.\n');
    process.exitCode = 1;
  }
}
