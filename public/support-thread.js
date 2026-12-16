import {supportText,supportStatusLabel} from './support-language.js';
const labels={human:'LightNAS Support',ai:'LightNAS AI',customer:'You'};

export function supportThreadDialog(root,request,refresh,language='en-US',formatDate=String) {
  const t=supportText(language);
  const dialog=root.ownerDocument.createElement('dialog');
  dialog.className='lightnas-dialog ln-ticket-dialog';
  dialog.setAttribute('aria-label',t('Ticket details'));
  dialog.innerHTML=`<div class="dialog-body">
    <div class="dialog-head"><div><span class="eyebrow">${t('Ticket details')}</span><h2 data-thread-title></h2><p data-thread-status></p></div>
    <div class="head-actions"><button class="secondary" type="button" data-thread-refresh>${t('Refresh conversation')}</button><button class="secondary" type="button" data-thread-close>${t('Close')}</button></div></div>
    <section><h3>${t('Original request')}</h3><p class="ln-ticket-message" data-thread-description></p></section>
    <section><h3>${t('Conversation')}</h3><div data-thread-messages aria-live="polite"></div></section>
    <p data-thread-error role="alert"></p>
    <form data-thread-reply><label>${t('Reply')}<textarea name="body" required maxlength="10000" rows="4"></textarea></label>
    <button class="primary" type="submit">${t('Send reply')}</button></form>
    <div class="head-actions"><button class="secondary" type="button" data-thread-resolve hidden>${t('Confirm resolution')}</button></div>
    </div>`;
  root.append(dialog);
  const $=selector=>dialog.querySelector(selector);
  const form=$('[data-thread-reply]'), list=$('[data-thread-messages]'), error=$('[data-thread-error]');
  const replyButton=form.querySelector('button'), resolveButton=$('[data-thread-resolve]');
  const refreshButton=$('[data-thread-refresh]');
  let ticket=null, generation=0, busy=false, writable=false, loading=false;
  const current=id=>root.isConnected&&dialog.open&&generation===id;
  const renderActions=()=>{
    form.hidden=!writable||!ticket||['closed','resolved'].includes(ticket.status);
    resolveButton.hidden=!(writable&&ticket?.status==='awaiting_customer');
    replyButton.disabled=resolveButton.disabled=busy;
    refreshButton.disabled=busy||loading;
  };
  function displayMessages(messages){
    list.replaceChildren();
    if(!messages.length){list.textContent=t('No replies yet.');return;}
    for(const message of messages) {
      const article=root.ownerDocument.createElement('article');
      const author=root.ownerDocument.createElement('strong');
      const timestamp=root.ownerDocument.createElement('small');
      const body=root.ownerDocument.createElement('p');
      article.className='ln-ticket-reply';
      author.textContent=t(labels[message.author]||'LightNAS Support');
      timestamp.textContent=message.createdAt ? formatDate(message.createdAt) : '';
      body.className='ln-ticket-message';body.textContent=message.body;
      article.append(author,timestamp,body);list.append(article);
    }
  }
  const path=suffix=>'/api/support/tickets/'+encodeURIComponent(ticket.id)+'/'+suffix;
  async function load(id){
    list.textContent=t('Loading conversation…');
    loading=true;writable=false;renderActions();
    try{
      const result=await request(path('messages'));
      if(!current(id))return;
      displayMessages(result.messages);
      // A toolbar refresh, or a technician reply after the list loaded,
      // can change what actions the customer is allowed to take.
      const {tickets}=await request('/api/support/tickets');
      if(!current(id))return;
      const latest=tickets.find(item=>item.id===ticket.id);
      if(!latest)throw new Error(t('Ticket status is unavailable. Refresh the ticket list.'));
      ticket=latest;
      $('[data-thread-status]').textContent=supportStatusLabel(ticket.status,language);
      writable=true;
    }catch(problem){
      if(!current(id))return;
      if(list.textContent===t('Loading conversation…'))list.textContent=t('Unable to load conversation.');
      error.textContent=problem.message;
    }finally{
      if(current(id)){loading=false;renderActions();}
    }
  }
  async function act(suffix,input){
    if(!writable||busy||!dialog.open)return;
    const id=generation;
    busy=true;error.textContent='';renderActions();
    try {
      await request(path(suffix),{method:'POST',body:JSON.stringify(input)});
      if(!current(id))return;
      if(suffix==='messages')form.reset();
      await load(id);
      if (current(id)) void Promise.resolve(refresh(ticket.id)).catch(()=>{});
    }catch(problem){
      if(!current(id))return;
      if([403,404,409].includes(problem.status))await load(id);
      if(current(id)&&!error.textContent)error.textContent=problem.message;
    }
    finally{if(current(id)){busy=false;renderActions();}}
  }
  $('[data-thread-close]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{generation++;ticket=null;busy=false;writable=false;loading=false;form.reset();list.replaceChildren();});
  refreshButton.onclick=()=>{
    if(busy||loading||!dialog.open)return;
    error.textContent='';
    void load(generation);
  };
  form.onsubmit=event=>{event.preventDefault();const body=form.elements.body.value.trim();if(body)void act('messages',{body});};
  resolveButton.onclick=()=>{if(ticket?.status==='awaiting_customer')void act('resolve',{});};
  return selected=>{
    ticket=selected;const id=++generation;
    busy=false;writable=false;loading=false;form.reset();error.textContent='';
    $('[data-thread-title]').textContent=ticket.subject;
    $('[data-thread-status]').textContent=supportStatusLabel(ticket.status,language);
    $('[data-thread-description]').textContent=ticket.description||t('No description is available.');
    if(!dialog.open)dialog.showModal();
    void load(id);
  };
}
