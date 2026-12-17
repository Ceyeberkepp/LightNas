
export function mountStorageOperations(root){
if(root.dataset.mounted)return;
root.dataset.mounted='1';
root.innerHTML=`<div id="message" class="hidden module-note" role="status" aria-live="polite"></div><nav><button type="button" id="inventoryTab">Inventory</button><button type="button" id="operationsTab">Operations</button><button type="button" id="refresh" class="secondary">Refresh inventory</button></nav><br><div id="overview"><div id="summary" class="grid"></div><h2>Assigned block disks</h2><div id="disks" class="grid"></div><h2>Attached data volumes</h2><div id="attachedVolumes" class="grid"></div><section class="panel storage-ops-panel"><h2>Storage resources</h2><pre id="resources"></pre></section></div>
<section id="installerPlan" class="panel storage-ops-panel hidden"><h2>Data RAID plan from installation</h2><p id="installerPlanDetail"></p><button id="loadInstallerPlan" type="button" class="secondary">Use plan for review</button></section><div id="operations" class="hidden"><section class="panel storage-ops-panel"><h2>Plan a storage change</h2><label>Operation<select id="operation"><option value="shares.replace">Replace managed SMB/NFS shares</option><option value="filesystem.create">Initialize filesystem</option><option value="pool.create">Create Btrfs pool</option></select></label><div id="shareFields"><label>Complete managed share list (JSON)<textarea id="shares">[]</textarea></label><p class="muted">An empty list removes all LightNAS-managed shares. It does not delete files.</p></div><div id="volumeFields" class="hidden"><label>Filesystem<select id="filesystem"><option>ext4</option><option>btrfs</option></select></label><label>Label<input id="label" maxlength="16" pattern="[a-zA-Z][a-zA-Z0-9_-]{0,15}"></label><label>RAID layout<select id="profile"><option value="raid1">RAID 1 · Mirror</option><option value="raid0">RAID 0 · Stripe</option><option value="raid10">RAID 10</option><option value="single">JBOD · Single profile</option></select></label><div id="diskChoices"></div><p class="muted">Only blank, unused disks with complete safety inventory are accepted. Initialization requires host policy enablement.</p></div><button type="button" id="previewButton">Generate impact preview</button></section>
<section id="previewSection" class="panel storage-ops-panel hidden"><h2>Review exact impact</h2><pre id="impact"></pre><label id="confirmationLabel" class="hidden">Type the exact confirmation shown above<input id="confirmation" autocomplete="off"></label><button type="button" id="approveButton" class="danger">Approve this operation</button></section>
<section class="panel storage-ops-panel"><h2>Operation status</h2><progress id="progress" value="0" max="100"></progress><p id="jobStatus">No operation selected</p><button type="button" id="cancelButton" disabled>Cancel before commit</button><pre id="logs"></pre><pre id="rollback"></pre><button type="button" id="rollbackButton" disabled>Preview configuration rollback</button></section><section class="panel storage-ops-panel"><h2>Recent operations</h2><div id="history"></div></section></div>`;
let hardware,preview,currentJob,streamController;
let installerPlanRefresh=0;
const active=()=>root.isConnected;
const $=id=>root.querySelector('#'+id);const text=(id,value)=>$(id).textContent=value;
function message(value){if(!active())return;text('message',value);$('message').classList.remove('hidden');}
async function api(path,body){const response=await fetch('/api/storage/agent'+path.slice(3),{method:body?'POST':'GET',headers:{'X-LightNAS-Request':'1','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const data=await response.json();if(!response.ok)throw Error(data.error);return data;}
function element(tag,value,parent){const e=document.createElement(tag);e.textContent=value;parent.append(e);return e;}
async function load(refresh){const inventory=await api('/v1/inventory');if(!active()||(refresh!==undefined&&refresh!==installerPlanRefresh))return;hardware=inventory;$('summary').replaceChildren();for(const [name,value]of [['Assigned block disks',hardware.disks.length],['Attached data volumes',(hardware.attachedVolumes||[]).length],['Pools',hardware.pools.length],['Filesystems',hardware.filesystems.length],['Managed shares',hardware.shares.length]]){const c=element('div','',$('summary'));c.className='card';element('h2',name,c);element('strong',String(value),c);}$('disks').replaceChildren();$('diskChoices').replaceChildren();for(const d of hardware.disks){const c=element('div','',$('disks'));c.className='card';element('h2',d.model||d.path,c);element('p',d.path+' · '+(d.size/1024**3).toFixed(1)+' GiB',c);element('small','Identity: '+d.id,c);element('p','Health: '+(hardware.health.find(h=>h.diskId===d.id)?.status||'Unknown'),c);const label=element('label','',$('diskChoices'));const check=document.createElement('input');check.type='checkbox';check.value=d.id;check.disabled=hardware.initializationEnabled!==true||d.system||d.readOnly||!d.serial&&!d.wwn||['signatures','holders','children','mounts'].some(k=>!Array.isArray(d[k])||d[k].length);label.append(check,document.createTextNode(d.path+' · '+d.id));}$('attachedVolumes').replaceChildren();for(const volume of hardware.attachedVolumes||[]){const card=element('article','',$('attachedVolumes'));card.className='inventory-card';element('h3',volume.path,card);element('p',(volume.type||'Mounted volume')+' · '+(volume.readOnly?'Read only':'Mounted'),card);if(Number.isFinite(volume.size))element('p',(volume.size/1024**3).toFixed(1)+' GiB total'+(Number.isFinite(volume.availableBytes)?' · '+(volume.availableBytes/1024**3).toFixed(1)+' GiB free':''),card);element('small','Managed through Storage inventory; never formatted here.',card);}
 if(!hardware.attachedVolumes?.length)element('p','No attached data volumes found.',$('attachedVolumes'));
 if(!hardware.disks.length)element('p',hardware.environment?.rawDiskAccess===false?'Raw disk management is disabled here. Use volumes attached to this guest in Storage inventory.':'No assigned block disks found.',$('disks'));
 for(const opt of $('operation').options){if(opt.value!=='shares.replace')opt.disabled=hardware.initializationEnabled!==true;}
 if($('operation').selectedOptions[0]?.disabled){$('operation').value='shares.replace';$('operation').onchange();}
 text('resources',JSON.stringify({pools:hardware.pools,poolDefinitions:hardware.poolDefinitions,shareRoots:hardware.shareRoots,filesystems:hardware.filesystems,shares:hardware.shares,warnings:hardware.warnings},null,2));$('shares').value=JSON.stringify(hardware.shares,null,2);await history();}
async function history(){const jobs=await api('/v1/jobs');if(!active())return;$('history').replaceChildren();for(const j of jobs.slice(-15).reverse()){const button=element('button',j.impact.type+' · '+j.status,$('history'));button.style.margin='5px';button.onclick=()=>selectJob(j.id);}}
function displayJob(j){if(!active())return;currentJob=j;text('jobStatus',j.status+' · '+j.id);$('progress').value=j.progress;$('cancelButton').disabled=!['queued','running'].includes(j.status)||j.commitStarted;text('logs',j.logs.join('\n'));text('rollback',JSON.stringify(j.rollback,null,2));$('rollbackButton').disabled=!j.rollback.available;}
async function selectJob(id){streamController?.abort();displayJob(await api('/v1/jobs/'+id));$('overview').classList.add('hidden');$('operations').classList.remove('hidden');if(['running','queued'].includes(currentJob.status))watch(id);}
async function watch(id){streamController?.abort();streamController=new AbortController();try{const r=await fetch('/api/storage/agent/jobs/'+id+'/stream',{headers:{'X-LightNAS-Request':'1'},signal:streamController.signal});if(!r.ok)throw Error('Progress stream unavailable');const reader=r.body.getReader();const decoder=new TextDecoder();let buffer='';while(true){const {done,value}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let index;while((index=buffer.indexOf('\n\n'))>=0){const block=buffer.slice(0,index);buffer=buffer.slice(index+2);if(block.includes('data: ')){const j=await api('/v1/jobs/'+id);displayJob(j);if(!active()||!['running','queued'].includes(j.status)){streamController.abort();if(active())await load();return;}}}}}catch(e){if(e.name!=='AbortError')message(e.message+'; select the job to reconnect.');}}
async function loadInstallerPlan(refresh) {
 const saved = await api('/v1/installation-plan');
 if (!active() || refresh !== installerPlanRefresh) return;
 const exists = saved.status !== 'absent';
 const ready = saved.status === 'ready';
 $('installerPlan').classList.toggle('hidden',!exists);
 if (!exists) return;
 text('installerPlanDetail',ready
  ? `${saved.proposal.profile.toUpperCase()} · ${(saved.estimatedBytes/1024**3).toFixed(1)} GiB estimated · ${saved.redundant?'redundant data':'no disk-failure protection'}. Nothing has been formatted.`
  : {disabled:'Host storage initialization is disabled. No drives were changed.',changed:'The current disk inventory no longer matches the saved plan. Review disks manually.',unavailable:'Current disk inventory is unavailable. Try refreshing.'}[saved.status] || 'Review disks manually.');
 $('loadInstallerPlan').disabled=!ready;
 $('loadInstallerPlan').onclick=()=>{
  const proposal=saved.proposal;
  if(!ready||!active()||refresh!==installerPlanRefresh)return;
  const choices=[...$('diskChoices').querySelectorAll('input')];
  if(proposal.diskIds.some(id=>!choices.some(choice=>choice.value===id&&!choice.disabled))) {
   message('The planned drives no longer match the available inventory. Refresh and review disks.');return;
  }
  $('operationsTab').onclick();
  $('operation').value=proposal.type;
  $('operation').onchange();
  $('filesystem').value=proposal.filesystem;
  $('label').value=proposal.label;
  $('profile').value=proposal.profile;
  for(const check of choices)check.checked=proposal.diskIds.includes(check.value);
  message('Plan loaded. Generate an impact preview and confirm the exact drives before applying.');
 };
}
async function connect(){
 const refresh=++installerPlanRefresh;
 // A saved proposal is valid only alongside the current inventory. Do not
 // leave its button usable during a refresh or after an unsuccessful refresh.
 $('installerPlan').classList.add('hidden');
 $('loadInstallerPlan').disabled=true;
 $('loadInstallerPlan').onclick=null;
 try{await load(refresh);}catch(e){if(refresh===installerPlanRefresh)message(e.message);return;}
 if(!active()||refresh!==installerPlanRefresh)return;
 try{await loadInstallerPlan(refresh);}catch{ /* older appliances have no installer plan */ }
}
$('refresh').onclick=()=>connect();$('inventoryTab').onclick=()=>{$('overview').classList.remove('hidden');$('operations').classList.add('hidden');};$('operationsTab').onclick=()=>{$('overview').classList.add('hidden');$('operations').classList.remove('hidden');};
$('operation').onchange=()=>{const share=$('operation').value==='shares.replace';$('shareFields').classList.toggle('hidden',!share);$('volumeFields').classList.toggle('hidden',share);if($('operation').value==='pool.create')$('filesystem').value='btrfs';$('filesystem').disabled=$('operation').value==='pool.create';preview=null;$('previewSection').classList.add('hidden');};
$('previewButton').onclick=async()=>{try{const type=$('operation').value;const body=type==='shares.replace'?{type,shares:JSON.parse($('shares').value)}:{type,filesystem:$('filesystem').value,label:$('label').value,profile:$('profile').value,diskIds:[...$('diskChoices').querySelectorAll('input:checked')].map(e=>e.value)};preview=await api('/v1/preview',body);text('impact',JSON.stringify(preview.impact,null,2));$('confirmation').value='';$('confirmationLabel').classList.toggle('hidden',!preview.impact.confirmation);$('previewSection').classList.remove('hidden');$('approveButton').disabled=false;message('Preview ready. Review every affected device and configuration change.');}catch(e){message(e.message);}};
$('approveButton').onclick=async()=>{if(!preview)return;$('approveButton').disabled=true;try{const j=await api('/v1/jobs/'+preview.id+'/approve',{approvalHash:preview.approvalHash,confirmation:$('confirmation').value});displayJob(j);preview=null;watch(j.id);}catch(e){message(e.message);$('approveButton').disabled=false;}};
$('rollbackButton').onclick=async()=>{try{preview=await api('/v1/jobs/'+currentJob.id+'/rollback-preview',{});text('impact',JSON.stringify(preview.impact,null,2));$('confirmationLabel').classList.add('hidden');$('previewSection').classList.remove('hidden');$('approveButton').disabled=false;message('Review restoration impact before approval.');}catch(e){message(e.message);}};
$('cancelButton').onclick=async()=>{try{displayJob(await api('/v1/jobs/'+currentJob.id+'/cancel',{}));}catch(e){message(e.message);}};

connect();
const observer=new MutationObserver(()=>{if(!active()){streamController?.abort();observer.disconnect();}});observer.observe(document.body,{childList:true,subtree:true});
}
if(location.pathname==='/storage-operations.html')location.replace('/#storage');
