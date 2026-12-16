import { createHash, createPublicKey, verify } from 'node:crypto';
import { chmod, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { arch, platform } from 'node:process';
import { parseReleaseVersion, readBoundedManifest } from './secure-updates.mjs';

const MAX_SOURCE_PACKAGE = 512 * 1024 * 1024;
const MANIFEST_ROUTE = '/api/v1/updates/manifest';

function releaseOrigin() {
  const endpoint = new URL(String(process.env.LIGHTNAS_UPDATE_MANIFEST_URL || ''));
  if (endpoint.protocol !== 'https:' || !endpoint.hostname || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname !== MANIFEST_ROUTE) {
    throw new Error('Control Center package staging requires a configured HTTPS manifest endpoint.');
  }
  return endpoint.origin;
}

async function fetchPackageMetadata({ origin, tier, version }) {
  const url = new URL(MANIFEST_ROUTE, origin);
  url.search = new URLSearchParams({ tier, channel: 'stable', arch, platform });
  const result = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Accept: 'application/json' },
  });
  if (!result.ok) {
    await result.body?.cancel().catch(() => {});
    throw new Error('Control Center manifest request failed.');
  }
  const { payload, signature } = JSON.parse(await readBoundedManifest(result));
  const pem = await readFile(process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE, 'utf8');
  if (!pem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('Expected the pinned public update key.');
  const key = createPublicKey(pem);
  const sig = typeof signature === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(signature)
    ? Buffer.from(signature, 'base64') : Buffer.alloc(0);
  if (!payload || key.asymmetricKeyType !== 'ed25519' || sig.length !== 64 ||
      !verify(null, Buffer.from(JSON.stringify(payload)), key, sig)) {
    throw new Error('Control Center manifest signature invalid.');
  }
  if (payload.product !== 'lightnas-nas' || payload.tier !== tier || payload.channel !== 'stable' ||
      payload.arch !== arch || payload.platform !== platform || payload.version !== version) {
    throw new Error('Control Center manifest does not match the requested release.');
  }
  const expires = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expires) || expires <= Date.now()) throw new Error('Control Center manifest expired.');
  const { sha256, size } = payload;
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
      !Number.isSafeInteger(size) || size <= 0 || size > MAX_SOURCE_PACKAGE) {
    throw new Error('Invalid Control Center package digest or size.');
  }
  const packageUrl = new URL('/api/v1/updates/packages/' + tier + '/' + sha256, origin).href;
  if (payload.url !== packageUrl) throw new Error('Control Center package URL does not match the pinned release scope.');
  return { packageUrl, sha256, size, expires };
}

async function receivePackage({ metadata, receipt, path }) {
  const headers = { Accept: 'application/octet-stream' };
  if (receipt) headers.Authorization = 'Bearer ' + receipt;
  const response = await fetch(metadata.packageUrl, {
    headers, redirect: 'error', signal: AbortSignal.timeout(120000),
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Control Center package request failed.');
  }
  const reader = response.body.getReader();
  const digest = createHash('sha256');
  let downloaded = 0;
  let file;
  try {
    file = await open(path, 'wx', 0o600);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      downloaded += value.byteLength;
      if (downloaded > metadata.size) throw new Error('Control Center download exceeded signed size.');
      digest.update(value);
      for (let offset = 0; offset < value.byteLength;) {
        const { bytesWritten } = await file.write(value, offset, value.byteLength - offset);
        if (bytesWritten <= 0) throw new Error('Control Center package could not be staged.');
        offset += bytesWritten;
      }
    }
    if (downloaded !== metadata.size || digest.digest('hex') !== metadata.sha256) {
      throw new Error('Control Center download did not match signed size and digest.');
    }
    await file.sync();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
    await file?.close();
  }
}

/**
 * Internal-only preparation for the signed update service. No API route, archive
 * extraction, service restart, or update activation. The caller must get tier
 * and any Enterprise receipt from trusted appliance state; it must not accept
 * either from a request body. The verified path exists only inside consume().
 */
export async function withStagedControlCenterPackage({ tier, currentVersion, version, receipt }, consume) {
  if (typeof consume !== 'function') throw new Error('A staged package consumer is required.');
  if (tier !== 'community' && tier !== 'enterprise') throw new Error('Unknown Control Center release tier.');
  if (tier === 'community' && receipt !== undefined) throw new Error('Community staging must not send a receipt.');
  if (tier === 'enterprise' && (typeof receipt !== 'string' || !/^[!-~]{1,8192}$/.test(receipt))) {
    throw new Error('Enterprise staging requires an appliance receipt.');
  }
  const current = parseReleaseVersion(currentVersion);
  const requested = parseReleaseVersion(version);
  const firstDifference = requested.findIndex((value, i) => value !== current[i]);
  if (firstDifference < 0 || requested[firstDifference] < current[firstDifference]) {
    throw new Error('Only a newer signed Control Center version can be staged.');
  }
  const metadata = await fetchPackageMetadata({ origin: releaseOrigin(), tier, version });
  const stage = await mkdtemp(join(tmpdir(), 'lightnas-signed-package-'));
  try {
    await chmod(stage, 0o700);
    const path = join(stage, 'release.tar.gz');
    await receivePackage({ metadata, receipt, path });
    if (metadata.expires <= Date.now()) throw new Error('Control Center manifest expired during staging.');
    return await consume(Object.freeze({ path, version, tier, sha256: metadata.sha256, size: metadata.size }));
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
