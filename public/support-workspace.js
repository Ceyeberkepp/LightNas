import {supportText,supportStatusLabel} from './support-language.js';
const html = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const date = value => Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(new Date(value)) : 'Not provided';
const tone = value => /^(closed|resolved|solved)$/.test(value) ? 'done' : /^(new|open|in_progress)$/.test(value) ? 'active' : 'neutral';
const pill = (value,language) => `<span class="ln-support-status" data-tone="${tone(value)}">${html(supportStatusLabel(value,language))}</span>`;

export function filterSupportTickets(tickets, query = '', status = '', language) {
  const term = query.trim().toLowerCase();
  return tickets.filter(ticket => (!status || ticket.status === status) &&
    (!term || [ticket.subject,ticket.id,supportStatusLabel(ticket.status,language),supportStatusLabel(ticket.status)].some(text => String(text ?? '').toLowerCase().includes(term))));
}
export function supportTicketDetails(ticket,formatDate=date,language) {
  const t=supportText(language);
  if (!ticket) return `<h3>${t('Ticket details')}</h3><p class="muted">${t('Select a ticket from the queue.')}</p>`;
  return `<p class="ln-support-kicker">${t('Ticket details')}</p><h3>${html(ticket.subject)}</h3>
    ${ticket.description ? `<p class="ln-ticket-message">${html(ticket.description)}</p>` : ''}
    <dl><div><dt>${t('Status')}</dt><dd>${pill(ticket.status,language)}</dd></div>
      <div><dt>${t('Severity')}</dt><dd>${html(ticket.severity)} / 10</dd></div>
      <div><dt>${t('Created')}</dt><dd>${html(formatDate(ticket.createdAt))}</dd></div>
      <div><dt>${t('Ticket ID')}</dt><dd class="ln-support-id">${html(ticket.id)}</dd></div></dl>`;
}
export function supportQueueMarkup(language) {
  const t=supportText(language);
  return `<section class="ln-support-queue" data-support-tickets aria-label="${t('Ticket workspace')}">
    <div class="ln-support-list"><h2>${t('My tickets')}</h2><div class="ln-support-filters">
      <label>${t('Search tickets')}<input type="search" data-ticket-search placeholder="${t('Subject or ticket ID')}"></label>
      <label>${t('Status')}<select data-ticket-status><option value="">${t('All statuses')}</option></select></label>
    </div><p class="muted" role="status" data-ticket-summary>${t('Loading tickets…')}</p>
    <div class="ln-support-table-scroll"><table><thead><tr><th scope="col">${t('Subject')}</th><th scope="col">${t('Status')}</th><th scope="col">${t('Severity')}</th><th scope="col">${t('Created')}</th><th scope="col">${t('Action')}</th></tr></thead>
    <tbody data-ticket-rows></tbody></table></div></div>
    <aside class="ln-support-detail" data-ticket-detail tabindex="-1" aria-label="${t('Ticket details')}" aria-live="polite">${supportTicketDetails(null,date,language)}</aside>
  </section>`;
}

export function createSupportQueue(root,formatDate=date,language,openThread) {
  const t=supportText(language);
  const search = root.querySelector('[data-ticket-search]');
  const status = root.querySelector('[data-ticket-status]');
  const summary = root.querySelector('[data-ticket-summary]');
  const rows = root.querySelector('[data-ticket-rows]');
  const detail = root.querySelector('[data-ticket-detail]');
  let tickets = [], selected = '', generation = 0, loaded = false;
  function paint({moveFocus=false} = {}) {
    const shown = filterSupportTickets(tickets,search.value,status.value,language);
    if (!shown.some(ticket => ticket.id === selected)) selected=shown[0]?.id ?? '';
    if (loaded) summary.textContent = tickets.length ? `${shown.length} ${t('of')} ${tickets.length} ${t('recent tickets')}` : t('No support tickets yet.');
    rows.innerHTML = shown.map(ticket => `<tr data-ticket-row="${html(ticket.id)}"><td><button class="ln-ticket-subject" type="button" data-ticket-id="${html(ticket.id)}">${html(ticket.subject)}</button></td>
      <td>${pill(ticket.status,language)}</td><td>${html(ticket.severity)} / 10</td><td>${html(formatDate(ticket.createdAt))}</td><td><button type="button" data-ticket-id="${html(ticket.id)}" aria-label="${t('Open ticket: ')}${html(ticket.subject)}" aria-pressed="${ticket.id===selected}">${t('Open')}</button></td></tr>`).join('');
    detail.innerHTML = supportTicketDetails(shown.find(ticket => ticket.id === selected),formatDate,language);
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
    selected=control.dataset.ticketId ?? control.dataset.ticketRow;
    const ticket=tickets.find(item=>item.id===selected);
    if (!ticket) return;
    paint({moveFocus:!openThread});
    openThread?.(ticket);
  });
  return {
    async refresh(requestTickets, preferred = '') {
      const current=++generation;
      loaded=false;
      summary.textContent=t('Loading tickets…');
      try {
        const result=await requestTickets();
        if (!root.isConnected || current!==generation) return;
        tickets=Array.isArray(result?.tickets) ? result.tickets : [];
        const statuses=[...new Set(tickets.map(ticket=>ticket.status).filter(Boolean))].sort();
        const retained=preferred ? '' : status.value;
        status.innerHTML=`<option value="">${t('All statuses')}</option>`+statuses.map(value=>`<option value="${html(value)}">${html(supportStatusLabel(value,language))}</option>`).join('');
        status.value=statuses.includes(retained)?retained:'';
        if (preferred) {search.value='';selected=preferred;}
        loaded=true;
        paint();
      } catch(error) {
        if (!root.isConnected || current!==generation) return;
        tickets=[];paint();
        summary.textContent=error.message || t('Unable to load tickets.');
      }
    }
  };
}
