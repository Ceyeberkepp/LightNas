// The dashboard summarizes appliance observations, never guest compliance.
export function dashboardComplianceSummary(report, runtimes) {
  const checks = Array.isArray(report?.checks) ? report.checks : null;
  const tally = {observed:0, gap:0, review:0};
  for (const check of checks || []) {
    if (check?.result === 'observed') tally.observed++;
    else if (check?.result === 'gap') tally.gap++;
    else tally.review++;
  }
  const total = checks?.length ?? 0;
  const observedPct = total ? 100 * tally.observed / total : 0;
  const gapEndPct = total ? 100 * (tally.observed + tally.gap) / total : 0;
  const guests = collection => Array.isArray(collection) ? collection.length : null;
  return {hasChecks:total > 0,total,tally,observedPct,gapEndPct,
    vmUnassessed:runtimes?.virtualization?.available === false ? null : guests(runtimes?.virtualization?.machineDetails),
    containerUnassessed:runtimes?.containers?.available === false ? null : guests(runtimes?.containers?.containers)};
}
