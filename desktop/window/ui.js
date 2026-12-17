'use strict';
const byId=id=>document.getElementById(id);
const bridge=window.lightnasDesktop;
let challenge=false,working=false,shownReview="";
function render(state) {
  const configured=!state.unconfigured;
  const sync=state.sync??{};
  const running=['starting','checked','retrying'].includes(sync.status);
  const blocked=working || !!state.busy;
  const forReview=[
    sync.conflicts ? sync.conflicts+' with changes on both sides. Both copies kept.' : '',
    sync.existingEdits ? sync.existingEdits+' with edits to existing files. Edits not synced in this preview.' : '',
  ].filter(Boolean).join(' ');
  const messages={starting:'Starting sync…',checked:'Checked. '+(sync.pending??0)+' pending, '+(sync.held??0)+' need attention.'+(forReview?' '+forReview:''),
    retrying:sync.reason==='offline'
      ? 'LightNAS is unreachable. Sync will resume automatically.' + (sync.lastComplete
        ? ' Last check: '+sync.lastComplete.pending+' pending, '+sync.lastComplete.held+' need attention.' : '')
      : 'Can’t reach LightNAS right now. Retrying automatically.',paused:sync.reason==='nas-inventory-limit'?'Sync paused. This NAS share exceeds the preview’s scan limit.':
      sync.reason==='local-inventory-limit'?'Sync paused. This local folder exceeds the preview’s scan limit.':
      sync.reason==='local-folder-changed'?'Sync paused. Choose the local folder again.':'Sync paused. Check the NAS access or connection.'};
  const label=!configured?'Choose a LightNAS address to get started.':
    state.paired?(messages[sync.status]??(state.folderSelected?'Folder selected. Sync is stopped.':'Paired. Choose a folder.')):
      'Ready to pair with LightNAS.';
  byId('setup').hidden=configured || !bridge;
  byId('configure').disabled=configured || blocked || !bridge;
  if (byId('status').textContent!==label) byId('status').textContent=label;
  byId('uploads').disabled=byId('begin').disabled=!configured || state.paired || blocked;
  byId('selectRequest').hidden=!challenge || state.paired;
  byId('selectRequest').disabled=!challenge || state.paired || blocked;
  byId('approval').disabled=byId('approve').disabled=!configured || !challenge || state.paired || blocked;
  const protection=Object.hasOwn(state,'remembered');
  const note=state.pairingWarning??(state.remembered?'Pairing saved on this computer.':null);
  byId('protectedPairing').hidden=!protection;
  byId('pairingState').hidden=!note;
  if (byId('pairingState').textContent!==(note??'')) byId('pairingState').textContent=note??'';
  byId('remember').disabled=!protection || !state.paired || state.remembered || running || blocked || !!state.pairingWarning;
  byId('forget').disabled=!protection || !(state.remembered || state.paired || state.pairingWarning) || running || blocked;
  byId('folder').disabled=!state.paired || running || blocked;
  byId('openFolder').disabled=!state.paired || !state.folderSelected || blocked;
  byId('start').disabled=!state.paired || !state.folderSelected || running || blocked;
  byId('stop').disabled=!running || blocked;
  const items=state.review??[];
  const nextReview=JSON.stringify(items);
  if (nextReview!==shownReview) {
    shownReview=nextReview;
    byId('reviewFile').replaceChildren(...items.map(item=>new Option(item.path,item.id)));
  }
  byId('reviewPanel').hidden=!items.length || running;
  const reviewStatus=byId('manualReviewStatus');
  const saved=!blocked && !byId('reviewPanel').hidden && state.paired && state.folderSelected &&
    state.manualReviewStatus==='computer-copy-saved-this-session';
  reviewStatus.hidden=!saved;
  byId('review').disabled=byId('reviewLocal').disabled=!items.length || running || blocked;
}
async function refresh() {
  if (!bridge) {render({unconfigured:true});return;}
  const result=await bridge.status();
  if (result.value) render(result.value);
}
function on(button,cb) {
  byId(button).addEventListener('click',async()=>{
    if (working) return;
    working=true;
    byId('notice').textContent='';
    try {await cb();}
    catch {byId('notice').textContent='Could not complete that step.';}
    finally {working=false;await refresh();}
  });
}
async function result(request) {
  const response=await request;
  if (response.error) byId('notice').textContent=response.error;
  return response.value;
}
byId('uploads').addEventListener('change',()=>{
  challenge=false;
  byId('request').textContent='';
  byId('request').hidden=true;
  byId('copyRequestHint').hidden=true;
  byId('approval').value='';
  void refresh();
});
byId('selectRequest').addEventListener('click',()=>{
  if (!challenge || byId('request').hidden) return;
  const range=document.createRange();
  range.selectNodeContents(byId('request'));
  const selection=window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  byId('copyRequestHint').hidden=false;
});
on('configure',async()=>{
  const value=await result(bridge.configure(byId('nasAddress').value,byId('nasShare').value,byId('nasCertificate').checked));
  if (value) byId('nasAddress').value=byId('nasShare').value='';
});
on('begin',async()=>{
  const value=await result(bridge.begin(byId('uploads').checked));
  if (!value) return;
  challenge=true;
  byId('request').textContent='Device: '+value.deviceId+'\nChallenge: '+value.challenge+'\nMode: '+(value.allowUploads?'New files both ways':'Downloads only');
  byId('request').hidden=false;
});
on('approve',async()=>{
  const value=await result(bridge.approve(byId('approval').value.trim()));
  if (!value?.paired) return;
  challenge=false;
  byId('approval').value='';
  byId('request').textContent='';
  byId('request').hidden=true;
  byId('copyRequestHint').hidden=true;
});
on('forget',async()=>{
  const value=await result(bridge.forget());
  if (!value || value.paired) return;
  challenge=false;
  byId('request').textContent='';
  byId('request').hidden=true;
  byId('copyRequestHint').hidden=true;
  byId('approval').value='';
  byId('uploads').checked=false;
});
for (const action of ['remember','folder','openFolder','start','stop']) on(action,()=>result(bridge[action]()));
for (const [action,label] of [['review','NAS'],['reviewLocal','Computer']]) on(action,async()=>{
  const value=await result(bridge[action](byId('reviewFile').value));
  const messages={copied:label+' copy saved. Both originals are unchanged.',
    'destination-exists':'That folder already has a file with this name. Choose a different folder.',
    'destination-name-conflict':'That folder already has a similar filename. Choose a different folder.',
    'version-changed':'This version changed. Start and stop sync again to refresh the list.',
    'not-a-review-copy':'That file no longer needs a review copy.'};
  if (messages[value?.status]) byId('notice').textContent=messages[value.status];
});
void refresh();
setInterval(()=>{if (!working) void refresh();},1000);
