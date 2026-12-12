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

// Each status uses the same inventory denominator. An unknown inventory
// cannot produce a percentage, even if the other workload count is known.
export function workloadStatusRing(vm, container, inventoryTotal) {
  const known = n => Number.isSafeInteger(n) && n >= 0;
  const count = n => known(n) ? n : null;
  vm = count(vm);
  container = count(container);
  const hasScale = known(inventoryTotal) && inventoryTotal > 0 &&
    vm !== null && container !== null && vm + container <= inventoryTotal;
  return {vm, container, total:vm === null || container === null ? null : vm + container,
    vmPct:hasScale ? 100 * vm / inventoryTotal : 0,
    containerPct:hasScale ? 100 * container / inventoryTotal : 0};
}
