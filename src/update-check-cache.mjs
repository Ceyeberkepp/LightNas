// Keep signed release discovery independent of the dashboard and installer.
// Cached results are scoped to the installed release and verified license tier.
export const UPDATE_CHECK_INTERVAL_MS = 15 * 60 * 1000;

export function createUpdateCheckCache({ check, configured, now = Date.now }) {
  let cached;
  let sequence = 0;
  const inflight = new Map();
  const keyOf = ({ currentVersion, edition, channel = 'stable' }) =>
    JSON.stringify([currentVersion, edition, channel]);
  const base = { updateAvailable: false, updateEnabled: false };
  const pending = () => ({ ...base, checkStatus: 'pending', message: 'Waiting for signed update verification.' });

  function status(context) {
    if (!configured()) return { ...base, checkStatus: 'not_configured', message: 'Signed HTTPS update repository is not configured.' };
    if (!cached || cached.key !== keyOf(context) || !Number.isFinite(cached.validUntil) || cached.validUntil <= now()) return pending();
    return { ...cached.result };
  }

  async function refresh(context) {
    if (!configured()) return status(context);
    const key = keyOf(context);
    if (inflight.has(key)) return inflight.get(key);
    const started = ++sequence;
    const task = Promise.resolve().then(() => check(context)).catch(() => ({
      ...base, checkStatus: 'error', message: 'Signed update check could not complete.',
    })).then(result => {
      const finished = now();
      const expires = result.checkStatus === 'verified' ? Date.parse(result.metadataExpiresAt) : Infinity;
      const validUntil = Math.min(finished + UPDATE_CHECK_INTERVAL_MS, expires);
      const value = { ...result, checkedAt: new Date(finished).toISOString(), updateEnabled: false };
      // A late response from an older tier must not replace a newer check.
      if (!cached || cached.started <= started) cached = { key, started, validUntil, result: value };
      return Number.isNaN(validUntil) || validUntil <= finished ? pending() : { ...value };
    }).finally(() => inflight.delete(key));
    inflight.set(key, task);
    return task;
  }

  return { status, refresh };
}
