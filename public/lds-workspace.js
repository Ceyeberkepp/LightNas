const html = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const statusBadge = (label,tone) => `<span class="ln-lds-badge" data-tone="${tone}">${html(label)}</span>`;

export function ldsWorkspaceMarkup(admin) {
  return `<div class="ln-lds-workspace">
    ${admin ? '<section class="panel ln-lds-cluster"><h2>Cluster setup &amp; health</h2><div id="lds-cluster" aria-live="polite">Checking cluster…</div></section>' : ''}
    <div class="ln-lds-runtime">
      ${admin ? '<section class="panel"><h2>Writable mount (experimental)</h2><div id="lds-live-mount" aria-live="polite"></div></section>' : ''}
      <section class="panel"><h2>Filesystem mount status</h2><div id="lds-status" aria-live="polite">Checking LDS mounts…</div></section>
    </div>
  </div>`;
}

export function renderLdsClusterOverview(cluster) {
  const ready=cluster.phase==='initialized';
  const peers=Array.isArray(cluster.peers)?cluster.peers:[];
  const total=peers.length;
  const reachable=peers.filter(peer=>peer.reachable===true).length;
  const required=Number.isSafeInteger(cluster.required)&&cluster.required>0&&cluster.required<=total ? cluster.required : null;
  const hasQuorum=required!==null&&reachable>=required;
  const percentage=total?Math.round(100*reachable/total):0;
  const health=!ready?'Setup required':required===null?'Quorum unknown':!hasQuorum?'No write quorum':reachable<total?'Degraded':'All replicas reachable';
  const healthTone=!ready||required===null?'neutral':!hasQuorum?'danger':reachable<total?'warning':'success';
  return `<div class="ln-lds-overview">
    <div class="ln-lds-health" data-tone="${healthTone}">
      <span class="ln-lds-kicker">Cluster connectivity</span><strong>${html(cluster.cluster||'LDS namespace')}</strong>
      <div>${statusBadge(health,healthTone)}</div>
      <p>${ready?'Namespace initialized':'Namespace not initialized'}</p>
    </div>
    <div class="ln-lds-metrics">
      <article class="ln-lds-metric ln-lds-reachability"><div><span class="ln-lds-kicker">Replicas reachable</span><strong>${reachable} / ${total}</strong></div>
        ${total?`<svg class="ln-lds-ring" viewBox="0 0 48 48" aria-hidden="true">
          <circle class="ln-lds-ring-track" cx="24" cy="24" r="19" pathLength="100"></circle>
          <circle class="ln-lds-ring-value" cx="24" cy="24" r="19" pathLength="100" stroke-dasharray="${percentage} 100" transform="rotate(-90 24 24)" data-tone="${healthTone}"></circle>
        </svg>`:''}</article>
      <article class="ln-lds-metric"><div><span class="ln-lds-kicker">Write quorum</span><strong>${required===null?'Unknown':required+' required'}</strong>
        <span class="muted">${!ready?'Initialize namespace first':required===null?'Unknown':hasQuorum?'Enough replicas reachable':'Not enough replicas reachable'}</span></div></article>
      <article class="ln-lds-metric"><div><span class="ln-lds-kicker">Metadata owner</span><strong>${ready?'Single owner':'Not initialized'}</strong>
        <span class="muted">No automatic failover</span></div></article>
    </div>
  </div>
  <div class="ln-lds-replicas"><h3>Replica status</h3><div class="ln-lds-table-scroll" role="region" aria-label="Replica status table" tabindex="0">
    <table><thead><tr><th scope="col">Replica</th><th scope="col">Failure domain</th><th scope="col">Connection</th><th scope="col">Latency</th></tr></thead>
    <tbody>${peers.map(peer=>`<tr><th scope="row">${html(peer.id)}</th><td>${html(peer.domain)}</td>
      <td>${peer.reachable===true?statusBadge('Authenticated','success'):statusBadge('Unreachable or authentication failed','warning')}</td>
      <td>${peer.reachable===true&&typeof peer.latencyMs==='number'&&Number.isFinite(peer.latencyMs)&&peer.latencyMs>=0?html(peer.latencyMs)+' ms':'—'}</td></tr>`).join('') ||
      '<tr><td colspan="4">No replica details available.</td></tr>'}</tbody></table>
  </div><p class="muted">This check verifies connectivity and certificate identity, not data integrity or available capacity.</p></div>
  <div class="ln-lds-setup">${ready ? '' :
    cluster.canInitialize === true ? '<form id="lds-initialize"><p>Creates a new LDS metadata namespace in the configured directory. No disks are formatted or enrolled.</p><label><input name="confirmed" type="checkbox" required> Initialize this LDS namespace</label> <button class="primary" type="submit">Initialize namespace</button></form>' :
    '<p>Bring all configured replicas online, then refresh to continue setup.</p>'}</div>`;
}

/** Mount inventory is an observation, not a filesystem health or I/O test. */
export function renderLdsMountStatus(status) {
  const available = status?.mountInventoryAvailable === true && Array.isArray(status.mounts);
  const mounts = available ? status.mounts.filter(m => m &&
    typeof m.mountPoint === 'string' && m.mountPoint.startsWith('/') &&
    ['live','snapshot'].includes(m.mode) && typeof m.readOnly === 'boolean') : [];
  const incomplete = available && mounts.length !== status.mounts.length;
  const fuse = {present:'Detected; mount permission not verified', absent:'Not detected',
    'not-device':'Not a character device', unknown:'Unknown'}[status?.fuseDevice] || 'Unknown';
  const summary = !available ? 'Mount inventory unavailable' : incomplete ? 'Mount inventory incomplete' :
    !mounts.length ? 'No LDS mounts detected' : mounts.length + (mounts.length === 1 ? ' LDS mount detected' : ' LDS mounts detected');
  const label = m => m.mode === 'live'
    ? (m.readOnly ? 'Read-only live namespace' : 'Read/write live namespace (experimental)')
    : (m.readOnly ? 'Read-only snapshot' : 'Unexpected read/write snapshot');
  return `<div class="storage-list"><article class="storage-row"><div><h3>${html(summary)}</h3><p>Observed in the LightNAS service mount namespace. Mount presence does not verify read/write I/O or replication health.</p></div></article>
    ${mounts.map(m => `<article class="storage-row"><div><h3>${html(m.mountPoint)}</h3><p>${html(label(m))}</p></div></article>`).join('')}
    </div><details class="ln-lds-diagnostics"><summary>Filesystem diagnostics</summary><p>Current experimental LDS mounts use Linux FUSE as their operating-system interface. This is not a native kernel filesystem driver.</p><p>Linux FUSE device: ${html(fuse)}</p></details>`;
}
