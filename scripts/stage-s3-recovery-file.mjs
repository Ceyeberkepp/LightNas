import { stageS3FileFromExport } from '../src/s3-backup-index-recovery.mjs';

const [exportRoot, indexName, expectedSha256, stagingRoot, id, path, name, ...extra] = process.argv.slice(2);
if (!name || extra.length) {
  process.stderr.write('Usage: stage-s3-recovery-file.mjs PRIVATE_EXPORT_DIR INDEX TRUSTED_SHA256 PRIVATE_STAGE ID MANIFEST_FILE NEW_FILENAME\n');
  process.exitCode = 1;
} else {
  const env = process.env;
  try {
    const result = await stageS3FileFromExport({ exportRoot, indexName, expectedSha256, stagingRoot, id, path, name }, {
      configuredEndpoint: env.LIGHTNAS_S3_BACKUP_ENDPOINT,
      destination: { bucket: env.LIGHTNAS_S3_BACKUP_BUCKET, region: env.LIGHTNAS_S3_BACKUP_REGION,
        prefix: env.LIGHTNAS_S3_BACKUP_PREFIX, ownerAccountId: env.LIGHTNAS_S3_BACKUP_OWNER },
      credentials: { accessKeyId: env.LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID, secretAccessKey: env.LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY,
        sessionToken: env.LIGHTNAS_S3_BACKUP_SESSION_TOKEN },
    });
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch {
    process.stderr.write('Could not stage the verified S3 file. Check the trusted index, destination settings, object integrity and staging filename.\n');
    process.exitCode = 1;
  }
}
