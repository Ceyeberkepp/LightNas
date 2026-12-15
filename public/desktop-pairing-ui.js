const catalogPath='/api/desktop-sync/approved-shares';
const approvalPath='/api/desktop-sync/pair/approve';
export const desktopPairingMarkup = () => `<section class="panel" data-desktop-pairing hidden>
  <div class="settings-card-head"><div><h2>Desktop sync preview</h2><p class="muted">Approve one device for read-only access to a configured share.</p></div></div>
  <p data-desktop-pairing-note></p>
  <form class="settings-form" hidden>
    <label for="desktop-pair-share">Share</label><select id="desktop-pair-share" name="shareId" required></select>
    <p class="muted">Share ID to enter in LightNAS Desktop: <output data-desktop-identity></output></p>
    <label>Device ID<input name="deviceId" required maxlength="128" autocomplete="off" spellcheck="false"></label>
    <label>Pairing challenge<input name="challenge" required minlength="64" maxlength="64" pattern="[a-f0-9]{64}" autocomplete="off" spellcheck="false"></label>
    <label><input name="confirmRead" type="checkbox" required> Allow this device to read files from the selected share.</label>
    <button type="submit" class="primary">Approve read-only access</button>
  </form>
  <p data-desktop-pairing-result role="status"></p>
</section>`;

export async function bindDesktopPairing(panel,request) {
  if (!panel) return;
  const result=panel.querySelector('[data-desktop-pairing-result]');
  const note=panel.querySelector('[data-desktop-pairing-note]');
  const form=panel.querySelector('form');
  const submit=form.querySelector('button');
  const share=form.elements.shareId;
  const identity=panel.querySelector('[data-desktop-identity]');
  let shares;
  try { ({shares}=await request(catalogPath,{signal:AbortSignal.timeout(7500)})); }
  catch (error) {
    if (!panel.isConnected || error.status===404) return;
    panel.hidden=false;
    note.textContent='Desktop pairing is temporarily unavailable.';
    return;
  }
  if (!panel.isConnected || !Array.isArray(shares)) return;
  panel.hidden=false;
  if (!shares.length) { note.textContent='No shares are approved for desktop pairing.'; return; }
  const displayIdentity=()=>{ identity.textContent=shares.find(entry=>entry.id===share.value)?.identity??''; };
  share.replaceChildren(...shares.map(entry=>new Option(entry.label,entry.id)));
  share.addEventListener('change',()=>{
    form.elements.confirmRead.checked=false;
    result.textContent='';
    displayIdentity();
  });
  displayIdentity();
  form.hidden=false;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (submit.disabled || !form.elements.confirmRead.checked || !shares.some(entry=>entry.id===share.value)) return;
    submit.disabled=true;
    const payload={shareId:share.value,deviceId:form.elements.deviceId.value.trim(),
      challenge:form.elements.challenge.value.trim(),allowUploads:false};
    result.textContent='Approving…';
    try {
      const approval=await request(approvalPath,{method:'POST',body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
      if (!panel.isConnected) return;
      form.reset();displayIdentity();
      result.textContent='Approval ID: '+approval.id+' · Enter this in LightNAS Desktop.';
    } catch { if (panel.isConnected) result.textContent='Approval did not complete. Check the share and pairing challenge.'; }
    finally { submit.disabled=false; }
  });
}
