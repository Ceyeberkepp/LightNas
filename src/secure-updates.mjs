import { createPublicKey, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { arch, platform } from 'node:process';

const MAX_MANIFEST_BYTES = 65536;
const VALID_TIERS = new Set(['community', 'premium', 'enterprise']);
const VALID_CHANNELS = new Set(['stable', 'beta']);
const RELEASE_VERSION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/**
 * Never compare signed release versions using rounded or infinite JS numbers.
 * Precision loss can make distinct versions compare equal or out of order.
 */
export function parseReleaseVersion(value) {
  if (typeof value !== 'string' || !RELEASE_VERSION_PATTERN.test(value)) {
    throw new Error('Invalid release version.');
  }
  const parts = value.split('.').map(Number);
  if (!parts.every(Number.isSafeInteger)) {
    throw new Error('Release version component exceeds safe integer range.');
  }
  return parts;
}

function configError(message) {
  return { updateAvailable: false, updateEnabled: false, checkStatus: 'not_configured', message };
}

/**
 * Read the *decoded* HTTP response with a hard byte cap. Response.text()
 * buffers the entire payload before a size check and permits a compromised
 * update endpoint to exhaust the appliance's memory.
 */
export async function readBoundedManifest(response) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    throw new Error('Manifest response body is unavailable.');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error('Invalid manifest response chunk.');
      total += value.byteLength;
      if (total > MAX_MANIFEST_BYTES) throw new Error('Manifest exceeds size limit.');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } catch (error) {
    // Stop downloading after a limit violation or broken stream.
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function checkSignedUpdates({ currentVersion, edition = 'community', channel = 'stable' }) {
  const endpoint = String(process.env.LIGHTNAS_UPDATE_MANIFEST_URL || '').trim();
  const keyPath = String(process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE || '').trim();
  if (!endpoint || !keyPath) return configError('Signed HTTPS update repository is not configured.');
  let url;
  try { url = new URL(endpoint); } catch { return configError('Invalid update repository URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.hostname) {
    return configError('Update repository must use an HTTPS URL without credentials or query parameters.');
  }
  const tier = VALID_TIERS.has(edition) ? edition : 'community';
  const selectedChannel = VALID_CHANNELS.has(channel) ? channel : 'stable';
  const requestUrl = new URL(url);
  requestUrl.searchParams.set('tier', tier);
  requestUrl.searchParams.set('channel', selectedChannel);
  requestUrl.searchParams.set('arch', arch);
  requestUrl.searchParams.set('platform', platform);
  let response;
  try {
    response = await fetch(requestUrl, { redirect: 'error', signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const body = await readBoundedManifest(response);
    const envelope = JSON.parse(body);
    if (!envelope || !envelope.payload || typeof envelope.signature !== 'string') throw new Error('Missing signed manifest.');
    const pem = await readFile(keyPath, 'utf8');
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Update signing key must be Ed25519.');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.signature)) throw new Error('Invalid signature encoding.');
    const signature = Buffer.from(envelope.signature, 'base64');
    if (signature.length !== 64 || !verify(null, Buffer.from(JSON.stringify(envelope.payload)), key, signature)) throw new Error('Manifest signature invalid.');
    const p = envelope.payload;
    if (p.product !== 'lightnas-nas' || p.tier !== tier || p.channel !== selectedChannel || p.arch !== arch || p.platform !== platform) throw new Error('Manifest does not match device or edition.');
    if (!Number.isFinite(Date.parse(p.expiresAt)) || Date.parse(p.expiresAt) <= Date.now()) throw new Error('Update metadata expired.');
    const a = parseReleaseVersion(p.version);
    // Older check-only feeds did not include package metadata. When present,
    // bind the package to the already verified scope before advertising it.
    if (Object.hasOwn(p, 'artifact')) {
      const artifact = p.artifact;
      if (typeof artifact?.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
          !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1) {
        throw new Error('Invalid signed package digest or byte count.');
      }
      const path = [tier, selectedChannel, platform, arch, p.version,
        'lightnas-' + artifact.sha256 + '.tar.gz'].join('/');
      if (artifact.path !== path) throw new Error('Signed package path does not match the release scope.');
    }
    let b;
    try { b = parseReleaseVersion(currentVersion); }
    catch { throw new Error('Installed version cannot be compared safely.'); }
    const newer = a.findIndex((v, i) => v !== b[i]);
    const available = newer >= 0 && a[newer] > b[newer];
    return {
      checkStatus: 'verified', version: currentVersion, latestVersion: p.version,
      updateAvailable: available, updateEnabled: false,
      message: available
        ? 'Signed update available. Installation is locked until the verified package staging and rollback service is ready.'
        : 'No newer signed NAS release available.',
      repository: url.origin, channel: selectedChannel, tier, metadataExpiresAt: p.expiresAt,
    };
  } catch (error) {
    return { updateAvailable: false, updateEnabled: false, checkStatus: 'error',
      message: 'Secure update verification failed: ' + error.message };
  }
}
