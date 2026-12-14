import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { assertPrivateBackupRoot } from './s3-backup-local-state.mjs';
import { createS3BackupCatalog } from './s3-backup-catalog.mjs';
import { createS3FileBackupJob } from './s3-backup-file-job.mjs';
import { createS3BackupSource, S3_SPOOL_CAPACITY } from './s3-backup-source.mjs';

const TTL_MS = 120_000;
const MAX_PREVIEWS = 64;
const exact = (input, fields) => input && typeof input === 'object' && !Array.isArray(input) &&
  Object.keys(input).length === fields.length && fields.every(field => Object.hasOwn(input, field));
const reply = (status, body) => ({ status, body });
const unavailable = status => reply(status, { error: 'This native S3 backup approval is unavailable. Review the file again.' });

// Instantiated only from trusted host configuration. The route passes the
// authenticated server-side session object, never a session ID from a request.
export function createS3BackupApproval({ source, job, destination, now = Date.now, verifyRoots = () => {}, verifyCatalog = () => {} }) {
  const requests = new Map();
  const target = Object.freeze({ ...destination });
  let running = false;
  const sweep = timestamp => {
    for (const [id, entry] of requests) if (entry.expiresAt <= timestamp) requests.delete(id);
  };
  async function recovery(session, action, input) {
    if (!session || typeof session !== 'object') return unavailable(403);
    const fields = action === 'list' ? [] : action === 'details' ? ['id'] : ['id', 'path'];
    if (!exact(input, fields) || (action !== 'list' && (typeof input.id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.id))) ||
        (['download', 'verify'].includes(action) && typeof input.path !== 'string')) {
      return reply(400, { error: 'Choose a recovery point and a file from its manifest.' });
    }
    if (running) return reply(409, { error: 'Another native S3 operation is still running.' });
    running = true;
    try {
      verifyCatalog();
      if (action === 'list') return reply(200, { recoveryPoints: await job.listRecoveryPoints() });
      if (action === 'details') return reply(200, await job.describeRecoveryPoint(input.id));
      if (action === 'verify') return reply(200, await job.verifyFile({ id: input.id, path: input.path }));
      return { status: 200, bytes: await job.restore({ id: input.id, path: input.path }), name: input.path.split('/').at(-1) };
    } catch (error) {
      if (error?.code === 'S3_TRANSFER_TIMEOUT') return reply(504, { error: 'The S3 recovery check reached its transfer time limit.' });
      return reply(422, { error: 'The recovery point or requested file could not be verified for this destination.' });
    } finally {
      running = false;
    }
  }
  return Object.freeze({
    fileJobsEnabled: !!source,
    list: (session, input) => recovery(session, 'list', input),
    details: (session, input) => recovery(session, 'details', input),
    download: (session, input) => recovery(session, 'download', input),
    verify: (session, input) => recovery(session, 'verify', input),
    async preview(session, input) {
      if (!session || typeof session !== 'object') return unavailable(403);
      if (!source) return unavailable(409);
      if (!exact(input, ['path']) || typeof input.path !== 'string') return unavailable(400);
      sweep(now());
      if (requests.size >= MAX_PREVIEWS) return unavailable(429);
      let review;
      try { verifyRoots(); review = await source.preview(input.path); }
      catch { return reply(422, { error: 'The source file is unavailable or outside the approved file policy.' }); }
      const timestamp = now();
      sweep(timestamp);
      if (requests.size >= MAX_PREVIEWS) return unavailable(429);
      const approvalId = randomUUID();
      const expiresAt = timestamp + TTL_MS;
      requests.set(approvalId, { session, review, expiresAt });
      return reply(200, { approvalId, expiresAt: new Date(expiresAt).toISOString(),
        operation: 'native-s3.backup-file', path: review.path, size: review.size, destination: target });
    },
    async execute(session, input) {
      if (!session || typeof session !== 'object') return unavailable(403);
      if (!source) return unavailable(409);
      if (!exact(input, ['approvalId', 'confirmed']) || typeof input.approvalId !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(input.approvalId) || input.confirmed !== true) return unavailable(400);
      sweep(now());
      const entry = requests.get(input.approvalId);
      if (!entry || entry.session !== session) return unavailable(409);
      if (running) return reply(409, { error: 'Another native S3 backup is still running.' });
      // Consume before the first await: concurrent submits and retries cannot
      // replay this approval, even if the operation fails.
      requests.delete(input.approvalId);
      running = true;
      try {
        verifyRoots();
        const point = await source.backupReviewed(job, entry.review);
        return reply(201, { recoveryPointId: point.id, createdAt: point.createdAt });
      } catch (error) {
        if (error?.code === 'S3_TRANSFER_TIMEOUT') return reply(504, { error: 'The S3 backup reached its transfer time limit. Review the file again before retrying.' });
        if (error?.code === S3_SPOOL_CAPACITY || ['ENOSPC', 'EDQUOT'].includes(error?.code)) {
          return reply(507, { error: 'Backup staging space is insufficient or could not be checked. Check free space on the catalog filesystem and review the file again.' });
        }
        return reply(422, { error: 'Backup did not complete. Confirm the file still matches the review and check the destination.' });
      } finally {
        running = false;
      }
    },
  });
}

