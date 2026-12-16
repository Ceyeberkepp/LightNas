const catalogPath='/api/desktop-sync/approved-shares';
const approvalPath='/api/desktop-sync/pair/approve';
const devicesPath='/api/desktop-sync/devices';
// Only the requested mode and challenge are copied, never a pairing receipt or key.
export function parseDesktopPairingRequest(value) {
  if (typeof value!=='string' || value.length>256) return null;
  const request=/^Device: ([A-Za-z0-9][A-Za-z0-9._:/-]{0,127})\r?\nChallenge: ([a-f0-9]{64})\r?\nMode: (Downloads only|New files both ways)$/.exec(value.trim());
  return request?{deviceId:request[1],challenge:request[2],allowUploads:request[3]==='New files both ways'}:null;
}
export const desktopPairingMarkup = () => `<section class="panel" data-desktop-pairing hidden>
  <div class="settings-card-head"><div><h2>Desktop sync preview</h2><p class="muted">Approve one device for a configured share. Downloads only is the default.</p></div></div>
  <p data-desktop-pairing-note></p>
  <form class="settings-form" hidden>
    <label for="desktop-pair-share">Share</label><select id="desktop-pair-share" name="shareId" required></select>
    <p class="muted">Share ID to enter in LightNAS Desktop: <output data-desktop-identity></output></p>
    <label>Pairing request from Desktop<textarea data-paste-pairing rows="3" maxlength="256" autocomplete="off" spellcheck="false"></textarea></label>
    <button type="button" class="secondary" data-fill-pairing>Fill device details</button>
    <label>Device ID<input name="deviceId" required maxlength="128" autocomplete="off" spellcheck="false"></label>
    <label>Pairing challenge<input name="challenge" required minlength="64" maxlength="64" pattern="[a-f0-9]{64}" autocomplete="off" spellcheck="false"></label>
    <label><input name="confirmRead" type="checkbox" required> Allow this device to read files from the selected share.</label>
    <div data-desktop-upload-consent hidden>
      <label><input name="confirmUpload" type="checkbox"> Allow this device to add new files to the selected share. It cannot replace or delete existing files.</label>
    </div>
    <button type="submit" class="primary">Approve read-only access</button>
  </form>
  <p data-desktop-pairing-result role="status"></p>
  <div data-desktop-devices>
    <h3>Paired devices</h3>
    <button type="button" class="secondary" data-refresh-devices>Refresh devices</button>
    <ul data-device-list></ul>
    <p data-device-result role="status"></p>
  </div>
</section>`;

