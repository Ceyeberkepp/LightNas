export function supportPanel(supportStatus, mode, {pageHead, adminCenterRow, escapeHtml}){
  if(mode==='checking'||mode==='unavailable')return `${pageHead('Support','LightNAS technical support and troubleshooting.')}<section class="panel ln-support-locked" role="status"><h2>${mode==='checking'?'Checking support access…':'Support status unavailable'}</h2><p class="muted">${mode==='checking'?'Checking the support entitlement for this appliance.':'The appliance could not verify support access. Try again shortly.'}</p></section>`;
  if(mode!=='available')return `${pageHead('Support','LightNAS technical support and troubleshooting.')}<section class="admin-center-panel ln-support-locked"><div class="admin-center-section"><h3>🔒 Support Center</h3><p>Support is available with a purchased Community support plan or an Enterprise license. Your core NAS features remain available.</p><p>After purchasing a plan, verify your updated license under Software updates and licensing. Support access will unlock automatically when the signed entitlement is confirmed.</p><a class="secondary" href="#admin">Open Admin Center</a></div></section>`;
  const guides=supportStatus?.guides||[];
  return `${pageHead('Support', 'LightNAS technical support and troubleshooting.') }<div class="ln-support-workspace">
    <section class="panel ln-support-queue" aria-labelledby="support-queue-title">
      <div class="ln-support-heading"><div><span class="eyebrow">YOUR REQUESTS</span><h2 id="support-queue-title">Ticket queue</h2><p class="muted">Tickets sent from this appliance.</p></div>
      <button class="secondary" type="button" data-support-refresh ${supportStatus?.configured?'':'disabled'}>Refresh tickets</button></div>
      <div data-support-tickets data-configured="${Boolean(supportStatus?.configured)}" aria-live="polite">Loading tickets…</div>
    </section>
    <section class="panel ln-support-compose"><span class="eyebrow">CONTACT SUPPORT</span><h2>Create a ticket</h2>
      ${supportStatus?.configured?'':'<p class="module-note">Control Center ticket service is not configured. Contact your administrator.</p>'}
      <form data-support-ticket class="settings-form">
        <label>Subject<input required name="subject" maxlength="200" placeholder="Brief description of the issue"></label>
        <label>Severity<select name="severity"><option value="3">3 — General question</option><option value="5">5 — Function degraded</option><option value="7">7 — Major service disruption</option><option value="10">10 — Critical outage</option></select></label>
        <label>Description<textarea name="description" required maxlength="10000" rows="5" placeholder="What happened, when, and what you expected"></textarea></label>
        <p class="module-note">Your description is sent to LightNAS Support. Do not include passwords, API keys, license keys, private data or unredacted logs.</p>
        <label><input type="checkbox" name="allowAi"> Allow AI troubleshooting for this ticket (optional)</label>
        <button class="primary" type="submit" ${supportStatus?.configured?'':'disabled'}>Create ticket</button>
        <div data-support-result role="status"></div>
      </form>
    </section>
    <section class="panel ln-support-guides"><h2>Troubleshooting guides</h2>
      ${guides.map(g=>adminCenterRow(g.title,g.description,`<button class="secondary" type="button" data-support-guide="${escapeHtml(g.id)}">Open guide</button>`)).join('')}
      <pre data-support-guide-content hidden style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:440px;overflow:auto"></pre>
    </section>
  </div>`;
}
export function supportTicketRows(tickets, escapeHtml){
  if(!tickets.length)return '<div class="ln-support-state"><strong>No support tickets yet</strong><p>New tickets from this appliance will appear here.</p></div>';
  return '<div class="ln-support-list">'+tickets.map(t=>{
    const status=String(t.status).replaceAll('_',' ').trim()||'Status not reported';
    const tone=['closed','resolved'].includes(t.status)?'done':
      ['open','new','in_progress'].includes(t.status)?'active':'neutral';
    const created=Date.parse(t.createdAt);
    return `<details class="ln-support-ticket"><summary><strong>${escapeHtml(t.subject)}</strong>
      <span class="ln-support-status" data-tone="${tone}">${escapeHtml(status)}</span>
      <span class="ln-support-severity">Severity ${escapeHtml(t.severity)}</span></summary>
      <dl><dt>Ticket ID</dt><dd>${escapeHtml(t.id)}</dd>
      ${Number.isFinite(created)?`<dt>Created</dt><dd>${escapeHtml(new Date(created).toLocaleString())}</dd>`:''}</dl></details>`;
  }).join('')+'</div>';
}
