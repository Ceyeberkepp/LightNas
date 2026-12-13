import { createHash, createHmac } from 'node:crypto';

const EMPTY_SHA256 = createHash('sha256').update('').digest('hex');
const validRegion = value => typeof value === 'string' && /^(?:af|ap|ca|eu|il|me|mx|sa|us)(?:-[a-z]{2,16})-[1-9][0-9]?$/.test(value);
const compatibleRegion = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(value);
const bucketPattern = /^(?!xn--|sthree-|amzn-s3-demo-)(?!.*\.\.)(?!\d+\.\d+\.\d+\.\d+$)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const reservedSuffix = /(?:-s3alias|--ol-s3|\.mrap|--x-s3|--table-s3)$/;

function configuredOrigin(value) {
  if (value === undefined) return null;
  const error = () => new TypeError('The configured S3 service must be a bare HTTPS origin.');
  if (typeof value !== 'string' || !/^https:\/\/[^/?#@\\\s]+\/?$/.test(value)) throw error();
  let url;
  try { url = new URL(value); } catch { throw error(); }
  if (!url.hostname || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw error();
  return url;
}

export function normalizeS3BackupDestination(input, { configuredEndpoint } = {}) {
  const endpoint = configuredOrigin(configuredEndpoint);
  if (!input || !(endpoint ? compatibleRegion : validRegion)(input.region)) {
    throw new TypeError(endpoint ? 'Specify a valid S3 signing region.' : 'Specify a commercial AWS S3 region.');
  }
  const { region, bucket, ownerAccountId, prefix } = input;
  if (typeof bucket !== 'string' || !bucketPattern.test(bucket) || reservedSuffix.test(bucket)) {
    throw new TypeError('Specify an S3 general-purpose bucket name.');
  }
  if (endpoint ? ownerAccountId !== undefined : typeof ownerAccountId !== 'string' || !/^\d{12}$/.test(ownerAccountId)) {
    throw new TypeError(endpoint ? 'AWS account owner checks are unavailable for this S3 endpoint.' : 'Specify the expected 12-digit AWS bucket owner.');
  }
  // LightNAS reserves a non-empty prefix. Do not silently rewrite keys or allow
  // empty, dot or traversal components that different tools might normalize.
  if (typeof prefix !== 'string' || prefix.length > 768 ||
      !prefix.split('/').every(part => /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/.test(part))) {
    throw new TypeError('Specify a non-empty backup prefix with safe path segments and no trailing slash.');
  }
  return Object.freeze({ region, bucket, ...(endpoint ? {} : { ownerAccountId }), prefix });
}

function signedHead(destination, credentials, now, endpoint) {
  const { region, bucket, ownerAccountId } = destination;
  const { accessKeyId, secretAccessKey, sessionToken } = credentials ?? {};
  const accessPattern = endpoint ? /^[A-Za-z0-9_-]{3,128}$/ : /^[A-Z0-9]{16,128}$/;
  const secretPattern = endpoint ? /^[!-~]{8,256}$/ : /^[A-Za-z0-9/+=]{40}$/;
  if (typeof accessKeyId !== 'string' || !accessPattern.test(accessKeyId) ||
      typeof secretAccessKey !== 'string' || !secretPattern.test(secretAccessKey) ||
      (sessionToken !== undefined && (typeof sessionToken !== 'string' || !/^[!-~]{1,8192}$/.test(sessionToken)))) {
    throw new TypeError('Valid AWS signing credentials are required.');
  }
  const host = endpoint?.host ?? `s3.${region}.amazonaws.com`;
  const path = `/${bucket}`;
  const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amz.slice(0, 8);
  const headers = {
    host,
    'x-amz-content-sha256': EMPTY_SHA256,
    'x-amz-date': amz,
    ...(endpoint ? {} : { 'x-amz-expected-bucket-owner': ownerAccountId }),
    ...(sessionToken === undefined ? {} : { 'x-amz-security-token': sessionToken }),
  };
  const sorted = Object.keys(headers).sort();
  const signed = sorted.join(';');
  const canonical = ['HEAD', path, '', sorted.map(name => `${name}:${headers[name]}\n`).join(''), signed, EMPTY_SHA256].join('\n');
  const scope = `${date}/${region}/s3/aws4_request`;
  const digest = createHash('sha256').update(canonical).digest('hex');
  const stringToSign = ['AWS4-HMAC-SHA256', amz, scope, digest].join('\n');
  const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
  const key = ['s3', 'aws4_request'].reduce(hmac, hmac(hmac(`AWS4${secretAccessKey}`, date), region));
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope},SignedHeaders=${signed},Signature=${hmac(key, stringToSign).toString('hex')}`;
  return { url: `https://${host}${path}`, headers };
}

// configuredEndpoint comes only from trusted host configuration, never a
// request body. Do not pass user-supplied destinations into this option.
// HeadBucket proves bucket access (and expected ownership for AWS only), not
// permission to access objects or run a backup/restore.
export async function probeS3BackupDestination(input, credentials, { configuredEndpoint, fetchImpl = fetch, now = new Date() } = {}) {
  const destination = normalizeS3BackupDestination(input, { configuredEndpoint });
  const endpoint = configuredOrigin(configuredEndpoint);
  const { url, headers } = signedHead(destination, credentials, now, endpoint);
  let response;
  try {
    response = await fetchImpl(url, { method: 'HEAD', headers, redirect: 'manual', signal: AbortSignal.timeout(8000) });
  } catch {
    return { state: 'unreachable' };
  }
  const reportedRegion = response.headers.get('x-amz-bucket-region');
  if ((endpoint ? compatibleRegion : validRegion)(reportedRegion) && reportedRegion !== destination.region) {
    return { state: 'region-mismatch', region: reportedRegion };
  }
  if (response.status === 200) return { state: 'reachable', region: destination.region };
  if ([400, 403, 404].includes(response.status)) return { state: 'access-unverified' };
  return { state: 'unexpected-response' };
}