export async function bindDesktopPairing(panel,request) {
  if (!panel) return;
  const result=panel.querySelector('[data-desktop-pairing-result]');
  const note=panel.querySelector('[data-desktop-pairing-note]');
  const form=panel.querySelector('form');
  const submit=form.querySelector('button[type=submit]');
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
  bindDesktopDevices(panel,request);
  if (!shares.length) { note.textContent='No shares are approved for desktop pairing.'; return; }
  const selected=()=>shares.find(entry=>entry.id===share.value);
  const paste=form.querySelector('[data-paste-pairing]');
  const confirmRead=form.elements.confirmRead, confirmUpload=form.elements.confirmUpload;
  const uploadConsent=form.querySelector('[data-desktop-upload-consent]');
  let uploadRequest=false, busy=false, filled;
  function paint() {
    const available=selected()?.newFileUploads===true, needsUpload=uploadRequest && available;
    identity.textContent=selected()?.identity??'';
    uploadConsent.hidden=!needsUpload;
    confirmUpload.disabled=!needsUpload;
    confirmUpload.required=needsUpload;
    submit.textContent=uploadRequest?'Approve downloads and new-file uploads':'Approve read-only access';
    submit.disabled=busy || !selected() || !confirmRead.checked ||
      (uploadRequest && (!available || !confirmUpload.checked));
  }
  function clearConsent() {
    confirmRead.checked=confirmUpload.checked=false;
    result.textContent='';
    paint();
  }
  share.replaceChildren(...shares.map(entry=>new Option(entry.label,entry.id)));
  share.addEventListener('change',()=>{
    clearConsent();
    if (uploadRequest && selected()?.newFileUploads!==true) {
      result.textContent='The selected share does not allow Desktop uploads.';
    }
  });
  for (const input of [paste,form.elements.deviceId,form.elements.challenge]) {
    input.addEventListener('input',()=>{
      // An upload request is bound to the exact pasted device and challenge.
      uploadRequest=false;
      filled=undefined;
      clearConsent();
    });
  }
  for (const consent of [confirmRead,confirmUpload]) consent.addEventListener('change',paint);
  form.querySelector('[data-fill-pairing]').addEventListener('click',()=>{
    if (busy) return;
    const data=parseDesktopPairingRequest(paste.value);
    uploadRequest=data?.allowUploads===true;
    filled=data;
    form.elements.deviceId.value=data?.deviceId??'';
    form.elements.challenge.value=data?.challenge??'';
    clearConsent();
    if (!data) {
      result.textContent='Paste the full request from LightNAS Desktop, or enter the device details manually for read-only access.';
      return;
    }
    paste.value='';
    result.textContent=uploadRequest
      ? selected()?.newFileUploads===true?'Confirm downloads and new-file uploads separately.':'The selected share does not allow Desktop uploads.'
      : 'Device details filled. Review the share and confirm read-only access.';
  });
  paint();
  form.hidden=false;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (busy || !confirmRead.checked || !selected()) return;
    const deviceId=form.elements.deviceId.value.trim(), challenge=form.elements.challenge.value.trim();
    if (uploadRequest && (selected().newFileUploads!==true || !confirmUpload.checked ||
        deviceId!==filled?.deviceId || challenge!==filled?.challenge)) return;
    busy=true;
    paint();
    const payload={shareId:share.value,deviceId,challenge,allowUploads:uploadRequest};
    result.textContent='Approving…';
    try {
      const approval=await request(approvalPath,{method:'POST',body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)});
      if (!panel.isConnected) return;
      form.reset();uploadRequest=false;filled=undefined;paint();
      result.textContent='Approval ID: '+approval.id+' · Enter this in LightNAS Desktop.';
    } catch { if (panel.isConnected) result.textContent='Approval did not complete. Check the share and pairing challenge.'; }
    finally { busy=false;paint(); }
  });
}


function bindDesktopDevices(panel,request) {
  const list=panel.querySelector('[data-device-list]');
  const result=panel.querySelector('[data-device-result]');
  const refreshButton=panel.querySelector('[data-refresh-devices]');
  let active=false;
  const run=async deviceId=>{
    if (active || !panel.isConnected) return;
    if (deviceId && !window.confirm(`Remove access for ${deviceId}? Already downloaded files will stay on that device.`)) return;
    active=true;
    refreshButton.disabled=true;
    for (const button of list.querySelectorAll('button')) button.disabled=true;
    result.textContent=deviceId?'Removing access…':'Checking devices…';
    try {
      if (deviceId) await request(devicesPath,{method:'POST',body:JSON.stringify({deviceId,confirm:true}),signal:AbortSignal.timeout(10000)});
      const {devices}=await request(devicesPath,{signal:AbortSignal.timeout(7500)});
      if (!panel.isConnected || !Array.isArray(devices)) return;
      list.replaceChildren(...devices.map(({deviceId:id})=>{
        const row=document.createElement('li'),label=document.createElement('span'),button=document.createElement('button');
        label.textContent=id+' ';
        button.type='button';
        button.className='secondary';
        button.textContent='Remove access';
        button.setAttribute('aria-label','Remove access for '+id);
        button.addEventListener('click',()=>run(id));
        row.append(label,button);
        return row;
      }));
      result.textContent=deviceId?'Device access removed. Already downloaded files were not changed.'
        : devices.length?'':'No devices paired yet. Refresh after pairing on Desktop.';
    } catch {
      if (panel.isConnected) result.textContent=deviceId?'Could not confirm removal. Refresh devices and try again.'
        :'Could not load paired devices.';
    } finally {
      active=false;
      refreshButton.disabled=false;
      for (const button of list.querySelectorAll('button')) button.disabled=false;
    }
  };
  refreshButton.addEventListener('click',()=>run());
  void run();
}
