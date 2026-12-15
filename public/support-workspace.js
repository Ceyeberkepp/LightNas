const html = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const label = value => String(value || 'unknown').replace(/[_-]+/g, ' ');
const date = value => Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(new Date(value)) : 'Not provided';
const tone = value => /^(closed|resolved|solved)$/.test(value) ? 'done' : /^(new|open|in_progress)$/.test(value) ? 'active' : 'neutral';
const pill = value => `<span class="ln-support-status" data-tone="${tone(value)}">${html(label(value))}</span>`;

export function filterSupportTickets(tickets, query = '', status = '') {
  const term = query.trim().toLowerCase();
  return tickets.filter(ticket => (!status || ticket.status === status) &&
    (!term || [ticket.subject,ticket.id,label(ticket.status)].some(text => String(text ?? '').toLowerCase().includes(term))));
}
export function supportTicketDetails(ticket,formatDate=date) {
  if (!ticket) return '<h3>Ticket details</h3><p class="muted">Select a ticket from the queue.</p>';
  return `<p class="ln-support-kicker">Ticket details</p><h3>${html(ticket.subject)}</h3>
    <dl><div><dt>Status</dt><dd>${pill(ticket.status)}</dd></div>
      <div><dt>Severity</dt><dd>${html(ticket.severity)} / 10</dd></div>
      <div><dt>Created</dt><dd>${html(formatDate(ticket.createdAt))}</dd></div>
      <div><dt>Ticket ID</dt><dd class="ln-support-id">${html(ticket.id)}</dd></div></dl>`;
}
export function supportQueueMarkup() {
  return `<section class="ln-support-queue" data-support-tickets aria-label="Ticket workspace">
    <div class="ln-support-list"><h2>My tickets</h2><div class="ln-support-filters">
      <label>Search tickets<input type="search" data-ticket-search placeholder="Subject or ticket ID"></label>
      <label>Status<select data-ticket-status><option value="">All statuses</option></select></label>
    </div><p class="muted" role="status" data-ticket-summary>Loading tickets…</p>
    <div class="ln-support-table-scroll"><table><thead><tr><th scope="col">Subject</th><th scope="col">Status</th><th scope="col">Severity</th><th scope="col">Created</th><th scope="col">Action</th></tr></thead>
    <tbody data-ticket-rows></tbody></table></div></div>
    <aside class="ln-support-detail" data-ticket-detail tabindex="-1" aria-label="Ticket details" aria-live="polite">${supportTicketDetails(null)}</aside>
  </section>`;
}

export function createSupportQueue(root,formatDate=date) {
  const search = root.querySelector('[data-ticket-search]');
  const status = root.querySelector('[data-ticket-status]');
  const summary = root.querySelector('[data-ticket-summary]');
  const rows = root.querySelector('[data-ticket-rows]');
  const detail = root.querySelector('[data-ticket-detail]');
  let tickets = [], selected = '', generation = 0, loaded = false;
  function paint({moveFocus=false} = {}) {
    const shown = filterSupportTickets(tickets,search.value,status.value);
    if (!shown.some(ticket => ticket.id === selected)) selected=shown[0]?.id ?? '';
    if (loaded) summary.textContent = tickets.length ? `${shown.length} of ${tickets.length} recent tickets` : 'No support tickets yet.';
    rows.innerHTML = shown.map(ticket => `<tr data-ticket-row="${html(ticket.id)}"><td>${html(ticket.subject)}</td>
      <td>${pill(ticket.status)}</td><td>${html(ticket.severity)} / 10</td><td>${html(formatDate(ticket.createdAt))}</td><td><button type="button" data-ticket-id="${html(ticket.id)}" aria-label="Open ticket: ${html(ticket.subject)}" aria-pressed="${ticket.id===selected}">Open</button></td></tr>`).join('');
    detail.innerHTML = supportTicketDetails(shown.find(ticket => ticket.id === selected),formatDate);
    if (moveFocus) {
      if (root.ownerDocument?.defaultView?.matchMedia('(max-width:940px)').matches) {
        detail.focus({preventScroll:true});
        detail.scrollIntoView({block:'nearest'});
      }
      else rows.querySelector('[aria-pressed="true"]')?.focus();
    }
  }
  search.addEventListener('input',()=>paint());
  status.addEventListener('change',()=>paint());
  rows.addEventListener('click',event=>{
    const control=event.target.closest('[data-ticket-id], [data-ticket-row]');
    if (!control || !rows.contains(control)) return;
    selected=control.dataset.ticketId ?? control.dataset.ticketRow;paint({moveFocus:true});
  });
  return {
    async refresh(requestTickets, preferred = '') {
      const current=++generation;
      loaded=false;
      summary.textContent='Loading tickets…';
      try {
        const result=await requestTickets();
        if (!root.isConnected || current!==generation) return;
        tickets=Array.isArray(result?.tickets) ? result.tickets : [];
        const statuses=[...new Set(tickets.map(ticket=>ticket.status).filter(Boolean))].sort();
        const retained=preferred ? '' : status.value;
        status.innerHTML='<option value="">All statuses</option>'+statuses.map(value=>`<option value="${html(value)}">${html(label(value))}</option>`).join('');
        status.value=statuses.includes(retained)?retained:'';
        if (preferred) {search.value='';selected=preferred;}
        loaded=true;
        paint();
      } catch(error) {
        if (!root.isConnected || current!==generation) return;
        tickets=[];paint();
        summary.textContent=error.message || 'Unable to load tickets.';
      }
    }
  };
}