const overlaps = (a,b) => a===b || a.startsWith(b+'/') || b.startsWith(a+'/');
function pinLocalRoot(path) {
  assertPrivateBackupRoot(path);
  const original = lstatSync(path, { bigint:true });
  if (!original.isDirectory() || realpathSync(path)!==path) {
    throw new TypeError('Native S3 requires a canonical local directory.');
  }
  return () => {
    const current = lstatSync(path,{ bigint:true });
    if (!current.isDirectory() || current.dev!==original.dev || current.ino!==original.ino || realpathSync(path)!==path) {
      throw new TypeError('Native S3 directory no longer matches its configured location.');
    }
    return current;
  };
}

export function createHostS3BackupApproval({ env = process.env, fetchImpl, now } = {}) {
  const enableFileJobs = env.LIGHTNAS_S3_BACKUP_ENABLE_FILE_JOBS === '1';
  const enableRecovery = env.LIGHTNAS_S3_BACKUP_ENABLE_RECOVERY === '1';
  if (!enableFileJobs && !enableRecovery) return null;
  const sourceRoot = env.LIGHTNAS_S3_BACKUP_SOURCE_ROOT;
  const catalogRoot = env.LIGHTNAS_S3_BACKUP_CATALOG_ROOT;
  const configuredEndpoint = env.LIGHTNAS_S3_BACKUP_ENDPOINT;
  const destination = { region: env.LIGHTNAS_S3_BACKUP_REGION, bucket: env.LIGHTNAS_S3_BACKUP_BUCKET,
    prefix: env.LIGHTNAS_S3_BACKUP_PREFIX, ownerAccountId: env.LIGHTNAS_S3_BACKUP_OWNER };
  const credentials = { accessKeyId: env.LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID,
    secretAccessKey: env.LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY, sessionToken: env.LIGHTNAS_S3_BACKUP_SESSION_TOKEN };
  if (!catalogRoot || !credentials.accessKeyId || !credentials.secretAccessKey ||
      (enableFileJobs && (!sourceRoot || overlaps(sourceRoot,catalogRoot)))) return null;
  try {
    const catalogIdentity = pinLocalRoot(catalogRoot);
    const sourceIdentity = enableFileJobs ? pinLocalRoot(sourceRoot) : null;
    const verifyCatalog = () => {
      const current = catalogIdentity();
      if (current.uid!==BigInt(process.getuid()) || (current.mode & 0o077n)!==0n) {
        throw new TypeError('Use a service-owned private recovery catalog.');
      }
      return current;
    };
    const verifyRoots = () => {
      const catalogStat = verifyCatalog();
      const sourceStat = sourceIdentity?.();
      if (sourceStat && sourceStat.dev===catalogStat.dev && sourceStat.ino===catalogStat.ino) {
        throw new TypeError('Use separate source and catalog directories.');
      }
    };
    verifyRoots();
    const catalog = createS3BackupCatalog(catalogRoot);
    const largeFiles = env.LIGHTNAS_S3_BACKUP_LARGE_FILES === '1';
    const source = enableFileJobs ? createS3BackupSource(sourceRoot, { spoolRoot: catalogRoot, largeFiles }) : null;
    const job = createS3FileBackupJob({ catalog, destination, credentials, configuredEndpoint, fetchImpl, largeFiles });
    const endpoint = configuredEndpoint === undefined ? `https://s3.${destination.region}.amazonaws.com` : new URL(configuredEndpoint).origin;
    return createS3BackupApproval({ source, job, now, verifyRoots, verifyCatalog,
      destination: { endpoint, bucket: destination.bucket, prefix: destination.prefix, region: destination.region } });
  } catch {
    return null;
  }
}
