import { createHash } from 'node:crypto';
import { agentEndpoint, sendAgentReport } from './control-center-agent.mjs';

const knownServices = new Set(['management', 'host-agent', 'containers', 'virtualization', 'apps', 'storage']);

export function enterpriseHealthSnapshot(agentVersion, sample) {
  if (typeof agentVersion !== 'string' || !/^[a-zA-Z0-9._+-]{1,64}$/.test(agentVersion)) {
    throw new Error('Expected an agent version.');
  }
  const snapshot = { agent_version: agentVersion };
  const count = sample?.hardware?.physicalSockets;
  if (sample?.hardware?.environment === 'bare-metal-reported' &&
      Number.isInteger(count) && count >= 1 && count <= 10000) snapshot.physical_sockets = count;
  const checks = sample?.health?.checks;
  if (Array.isArray(checks)) {
    const services = new Map();
    for (const check of checks) {
      if (!knownServices.has(check?.id) || services.has(check.id)) continue;
      const status = check.status === 'healthy' ? 'healthy'
        : check.status === 'needs-attention' ? 'warning' : 'unknown';
      services.set(check.id, { name:check.id, status });
    }
    if (services.size) snapshot.services = [...services.values()];
  }
  return snapshot;
}

function allowed(enrollment) {
  return enrollment?.reportingEnabled === true && enrollment?.verified === true &&
    enrollment.edition === 'enterprise' && enrollment.enterpriseUseAllowed === true &&
    typeof enrollment.trustedLicenseUrl === 'string' && !!agentEndpoint(enrollment.trustedLicenseUrl) &&
    typeof enrollment.instanceId === 'string' && !!enrollment.instanceId &&
    typeof enrollment.credential === 'string' && !!enrollment.credential &&
    Number.isFinite(Date.parse(enrollment.expiresAt)) && Date.parse(enrollment.expiresAt) > Date.now();
}

function fingerprint(enrollment) {
  return createHash('sha256').update(JSON.stringify([
    enrollment.instanceId, enrollment.trustedLicenseUrl, enrollment.credential,
  ])).digest('hex');
}

/**
 * Reporter lifecycle, not automatically registered with the app yet.
 * getEnrollment must derive opt-in, instance and receipt from trusted local
 * appliance state, never from browser input. collect returns local health only.
 * send remains the existing pinned HTTPS transport.
 */
export function createControlCenterReporter({
  getEnrollment, collect, agentVersion, send = sendAgentReport,
  intervalMs = 60_000, timers = { setInterval, clearInterval },
}) {
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 60_000 || intervalMs > 900_000) {
    throw new Error('Expected a heartbeat interval from 60 seconds to 15 minutes.');
  }
  enterpriseHealthSnapshot(agentVersion);
  let timer = null, epoch = 0, pending = null, denied = null, stopped = false;

  async function report(epochAtStart) {
    const before = await getEnrollment();
    if (!allowed(before) || epoch !== epochAtStart) return { state:'dormant' };
    const token = fingerprint(before);
    if (denied === token) return { state:'denied' };
    // Do not collect diagnostic data when opted out or with a rejected receipt.
    const snapshot = enterpriseHealthSnapshot(agentVersion, await collect());
    const current = await getEnrollment();
    if (epoch !== epochAtStart || !allowed(current) ||
        before.instanceId !== current.instanceId || fingerprint(current) !== token ||
        before.trustedLicenseUrl !== current.trustedLicenseUrl) return { state:'dormant' };
    const result = await send({
      snapshot, credential:current.credential,
      trustedLicenseUrl:current.trustedLicenseUrl, proofHeaders:current.proofHeaders,
    });
    if (result.status === 401 || result.status === 403) {
      if (epoch === epochAtStart) denied = token;
      return { state:'denied' };
    }
    if (result.sent === true) {
      if (epoch === epochAtStart) denied = null;
      return { state:'reported' };
    }
    return { state:'unavailable' };
  }

  function tick() {
    if (stopped) return Promise.resolve({ state:'dormant' });
    if (!pending) pending = report(epoch).catch(() => ({ state:'unavailable' })).finally(() => { pending = null; });
    return pending;
  }
  return {
    tick,
    start() {
      if (timer !== null) return;
      stopped = false;
      timer = timers.setInterval(() => { void tick(); }, intervalMs);
      timer.unref?.();
      void tick();
    },
    stop() {
      stopped = true;
      epoch += 1;
      if (timer !== null) timers.clearInterval(timer);
      timer = null;
    },
  };
}
