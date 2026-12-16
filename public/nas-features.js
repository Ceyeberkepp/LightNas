import {createNativeS3BackupFlow, createNativeS3RecoveryFlow, nativeS3BackupVisible, nativeS3RecoveryVisible} from './s3-backup-ui.js';
import {approveStoragePreview} from './storage-mutation-client.js';
const q=(selector,root=document)=>root.querySelector(selector);
const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const size=value=>{const n=Number(value);if(!Number.isFinite(n))return e(value);return (n/1073741824).toFixed(2)+' GiB';};
let inventory,loading,loadedAt=0,selectedTask='',attentionOnly=false;
const offsiteCheckMessages=new Map([
 ['snapshot-verified','Offsite snapshot GUID matches now. No restore was run.'],
 ['snapshot-mismatch','The offsite snapshot GUID differs. Do not use it for recovery.'],
 ['profile-unavailable','Verify the saved SSH profile and pinned host key, then check again.'],
 ['not-verified','No verified snapshot is recorded for this destination.'],
 ['changed','The saved recovery point or profile changed during the check. Check again.'],
 ['unavailable','Check the offsite appliance, SSH access, and whether the snapshot still exists.'],
 ['busy','Another offsite check is already running. Try again when it finishes.'],
]);
function offsitePreviewMessage(result){
 switch(result?.state){
  case 'preview-only':
   return result.restoreExecuted===false&&result.destination?.existing===false&&
    result.destination?.mode==='new-unmounted-dataset'&&typeof result.source?.snapshot==='string'&&
    typeof result.destination.name==='string'
    ? 'Preview only: '+result.source.snapshot+' → '+result.destination.name+' (new and unmounted). No restore was run.'
    : 'Could not verify the proposed restore.';
  case 'remote-not-verified':
   return result.remoteState==='snapshot-verified'?'The offsite snapshot could not be verified for this preview.':
    (offsiteCheckMessages.get(result.remoteState)||'The offsite snapshot could not be verified for this preview.');
  case 'not-configured': return 'No recovery parent is configured on the appliance.';
  case 'not-verified': return offsiteCheckMessages.get('not-verified');
  case 'destination-exists': return 'That destination already exists. Choose a new name.';
  case 'overlap': return 'The proposed destination overlaps a replication source or target.';
  case 'changed': return 'The configuration or destination changed during the check. Preview again.';
  case 'local-unavailable': return 'Check that the configured recovery parent is available as a local ZFS filesystem.';
  default: return 'Could not verify the proposed restore.';
 }
}
function addOffsiteRecoveryControls(dialog,task,previewEnabled){
 const evidence=document.createElement('p');
 const verified=task.recovery?.state==='verified-at-backup';
 evidence.textContent=verified?'Offsite snapshot GUID matched when the backup ran. Current availability and restore have not been tested.':
  'No verified offsite snapshot is recorded for this destination.';
 evidence.setAttribute('role','status');
 dialog.append(evidence);
 if(!verified)return;
 const check=document.createElement('button');
 const preview=previewEnabled?document.createElement('button'):null;
 let pending=false;
 const run=async work=>{
  if(pending)return;
  pending=true;check.disabled=true;if(preview)preview.disabled=true;
  try{await work();}
  catch{evidence.textContent='Could not complete the offsite check. No restore was run.';}
  finally{pending=false;check.disabled=false;if(preview)preview.disabled=false;}
 };
 check.className='secondary';check.type='button';check.textContent='Recheck offsite snapshot';
 check.onclick=()=>run(async()=>{
  evidence.textContent='Checking the recorded snapshot using the pinned SSH connection…';
  const result=await api('/protection/offsite-check',{id:task.id});
  evidence.textContent=offsiteCheckMessages.get(result?.state)||'The current snapshot could not be verified.';
 });
 dialog.append(check);
 if(!preview)return;
 preview.className='secondary';preview.type='button';preview.textContent='Preview offsite restore';
 preview.onclick=()=>run(async()=>{
  const selection=await fieldsForm('Preview offsite restore',[{...text('name','New recovery dataset name'),
   pattern:'[A-Za-z0-9][A-Za-z0-9_.\\-]{0,63}',maxLength:64}],{},
   {description:'LightNAS checks the saved snapshot and a new, unmounted destination. This does not restore anything.',submitLabel:'Check proposed destination'});
  if(!selection)return;
  if(typeof selection.name!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(selection.name)){
   evidence.textContent='Enter one new dataset name, without slashes or spaces.';return;
  }
  evidence.textContent='Checking the offsite snapshot and proposed local dataset…';
  const result=await api('/protection/offsite-restore-preview',{id:task.id,name:selection.name});
  evidence.textContent=offsitePreviewMessage(result);
 });
 dialog.append(preview);
}
async function api(path,body){const response=await fetch('/api/storage/agent'+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-LightNAS-Request':'1'},...(body===undefined?{}:{body:JSON.stringify(body)})});const data=await response.json();if(!response.ok)throw Error(data.error||'Host operation unavailable');return data;}
async function load(force=false){if(!force&&inventory&&Date.now()-loadedAt<20000)return inventory;if(loading)return loading;loading=api('/features').then(data=>{inventory=data;loadedAt=Date.now();return data;}).finally(()=>{loading=null;});return loading;}
const button=(label,action,name='')=>`<button class="secondary" type="button" data-nf-action="${e(action)}" data-nf-name="${e(name)}">${e(label)}</button>`;
function openDialog(dialog){const body=document.createElement('div');body.className='dialog-body';body.append(...dialog.childNodes);dialog.append(body);dialog.classList.add('runtime-create-dialog');document.body.append(dialog);dialog.showModal();}
function formField(field,initial){
 const value=initial[field.name]??field.value??'';
 if(field.choices)return `<fieldset class="pool-disk-choices"><legend>${e(field.label)}</legend>${field.choices.map(choice=>`<label class="check"><input type="checkbox" name="${e(field.name)}" value="${e(choice.value)}" ${choice.disabled?'disabled':''}><span>${e(choice.label)}${choice.reason?`<small>${e(choice.reason)}</small>`:''}</span></label>`).join('')||'<p class="muted">No unused disks are available. Attach blank block disks to this appliance; mounted folders cannot be used to create a disk pool.</p>'}</fieldset>`;
 const control=field.options?`<select name="${e(field.name)}" ${field.required?'required':''}>${field.options.map(option=>{const [id,label]=Array.isArray(option)?option:[option,option];return `<option value="${e(id)}" ${String(value)===String(id)?'selected':''}>${e(label)}</option>`;}).join('')}</select>`:field.area?`<textarea name="${e(field.name)}" rows="5" ${field.required?'required':''}>${e(value)}</textarea>`:`<input name="${e(field.name)}" type="${field.type||'text'}" value="${e(value)}" ${field.required?'required':''} ${field.min!==undefined?'min="'+field.min+'"':''} ${field.max!==undefined?'max="'+field.max+'"':''} ${field.pattern?'pattern="'+e(field.pattern)+'"':''} ${field.maxLength?'maxlength="'+field.maxLength+'"':''} autocomplete="${field.type==='password'?'new-password':'off'}">`;
 return `<label>${e(field.label)}${control}${field.help?`<small>${e(field.help)}</small>`:''}</label>`;
}
function poolWizardHeader(title){
 return `<header class="pool-wizard-header"><div><span class="eyebrow">LIGHTNAS / STORAGE</span><h2 id="pool-wizard-title">${e(title)}</h2></div><ol class="pool-wizard-steps" aria-label="Pool setup progress"><li aria-current="step">1. Configure</li><li>2. Review &amp; confirm</li></ol></header>`;
}
function syncPoolSelection(dialog){
 const disks=[...dialog.querySelectorAll('input[name="diskIds"]:not(:disabled)')];
 const chosen=disks.filter(d=>d.checked).length;
 const summary=q('[data-disk-summary]',dialog);
 if(summary)summary.textContent=chosen+' of '+disks.length+' eligible disks selected';
 const clear=q('[data-clear-disks]',dialog);
 if(clear)clear.disabled=!chosen;
}
function fieldsForm(title,fields,initial={},options={}){
 const dialog=document.createElement('dialog');dialog.className='lightnas-dialog'+(options.pool?' pool-create-dialog':'');
 if(options.pool)dialog.setAttribute('aria-labelledby','pool-wizard-title');
 dialog.innerHTML=`${options.pool?poolWizardHeader(title):'<h2>'+e(title)+'</h2>'}${options.description?`<p class="muted">${e(options.description)}</p>`:''}<form class="creation-form">${options.pool?'<div class="pool-wizard-selection"><output aria-live="polite" data-disk-summary></output><button type="button" class="secondary" data-clear-disks>Clear selection</button></div>':''}${fields.map(field=>formField(field,initial)).join('')}<div class="form-error" role="alert"></div><div class="head-actions"><button class="primary" type="submit" ${options.disabled?'disabled':''}>${e(options.submitLabel||'Review impact')}</button><button class="secondary" type="button" data-cancel>Cancel</button></div></form>`;
 openDialog(dialog);
 if(options.pool){
  syncPoolSelection(dialog);
  dialog.addEventListener('change',()=>syncPoolSelection(dialog));
  q('[data-clear-disks]',dialog).onclick=()=>{
   for(const input of dialog.querySelectorAll('input[name="diskIds"]:not(:disabled)'))input.checked=false;
   syncPoolSelection(dialog);
  };
 }
 return new Promise(resolve=>{const done=value=>{dialog.close();dialog.remove();resolve(value);};q('[data-cancel]',dialog).onclick=()=>done(null);dialog.addEventListener('cancel',event=>{event.preventDefault();done(null);});q('form',dialog).onsubmit=event=>{
  event.preventDefault();if(options.disabled)return;const values=new FormData(event.currentTarget),input=Object.fromEntries(values);
  for(const field of fields)if(field.choices)input[field.name]=values.getAll(field.name);
  try{options.validate?.(input);done(input);}catch(error){q('.form-error',dialog).textContent=error.message;}
 };});
}
function poolDiskReason(disk,hardware){
 if(disk.system)return 'Operating system disk is protected';
 if(!disk.serial&&!disk.wwn)return 'No stable serial or WWN';
 if(!/^\/dev\/(sd[a-z]+|vd[a-z]+|nvme\d+n\d+)$/.test(disk.path))return 'Not a supported whole block disk';
 if(disk.readOnly||!Number.isSafeInteger(disk.size)||disk.size<1073741824)return 'Read-only or smaller than 1 GiB';
 if(['signatures','holders','children','mounts'].some(key=>!Array.isArray(disk[key])))return 'Disk safety inventory is incomplete';
 if(['signatures','holders','children','mounts'].some(key=>disk[key].length)||(hardware.filesystems||[]).some(fs=>fs.device===disk.path||fs.parent===disk.path||fs.devices?.includes(disk.path)))return 'Contains data, partitions, mounts or active dependents';
 return '';
}
function poolCreationInput(input){
 if(!/^[A-Za-z][A-Za-z0-9_-]{0,15}$/.test(input.label||''))throw Error('Pool name must start with a letter and contain 1–16 letters, numbers, dashes or underscores.');
 const profile=input.profile||'raid1';
 if(!['single','raid0','raid1','raid10'].includes(profile))throw Error('Unsupported RAID profile.');
 if(!Array.isArray(input.diskIds)||new Set(input.diskIds).size!==input.diskIds.length||input.diskIds.length<2||input.diskIds.length>16)throw Error('Select 2–16 different blank disks for a Btrfs pool.');
 if(profile==='raid10'&&(input.diskIds.length<4||input.diskIds.length%2!==0))throw Error('RAID10 requires an even number of at least four disks.');
 return {type:'pool.create',filesystem:'btrfs',profile,label:input.label,diskIds:input.diskIds};
}
async function createPool(){
 const hardware=await api('/inventory');const choices=(hardware.disks||[]).map(disk=>({value:disk.id,label:(disk.model||disk.path)+' · '+disk.path+' · '+size(disk.size),reason:poolDiskReason(disk,hardware),disabled:!!poolDiskReason(disk,hardware)}));
 const enabled=hardware.initializationEnabled===true,usable=choices.filter(choice=>!choice.disabled).length;
 const description=hardware.environment?.rawDiskAccess===false?'Raw disk initialization is disabled inside this guest. Add assigned mounted volumes through Storage inventory.':!enabled?'Disk creation is disabled by this host’s storage policy. Enable disk initialization on the host before creating a pool.':usable<2?'Attach at least two blank block disks to create a Btrfs RAID1 pool. Mounted folders and drives already in use are excluded.':'Select a Btrfs data layout for the selected blank disks. Review the exact devices and type the confirmation before initialization. Mount and register the pool under Storage afterward.';
 const input=await fieldsForm('Create pool',[{name:'label',label:'Pool name',required:true,pattern:'[A-Za-z][A-Za-z0-9_-]{0,15}',maxLength:16},{name:'diskIds',label:'Blank disks',choices},{name:'profile',label:'Data protection',options:[['raid1','RAID 1 · mirrored (recommended)'],['raid10','RAID 10 · striped mirrors, 4+ disks'],['raid0','RAID 0 · striped, no redundancy'],['single','JBOD · no redundancy']],help:'RAID 5/6 are not enabled until a supported backend is qualified. Capacity is estimated in the impact preview.'}],{profile:'raid1'},{description,pool:true,disabled:!enabled||usable<2,submitLabel:'Review pool creation',validate:poolCreationInput});
 if(!input)return;await operation(poolCreationInput(input));q('#content [data-action="refresh-storage"]')?.click();
 const dialog=document.createElement('dialog');dialog.className='lightnas-dialog';const status=document.createElement('p');status.textContent='Pool initialized. Mount it and register it under Storage to make its capacity available to LightNAS.';const close=document.createElement('button');close.className='secondary';close.textContent='Close';close.onclick=()=>{dialog.close();dialog.remove();};dialog.append(status,close);openDialog(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});
}

async function operation(input){const preview=await api('/preview',input);try{return await approveStoragePreview(preview);}finally{try{await load(true);}catch{loadedAt=0;}for(const node of document.querySelectorAll('[data-nf-root]'))node.remove();for(const node of document.querySelectorAll('[data-nf-loaded]'))delete node.dataset.nfLoaded;await enhance();}}
function datasetMarkup(zfs){return `<div class="section-heading"><div><span class="eyebrow">DATASETS</span><h2>ZFS datasets</h2></div><div class="head-actions">${button('Create dataset','dataset-create')}${button('Add volume','zvol-create')}</div></div><label>Search datasets<input data-nf-search placeholder="Dataset name or mount path"></label><div class="dataset-grid">${zfs.datasets.map(d=>`<article class="panel dataset-card" data-nf-dataset="${e(d.name)}"><div><span class="eyebrow">${e(d.type.toUpperCase())}</span><h3>${e(d.name)}</h3><p>${e(d.mountpoint)}</p></div><div class="dataset-stats"><span><b>${size(d.used)}</b><small>Used</small></span><span><b>${size(d.available)}</b><small>Available</small></span><span><b>${e(d.encryption==='off'?'Unencrypted':d.encryption)}</b><small>Encryption · ${e(d.keystatus)}</small></span></div><div class="head-actions">${button('Details','dataset-detail',d.name)}${button('Edit','dataset-edit',d.name)}${button('Take snapshot','snapshot',d.name)}</div></article>`).join('')}</div>`;}
function backupScheduleLabel(task){
 const state=task.timing?.scheduleState;
 if(!task.enabled||state==='disabled')return 'Disabled';
 if(state==='on-demand'||task.schedule?.frequency==='on-demand')return 'On demand';
 if(state==='awaiting-scheduler')return task.nextRun?'Estimated: '+task.nextRun:'Awaiting scheduler';
 if(state==='due')return 'Due: '+task.nextRun;
 return task.nextRun||'Awaiting scheduler';
}
function backupRetentionText(task){
 if(!['snapshot','replication'].includes(task.kind))return 'Snapshot retention does not apply to this job.';
 const review=task.runtime?.lastRetentionReview;
 if(review?.state==='deferred'&&Number.isSafeInteger(review.candidateCount)&&review.candidateCount>0){
  return 'Last successful run: automatic pruning was deferred; '+review.candidateCount+' candidate'+
   (review.candidateCount===1?' was':'s were')+' left in place.';
 }
 return 'No deferred pruning was recorded for the last successful run. The target is not an observed snapshot count.';
}
function backupRetentionLabel(task){
 if(!['snapshot','replication'].includes(task.kind))return 'Not applicable';
 return Number.isSafeInteger(task.retention)&&task.retention>0?'Target: '+task.retention+' snapshots':'Not configured';
}
function backupTimingText(task){
 const timing=task.timing||{};
 const recent=(task.runtime?.recentRuns||[]).map(entry=>entry.at+' · '+(entry.status==='succeeded'?'Succeeded':'Failed'));
 return 'Schedule: '+backupScheduleLabel(task)+'\nLatest status: '+(task.runtime?.status||'Not run')+
  '\nLast attempt: '+(timing.lastAttempt||'Not recorded')+'\nLast successful run: '+(timing.lastSuccess||'Not recorded')+
  '\nRetention: '+backupRetentionText(task)+'\nA successful job does not prove a restore has been tested.'+
  '\n\nRecent outcomes (UTC):\n'+(recent.length?recent.join('\n'):'None recorded.');
}
function backupNeedsAttention(task){
 return task.enabled&&(task.runtime?.status==='failed'||task.timing?.scheduleState==='due');
}
function backupAttentionSummary(tasks){
 const enabled=tasks.filter(task=>task.enabled);
 const failed=enabled.filter(task=>task.runtime?.status==='failed');
 const due=enabled.filter(task=>task.timing?.scheduleState==='due');
 const attention=enabled.filter(backupNeedsAttention);
 const noSuccess=enabled.filter(task=>task.timing&&!task.timing.lastSuccess);
 const awaiting=enabled.filter(task=>task.timing?.scheduleState==='awaiting-scheduler');
 if(!enabled.length)return 'No enabled backup jobs.';
 return attention.length+' need attention · '+failed.length+' latest attempts failed · '+due.length+
  ' due · '+noSuccess.length+' with no recorded success'+(awaiting.length?' · '+awaiting.length+' awaiting scheduler':'');
}
function protectionMarkup(data){const visible=attentionOnly?data.tasks.filter(backupNeedsAttention):data.tasks;const selected=visible.find(t=>t.id===selectedTask);if(!selected)selectedTask='';const control=(label,action)=>selected?button(label,action,selected.id):`<button class="secondary" type="button" disabled>${e(label)}</button>`;return `<div class="backup-toolbar" role="toolbar" aria-label="Protection jobs">${button('Add','task-add')}${control('Remove','task-delete')}${control('Edit','task-edit')}${control('Job Detail','task-detail')}${control('Run now','task-run')}<button class="secondary" type="button" data-nf-attention-filter aria-pressed="${attentionOnly}">Needs attention</button><span class="backup-toolbar-spacer"></span>${button('Cloud connection','cloud-remote')}${button('Check native S3','check-native-s3')}${nativeS3BackupVisible(window.LightNASOverview?.appliance)?button('Back up file to S3','run-native-s3'):''}${nativeS3RecoveryVisible(window.LightNASOverview?.appliance)?button('S3 recovery points','native-s3-recovery'):''}${button('Replication connection','replication-profile')}${button('Saved definitions','legacy-backups')}</div><div class="backup-table-wrap"><div class="backup-table" role="table"><div class="backup-row backup-head" role="row"><span>Enabled</span><span>Type</span><span>Schedule (UTC)</span><span>Next Run</span><span>Destination</span><span>Status</span><span>Retention</span><span>Source</span></div>${visible.map(t=>`<button class="backup-row backup-job-row${selectedTask===t.id?' selected':''}" type="button" role="row" data-nf-select="${e(t.id)}"><span>${t.enabled?'✓':'—'}</span><span>${e(t.kind)}</span><span>${e(t.schedule.frequency)} ${e(t.schedule.time||'')}</span><span>${e(backupScheduleLabel(t))}</span><span>${e(t.target||'local snapshots')}</span><span>${e(t.runtime.status||'not run')}</span><span>${e(backupRetentionLabel(t))}</span><span>${e(t.source)}</span></button>`).join('')||(attentionOnly?'<div class="backup-empty">No failed or due enabled jobs.</div>':'<div class="backup-empty">No protection jobs configured. Select Add to create a snapshot, rsync, cloud or replication job.</div>')}</div></div><div class="backup-status-line"><span>${e(backupAttentionSummary(data.tasks))}</span></div><div class="backup-status-line"><span>${data.tasks.length} executable protection policies · Copy preserves unrelated files; mirror requires deletion approval.</span></div><p class="muted">Cloud connections: ${data.cloudRemotes.map(r=>e(r.name)+' ('+e(r.provider)+')').join(', ')||'none'} · SSH profiles: ${data.replicationProfiles.map(p=>e(p.name)).join(', ')||'none'}</p>`;}

function certificatesMarkup(data){return `<section class="panel" data-nf-root><div class="panel-head"><div><span class="eyebrow">CERTIFICATES</span><h2>Certificates & signing requests</h2></div><div class="head-actions">${button('Import','cert-import')}${button('Create CSR','cert-csr')}${button('DNS authenticator','dns-profile')}${button('ACME certificate','cert-acme')}</div></div><p class="muted">Certificate/key storage and DNS validation. Issuing/importing a certificate does not change the active HTTP/TLS listener.</p><div class="storage-list">${data.certificates.map(c=>`<article class="storage-row"><div><h3>${e(c.name)}</h3><p>${e(c.subject)} · ${e(c.subjectAltName)}<br>From ${e(c.validFrom)} until ${e(c.validTo)} · ${c.expired?'EXPIRED':'valid'}</p></div></article>`).join('')||'<p class="muted">No certificates imported or issued.</p>'}${data.requests.map(c=>`<article class="storage-row"><div><h3>${e(c.name)} · Signing request</h3><p>${c.domains.map(e).join(', ')}</p></div>${button('Download CSR','csr-download',c.name)}</article>`).join('')}</div><p class="muted">DNS authenticators: ${data.dnsProfiles.map(p=>e(p.name)+' ('+e(p.provider)+')').join(', ')||'none'}</p></section>`;}
async function enhance(){
 const content=q('#content');if(!content||window.LightNASOverview?.appliance?.role!=='administrator'||window.LIGHTNAS_PRODUCT_MODE==='hypervisor')return;
 const pools=location.hash==='#pools',backups=location.hash==='#backups',settings=!!q('.totp-admin',content);if(!pools&&!backups&&!settings)return;
 const host=pools?(q('.dataset-workspace',content)||q('.pool-summary-grid',content)):backups?q('.backup-console',content):q('.totp-admin',content);
 if(backups && host && externalBackupVisible() && !q('[data-external-backup-card]',content)){
  host.insertAdjacentHTML('beforebegin',`<section class="panel" data-external-backup-card><div class="panel-head">
   <div><h2>External backups</h2><p class="muted">Check the contents of a sealed backup. This does not restore an application.</p></div>
   ${button('Browse sealed backups','external-backup-browse')} ${button('Verify by ID','external-backup-verify')}</div></section>`);
 }
 if(!host||host.dataset.nfLoaded)return;host.dataset.nfLoaded='loading';
 try{const data=await load();if(!content.isConnected||!content.contains(host))return;
  if(pools){let section=q('.dataset-workspace',content);if(!section){section=document.createElement('section');section.className='storage-workspace dataset-workspace';content.append(section);}section.innerHTML=data.zfs.available?datasetMarkup(data.zfs):`<div class="section-heading"><div><span class="eyebrow">DATASETS</span><h2>ZFS datasets</h2></div></div><p class="muted">${e(data.zfs.reason||'A functioning ZFS runtime and accessible datasets are required for dataset controls.')}</p>`;section.dataset.nfLoaded='1';}
  if(backups)host.innerHTML=protectionMarkup(data.protection);
  if(settings&&!q('[data-nf-root]',content))q('.totp-admin',content).insertAdjacentHTML('afterend',certificatesMarkup(data.certificates));
  host.dataset.nfLoaded='1';
 }catch(error){host.dataset.nfLoaded='failed';const note=document.createElement('p');note.className='muted';note.dataset.nfRoot='';note.textContent='Additional storage/security controls unavailable: '+error.message;content.append(note);}
}
const text=(name,label,required=true,help='')=>({name,label,required,help});
const number=(name,label,value=0)=>({name,label,type:'number',min:0,value});
async function addShare(){
 const hardware=await api('/inventory');
 const roots=Array.isArray(hardware.shareRoots)?hardware.shareRoots:[];
 if(!roots.length)throw Error('No approved share locations are available. Review storage first.');
 const selected=await fieldsForm('Share a folder',[{name:'protocol',label:'How will you connect?',options:[['smb','Windows / macOS / Linux (SMB)'],['nfs','Linux / virtualization (NFS)']] }],{}, {description:'Publish an existing data folder with explicit access permissions. This does not create users or change folder permissions.',submitLabel:'Continue'});
 if(!selected)return;
 const smb=selected.protocol==='smb';
 const fields=[
  {name:'name',label:'Share name',required:true,pattern:'[-a-zA-Z0-9_]{1,64}',maxLength:64},
  {name:'path',label:'Existing folder (absolute path)',required:true,help:'Approved locations: '+roots.join(', ')},
  {name:'readOnly',label:'Access level',options:[['true','Read only'],['false','Read and write']]},
  {name:'access',label:smb?'Allowed SMB usernames (comma-separated)':'Allowed client IPv4 networks (comma-separated CIDR)',required:true,help:smb?'Users must already have Unix and Samba credentials plus access to this directory.':'For example 192.168.1.0/24. Restrict access to trusted client networks.'}
 ];
 const input=await fieldsForm('Configure '+selected.protocol.toUpperCase()+' access',fields,{readOnly:'true'},{description:'Existing managed shares remain in place. Review the exact impact before applying.',submitLabel:'Review sharing'});
 if(!input)return;
 const access=input.access.split(',').map(value=>value.trim()).filter(Boolean);
 if(!access.length)throw Error('Specify at least one allowed user or client network.');
 const share={name:input.name,path:input.path,protocol:selected.protocol,readOnly:input.readOnly==='true',...(smb?{users:access}:{clients:access})};
 await operation({type:'shares.add',share});
 document.dispatchEvent(new Event('lightnas-shares-updated'));
}
function nativeS3ReviewDialog(title, rows, actionText){
 const dialog=document.createElement('dialog');dialog.className='lightnas-dialog';
 const heading=document.createElement('h2');heading.textContent=title;
 const details=document.createElement('dl');
 for(const [label,value] of rows){
  const name=document.createElement('dt');name.textContent=label;
  const text=document.createElement('dd');text.textContent=String(value);
  details.append(name,text);
 }
 const controls=document.createElement('div');controls.className='head-actions';
 const cancel=document.createElement('button');cancel.type='button';cancel.className='secondary';
 cancel.textContent=actionText?'Cancel':'Close';cancel.autofocus=true;
 cancel.onclick=()=>dialog.close('cancel');controls.append(cancel);
 if(actionText){
  const confirm=document.createElement('button');confirm.type='button';confirm.className='primary';
  confirm.textContent=actionText;confirm.onclick=()=>dialog.close('approved');controls.append(confirm);
 }
 dialog.append(heading,details,controls);
 return new Promise(resolve=>{
  dialog.addEventListener('close',()=>{resolve(dialog.returnValue==='approved');dialog.remove();},{once:true});
  openDialog(dialog);
 });
}
const nativeS3Active=()=>location.hash==='#backups'&&nativeS3BackupVisible(window.LightNASOverview?.appliance);
async function nativeS3Request(path,input,format){
 const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-LightNAS-Request':'1'},body:JSON.stringify(input)});
 if(!response.ok){
  const result=await response.json().catch(()=>({}));
  throw Error(result.error||'The native S3 operation could not run.');
 }
 return format==='blob'?response.blob():response.json();
}
const runNativeS3Backup=createNativeS3BackupFlow({
 active:nativeS3Active,request:nativeS3Request,
 async selectSource(){
  const input=await fieldsForm('Back up a file to S3', [{name:'path',label:'File path inside the approved source folder',required:true,maxLength:1024}], {},
   {description:'Choose one file relative to the configured backup folder. No data is sent until you approve the review.',submitLabel:'Review backup'});
  return input?.path;
 },
 reviewBackup:({path,size,expiresAt,destination})=>nativeS3ReviewDialog('Review native S3 backup',[
  ['Source file',path],['Size (bytes)',size],['S3 endpoint',destination.endpoint],['Bucket',destination.bucket],
  ['Backup prefix',destination.prefix],['Signing region',destination.region],
  ['Review expires',new Date(expiresAt).toLocaleTimeString()],
 ], 'Run this backup'),
 showComplete:({recoveryPointId})=>nativeS3ReviewDialog('Native S3 backup verified',[['Recovery point',recoveryPointId]]),
});
const openNativeS3Recovery=createNativeS3RecoveryFlow({
 active:()=>location.hash==='#backups'&&nativeS3RecoveryVisible(window.LightNASOverview?.appliance),request:nativeS3Request,
 async choosePoint(points){
  const input=await fieldsForm('Native S3 recovery points',[{name:'id',label:'Recovery point',options:points.map(point=>
   [point.id,new Date(point.createdAt).toLocaleString()+' · '+point.id]),required:true}],{},{submitLabel:'Browse files'});
  return input?.id;
 },
 async chooseFile(files){
  if(!files.length){await nativeS3ReviewDialog('Native S3 recovery',[['Files','No files in this recovery point.']]);return;}
  const input=await fieldsForm('Verify or download an S3 file',[{name:'path',label:'File',options:files.map(file=>
   [file.path,file.path+' · '+file.size+' bytes']),required:true},
   {name:'mode',label:'Action',options:[['verify','Verify only'],['download','Download verified file']]}],{},
   {description:'Verify only sends no file to your browser. Files over 32 MiB require operator recovery to private staging.',submitLabel:'Continue'});
  return input;
 },
 showVerified:file=>nativeS3ReviewDialog('S3 file verified',[['File',file.path],['Bytes checked',String(file.size)]]),
 showEmpty:()=>nativeS3ReviewDialog('Native S3 recovery',[['Recovery points','None for the configured destination.']]),
 saveFile(blob,name){
  const url=URL.createObjectURL(blob);const link=document.createElement('a');
  link.href=url;link.download=name;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 },
});
async function checkNativeS3(){
 const response=await fetch('/api/backups/s3/check',{method:'POST',headers:{'Content-Type':'application/json','X-LightNAS-Request':'1'},body:'{}'});
 const result=await response.json();
 if(!response.ok)throw Error(result.error||'S3 destination check could not run.');
 const messages={
  'not-configured':'No native S3 destination is configured on the appliance.',
  'invalid-configuration':'The appliance’s native S3 configuration is incomplete or invalid.',
  reachable:'Bucket is reachable. Upload and restore permissions were not tested.',
  'access-unverified':'Bucket access could not be verified. Check the bucket, credentials and permissions.',
  'region-mismatch':'The bucket reported a different signing region: '+result.region+'.',
  unreachable:'The appliance could not reach the S3 endpoint.',
  busy:'Another S3 check is still running.',
 };
 const dialog=document.createElement('dialog');dialog.className='lightnas-dialog';
 const title=document.createElement('h2');title.textContent='Native S3 destination';
 const status=document.createElement('p');status.textContent=messages[result.state]||'Unexpected response from the S3 endpoint.';
 const close=document.createElement('button');close.className='secondary';close.type='button';close.textContent='Close';
 dialog.append(title,status,close);close.onclick=()=>dialog.close();
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 openDialog(dialog);
}
const externalBackupVisible=()=>window.LightNASOverview?.appliance?.role==='administrator' &&
 window.LightNASOverview.appliance.externalBackupRecovery===true;
const sealedBackupId=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
async function browseExternalBackups(){
 if(location.hash!=='#backups'||!externalBackupVisible())return;
 const response=await fetch('/api/backups/external/list',{method:'POST',headers:{'X-LightNAS-Request':'1'}});
 const result=await response.json().catch(()=>({}));
 if(!response.ok || !Array.isArray(result.entries))throw Error(result.error||'Could not load sealed backups.');
 if(location.hash!=='#backups'||!externalBackupVisible())return;
 const points=result.entries.slice(0,50).filter(entry=>typeof entry?.bundleId==='string' &&
  sealedBackupId.test(entry.bundleId) && Number.isSafeInteger(entry.indexedAtMs) && Math.abs(entry.indexedAtMs)<=8640000000000000);
 if(!points.length){
  await nativeS3ReviewDialog('Sealed external backups',[['List',result.limited?
    'No backups found in this limited list. Use Verify by ID.':'No indexed backups found.']]);
  return;
 }
 const date=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
 const selection=await fieldsForm('Sealed external backups',[{
  name:'bundleId',label:'Backup',required:true,options:[['','Choose a backup'],...points.map(entry=>
    [entry.bundleId,date.format(entry.indexedAtMs)+' · '+entry.bundleId])],
 }],{},{
  description:'Listed by index time. Backup contents are not checked until you verify.'+
   (result.limited?' List limited. Use Verify by ID if a backup is missing.':''),
  submitLabel:'Verify backup',
 });
 if(selection && points.some(entry=>entry.bundleId===selection.bundleId))await verifyExternalBackup(selection.bundleId);
}
async function verifyExternalBackup(bundleId){
 if(location.hash!=='#backups'||!externalBackupVisible())return;
 const selection=bundleId?{bundleId}:await fieldsForm('Verify external backup',[{
   name:'bundleId',label:'Sealed backup bundle ID',required:true,maxLength:36,
   pattern:'[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}',
 }],{},{
   description:'Check a backup already sealed by this appliance. No file is downloaded or restored.',
   submitLabel:'Verify backup',
 });
 if(!selection || location.hash!=='#backups'||!externalBackupVisible())return;
 const response=await fetch('/api/backups/external/verify',{method:'POST',
   headers:{'Content-Type':'application/json','X-LightNAS-Request':'1'},
   body:JSON.stringify({bundleId:String(selection.bundleId||'').trim().toLowerCase()}),
 });
 const result=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(result.error||'Could not verify the sealed external backup.');
 if(result.state!=='sealed-copy-reverified' || result.restoreTested!==false ||
    !Number.isSafeInteger(result.artifactCount)||!Number.isSafeInteger(result.totalBytes)){
   throw Error('No verified backup result was returned.');
 }
 if(location.hash==='#backups'&&externalBackupVisible()){
   await nativeS3ReviewDialog('External backup verified',[
     ['Bundle',result.bundleId],['Artifacts checked',String(result.artifactCount)],
     ['Bytes checked',String(result.totalBytes)],['Application restore','Not tested'],
   ]);
 }
}
async function action(kind,name){
 if(kind==='check-native-s3')return checkNativeS3();
 if(kind==='run-native-s3')return runNativeS3Backup();
 if(kind==='native-s3-recovery')return openNativeS3Recovery();
 if(kind==='external-backup-browse')return browseExternalBackups();
 if(kind==='external-backup-verify')return verifyExternalBackup();
 if(kind==='pool-create')return createPool();
 if(kind==='share-add')return addShare();
 const data=await load();const parents=data.zfs.datasets.filter(d=>d.type==='filesystem').map(d=>[d.name,d.name]);let input;
 if(kind==='dataset-create'||kind==='zvol-create'){
  if(!data.zfs.available)throw Error(data.zfs.reason||'A functioning ZFS runtime is required to create datasets.');
  if(!parents.length)throw Error('Create or import a ZFS pool with a mounted parent dataset before creating a dataset or block volume.');
  const volume=kind==='zvol-create';input=await fieldsForm(volume?'Add block volume':'Create dataset',[{name:'parent',label:'Parent dataset',options:parents},text('name','Name'),...(volume?[]:[{name:'preset',label:'Preset',options:[['generic','Generic'],['smb','SMB'],['apps','Apps'],['multiprotocol','Multiprotocol']]}]),...(volume?[number('sizeGiB','Volume size (GiB)',10),{name:'sparse',label:'Provisioning',options:[['false','Reserve full size'],['true','Sparse']]}]:[{name:'compression',label:'Compression',options:['lz4','zstd','gzip','off']},number('quotaGiB','Quota (GiB); zero means unlimited')])]);if(!input)return;if(volume)input.sparse=input.sparse==='true';input.type=volume?'zvol.create':'dataset.create';
 }else if(kind==='dataset-detail'){
  const d=await api('/dataset?name='+encodeURIComponent(name));const dialog=document.createElement('dialog');dialog.className='lightnas-dialog';dialog.innerHTML=`<h2>${e(name)}</h2><div class="dataset-stats">${['sync','compression','compressratio','atime','dedup','casesensitivity','encryption','keystatus','quota','refquota','reservation'].map(key=>`<span><b>${e(d[key])}</b><small>${e(key)}</small></span>`).join('')}</div><p>Data written: ${size(d.referenced)} · Children: ${size(d.usedbychildren)} · Snapshots: ${size(d.usedbysnapshots)} · Free: ${size(d.available)}</p><p>Path: ${e(d.mountpoint)}</p><div class="head-actions">${button('User/group quotas','quota',name)}${button('Permissions','permissions',name)}${button('Take snapshot','snapshot',name)}</div><h3>Snapshots</h3>${d.snapshots.map(s=>`<p>${e(s.name)} · ${size(s.used)}</p>`).join('')||'<p>None</p>'}<h3>Usage</h3><pre>${e(JSON.stringify(d.usage,null,2))}</pre><h3>Permissions</h3><pre>${e(d.permissions?JSON.stringify(d.permissions,null,2):'Not a mounted filesystem')}</pre><h3>User/group quotas</h3><pre>${e(JSON.stringify({users:d.userQuotas,groups:d.groupQuotas},null,2))}</pre><p class="muted">Dataset presets do not automatically publish SMB/NFS shares. Configure shares through the existing approved sharing workflow.</p><button class="secondary" type="button" data-close>Close</button>`;openDialog(dialog);q('[data-close]',dialog).onclick=()=>{dialog.close();dialog.remove();};dialog.addEventListener('close',()=>dialog.remove(),{once:true});return;
 }else if(kind==='dataset-edit'){
  input=await fieldsForm('Edit dataset property',[{name:'property',label:'Property',options:['compression','quota','refquota','reservation','sync','atime','dedup','readonly']},text('value','Value',true,'Compression: off/lz4/zstd/gzip; quota: 100G or none; sync: standard/always; toggles: on/off')]);if(!input)return;input={...input,type:'dataset.update',dataset:name};
 }else if(kind==='quota'){
  input=await fieldsForm('Dataset user/group quota',[{name:'kind',label:'Account kind',options:['user','group']},text('subject','Existing Unix account'),number('quotaGiB','Quota GiB; zero means unlimited')]);if(!input)return;input={...input,type:'dataset.quota',dataset:name};
 }else if(kind==='permissions'){
  const d=await api('/dataset?name='+encodeURIComponent(name));input=await fieldsForm('Directory permissions',[number('uid','Owner UID',d.permissions?.uid),number('gid','Group GID',d.permissions?.gid),text('mode','Unix mode',true,'Only the selected directory changes; no recursive edits.')],{mode:d.permissions?.mode?.slice(-3)||'770'});if(!input)return;input={...input,type:'dataset.permissions',dataset:name};
 }else if(kind==='snapshot'){
  input=await fieldsForm('Take snapshot',[text('name','Snapshot name')],{name:'manual-'+Date.now()});if(!input)return;input={...input,type:'snapshot.create',dataset:name};
 }else if(kind==='task-add'||kind==='task-edit'){
  const task=data.protection.tasks.find(t=>t.id===name);input=await fieldsForm('Protection task',[text('id','Task name'),{name:'kind',label:'Task kind',options:['snapshot','rsync','cloud','replication']},text('source','Source dataset or absolute data path'),text('target','Target directory, remote:path or ZFS parent',false),{name:'profile',label:'SSH profile (replication only)',options:[['','None'],...data.protection.replicationProfiles.map(p=>[p.name,p.name])]},number('retention','Snapshots to retain',7),{name:'mode',label:'Copy mode (rsync/cloud only)',options:[['copy','Copy; preserve unrelated files'],['mirror','Mirror; delete destination-only files']]},{name:'direction',label:'Cloud direction',options:[['push','Upload to cloud'],['pull','Download from cloud']]},{name:'frequency',label:'Schedule (UTC)',options:['on-demand','hourly','daily','weekly']},text('time','UTC time HH:MM',false),{name:'weekday',label:'Weekday',options:[['0','Sunday'],['1','Monday'],['2','Tuesday'],['3','Wednesday'],['4','Thursday'],['5','Friday'],['6','Saturday']]},{name:'enabled',label:'Status',options:[['true','Enabled'],['false','Disabled']]}],task?{...task,...task.schedule,enabled:String(task.enabled)}:{time:'04:00'});if(!input)return;input={...input,type:'protection.task.save',enabled:input.enabled==='true',schedule:{frequency:input.frequency,time:input.time,weekday:Number(input.weekday)}};delete input.frequency;delete input.time;delete input.weekday;
 }else if(kind==='legacy-backups'){const response=await fetch('/api/backups/jobs');const saved=await response.json();if(!response.ok)throw Error(saved.error||'Saved definitions unavailable');const dialog=document.createElement('dialog');dialog.className='lightnas-dialog';const p=document.createElement('p');p.textContent='These saved legacy definitions are preserved. They do not execute backups; configure an approved protection task to run them.';const details=document.createElement('pre');details.textContent=JSON.stringify(saved.jobs||[],null,2);const close=document.createElement('button');close.className='secondary';close.textContent='Close';close.onclick=()=>{dialog.close();dialog.remove();};dialog.append(p,details,close);openDialog(dialog);return;
 }else if(kind==='task-detail'){const task=data.protection.tasks.find(t=>t.id===name);const dialog=document.createElement('dialog');dialog.className='lightnas-dialog';if(task?.kind==='replication')addOffsiteRecoveryControls(dialog,task,data.protection.offsiteRestorePreviewEnabled);const details=document.createElement('pre');details.textContent=backupTimingText(task)+'\n\n'+JSON.stringify(task,null,2);const close=document.createElement('button');close.className='secondary';close.textContent='Close';close.onclick=()=>{dialog.close();dialog.remove();};dialog.append(details,close);openDialog(dialog);return;
 }else if(kind==='task-run'||kind==='task-delete'){input={type:kind==='task-run'?'protection.run':'protection.task.delete',id:name};
 }else if(kind==='cloud-remote'){
  input=await fieldsForm('Cloud backup connection',[text('name','Connection name'),{name:'provider',label:'Provider',options:[['s3','S3-compatible storage'],['drive','Google Drive'],['googlephotos','Google Photos'],['dropbox','Dropbox'],['azureblob','Azure Blob'],['b2','Backblaze B2'],['tardigrade','Storj']]},{name:'credentials',label:'Provider credentials JSON',area:true,required:true,help:'S3: provider/access_key_id/secret_access_key/region/endpoint; Drive/Dropbox: token; Google Photos: token/client_id/client_secret (Google API limits apply); Azure: account/key; B2: account/key; Storj: access_grant. Credentials stay on the host.'}]);if(!input)return;input={type:'cloud.remote.save',name:input.name,provider:input.provider,private:{credentials:JSON.parse(input.credentials)}};
 }else if(kind==='replication-profile'){
  input=await fieldsForm('SSH replication connection',[text('name','Profile name'),text('host','Remote hostname/IP'),text('user','SSH Unix user'),number('port','SSH port',22),{name:'privateKey',label:'Unencrypted SSH private key',area:true,required:true},{name:'hostKey',label:'Pinned server host key',area:true,required:true,help:'Algorithm and base64 public key. Strict host checking is always enabled.'}]);if(!input)return;input={...input,type:'replication.profile.save',private:{privateKey:input.privateKey,hostKey:input.hostKey}};delete input.privateKey;delete input.hostKey;
 }else if(kind==='cert-import'){
  input=await fieldsForm('Import certificate',[text('name','Certificate name'),{name:'certificate',label:'PEM certificate chain',area:true,required:true},{name:'privateKey',label:'Matching unencrypted PEM private key',area:true,required:false,help:'Leave empty when importing a signed CSR created here under the same certificate name.'}]);if(!input)return;input={type:'certificate.import',name:input.name,private:{certificate:input.certificate,privateKey:input.privateKey}};
 }else if(kind==='cert-csr'||kind==='cert-acme'){
  const acme=kind==='cert-acme';input=await fieldsForm(acme?'Request ACME certificate':'Create signing request',[text('name','Certificate name'),text('domains','Domains (comma-separated)'),...(acme?[text('email','ACME account email'),{name:'profile',label:'DNS authenticator',options:data.certificates.dnsProfiles.map(p=>[p.name,p.name])}]:[])]);if(!input)return;input={...input,type:acme?'certificate.acme':'certificate.csr',domains:input.domains.split(',').map(v=>v.trim()).filter(Boolean)};
 }else if(kind==='dns-profile'){
  input=await fieldsForm('ACME DNS authenticator',[text('name','Profile name'),{name:'apiToken',label:'Scoped Cloudflare DNS API token',type:'password',required:true,help:'DNS edit permission for only the required zone.'}]);if(!input)return;input={type:'dns.profile.save',name:input.name,provider:'cloudflare',private:{apiToken:input.apiToken}};
 }else if(kind==='csr-download'){
  const result=await api('/csr?name='+encodeURIComponent(name));const url=URL.createObjectURL(new Blob([result.csr],{type:'application/pkcs10'}));const a=document.createElement('a');a.href=url;a.download=name+'.csr';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);return;
 }else return;
 await operation(input);
}
function toggleBackupAttention(panel){
 if(!panel||!inventory?.protection)return;
 attentionOnly=!attentionOnly;
 panel.innerHTML=protectionMarkup(inventory.protection);
 q('[data-nf-attention-filter]',panel)?.focus();
}
document.addEventListener('click',event=>{
 const filter=event.target.closest('[data-nf-attention-filter]');
 if(filter){toggleBackupAttention(filter.closest('.backup-console'));return;}
 const row=event.target.closest('[data-nf-select]');if(row){selectedTask=row.dataset.nfSelect;const console=q('.backup-console');if(console&&inventory)console.innerHTML=protectionMarkup(inventory.protection);return;}const target=event.target.closest('[data-nf-action]');if(!target)return;target.disabled=true;action(target.dataset.nfAction,target.dataset.nfName).catch(error=>{const dialog=document.createElement('dialog');dialog.className='lightnas-dialog';const p=document.createElement('p');p.textContent=error.message;const close=document.createElement('button');close.className='secondary';close.textContent='Close';close.onclick=()=>{dialog.close();dialog.remove();};dialog.append(p,close);openDialog(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});}).finally(()=>{target.disabled=false;});});
document.addEventListener('input',event=>{if(!event.target.matches('[data-nf-search]'))return;const search=event.target.value.toLowerCase();for(const node of document.querySelectorAll('[data-nf-dataset]'))node.hidden=!node.textContent.toLowerCase().includes(search);});
const observer=new MutationObserver(()=>{enhance();});observer.observe(document.body,{childList:true,subtree:true});window.addEventListener('hashchange',()=>{const content=q('#content');if(content)delete content.dataset.nfLoaded;enhance();});enhance();

// Existing refresh controls also invalidate the agent's extra resource cache.
document.addEventListener('click',event=>{if(event.target.closest('[data-action="refresh-storage"]'))loadedAt=0;},true);

// Poll only the lightweight job registry while the backup screen is visible.
let protectionPolling=false;setInterval(async()=>{if(protectionPolling||document.hidden||location.hash!=='#backups'||!inventory)return;const panel=q('.backup-console');if(!panel?.dataset.nfLoaded)return;protectionPolling=true;try{inventory.protection=await api('/protection');if(panel.isConnected)panel.innerHTML=protectionMarkup(inventory.protection);}catch{}finally{protectionPolling=false;}},5000);
