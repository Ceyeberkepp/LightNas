const el=id=>document.getElementById(id);
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
let inventory=[], tokenMode=false;
function show(n){for(let i=1;i<=3;i++){el(['connect-panel','scan-panel','review-panel'][i-1]).classList.toggle('hidden',i!==n);el('step'+i).classList.toggle('active',i===n)}}
function auth(){const source=el('source').value;const isProxmox=source==='proxmox';const passwordSupported=['proxmox','truenas','vmware'].includes(source);el('user-fields').classList.toggle('hidden',!passwordSupported||tokenMode);el('token-row').classList.toggle('hidden',passwordSupported&&!tokenMode);el('auth-toggle').classList.toggle('hidden',!passwordSupported);el('auth-toggle').textContent=tokenMode?'Use username and password':'Use API token instead';el('auth-help').textContent=isProxmox?'Proxmox: use server username/password or an API token. Passwords are used only for this scan and are not stored.':source==='redhat'?'Red Hat currently requires a locally exported inventory; remote SSH login is not yet supported.':source==='vmware'?'VMware: enter vCenter username/password or use an API session ID; TLS certificate validation is required.':'TrueNAS: use the same username and password as your TrueNAS dashboard, or switch to an API token. Trusted HTTPS is required.';el('ca-options').classList.toggle('hidden',source!=='truenas');el('scan').disabled=source==='redhat';}
el('inspect-certificate').onclick=async()=>{
 const status=el('certificate-result');status.textContent='Checking source HTTPS identity without sending credentials…';
 try {
  const source=el('source').value;
  const port=source==='proxmox'?8006:443;
  const result=await post('/api/migration/certificate/inspect',{host:el('host').value.trim(),port});
  status.textContent='Certificate: '+(result.subject||'unnamed')+' · SHA-256 '+result.sha256Fingerprint+
    ' · SAN: '+(result.subjectAlternativeName||'none')+' · Trust: '+(result.trustedBySystem?'system trusted':'not yet trusted')+
    '. This inspection is not approval. Independently confirm the fingerprint before trusting the source.';
 }catch(error){status.textContent=error.message;}
};
el('source').addEventListener('change',()=>{tokenMode=false;auth()});el('auth-toggle').onclick=()=>{tokenMode=!tokenMode;auth()};
async function post(path,data){const response=await fetch(path,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-LightNAS-Request':'1'},body:JSON.stringify(data)});const result=await response.json();if(!response.ok){const error=new Error(result.error||'Request failed');error.status=response.status;throw error;}return result;}
el('scan').onclick=async()=>{el('scan').disabled=true;el('connect-status').textContent='Connecting and scanning (read-only)…';try{const data={source:el('source').value,host:el('host').value.trim()};if(['proxmox','truenas','vmware'].includes(data.source)&&!tokenMode){data.username=el('username').value.trim();data.password=el('password').value;}else data.token=el('token').value;if(data.source==='truenas'&&el('ca-certificate').value.trim())data.caCertificate=el('ca-certificate').value.trim();const certificate=await post('/api/migration/certificate/inspect',{
 host:data.host,port:data.source==='proxmox'?8006:443
});
el('certificate-result').textContent='Detected certificate: '+(certificate.subject||'unnamed')+
 ' · SHA-256 '+certificate.sha256Fingerprint+' · SAN: '+(certificate.subjectAlternativeName||'none')+
 ' · System trust: '+(certificate.trustedBySystem?'verified':'untrusted');
if(!certificate.trustedBySystem&&!data.caCertificate){
 if(data.source!=='truenas')throw Error('This source certificate is not trusted. Configure its issuing CA before submitting credentials.');
 const accepted=window.confirm(
  'One-time certificate approval for TrueNAS '+data.host+'\\n\\n'+
  'SHA-256 fingerprint: '+certificate.sha256Fingerprint+'\\n'+
  'Certificate name: '+(certificate.subject||'none')+'\\n'+
  'SAN: '+(certificate.subjectAlternativeName||'none')+'\\n\\n'+
  'Compare this fingerprint with the certificate shown directly on TrueNAS over a trusted channel. '+
  'Only approve if it matches. Approval applies to this scan only and is not saved.'
 );
 if(!accepted)throw Error('Connection cancelled. No password was sent.');
 data.trustedFingerprint=certificate.sha256Fingerprint;
}
el('connect-status').textContent='Certificate checked; scanning source…';
let result;
try {result=await post('/api/migration/inspect',data);}
catch(error) {
 if(data.source!=='truenas'||error.status!==428)throw error;
 const code=window.prompt('TrueNAS requires two-factor authentication. Enter the current 6–10 digit code from your authenticator:');
 if(code===null)throw Error('Two-factor authentication cancelled. No migration started.');
 if(!/^[0-9]{6,10}$/.test(code.trim()))throw Error('Enter a valid 6–10 digit authenticator code.');
 data.otpToken=code.trim();
 try {result=await post('/api/migration/inspect',data);}
 finally {delete data.otpToken;}
}
resetMigrationMappings();inventory=result.items||[];const counts=result.counts||{};const coverage=result.coverage||{};el('scan-status').textContent='Found '+(counts.vm||0)+' VMs, '+(counts.container||0)+' containers, '+(counts.app||0)+' apps. Coverage: '+Object.entries(coverage).map(([k,v])=>k+' '+v).join(' · ');if(!inventory.length)throw Error('Connected, but no migration objects were returned');el('transfer-network-settings').checked=false;el('results').innerHTML='<table><thead><tr><th>Select</th><th>Workload</th><th>Type</th></tr></thead><tbody>'+inventory.map((x,i)=>'<tr><td><input aria-label="Select '+esc(x.name)+'" type="checkbox" data-workload="'+i+'" checked></td><td>'+esc(x.name)+'</td><td>'+esc(x.type)+(x.type==='network'?' (optional)':'')+'</td></tr>').join('')+'</tbody></table>';el('connect-status').textContent=inventory.length+' objects found';show(2);}catch(e){el('connect-status').textContent=e.message;el('connect-status').className='danger'}finally{el('password').value='';el('token').value='';el('scan').disabled=false;}};
let currentSelection=[];
let destinationPools=[];
async function loadDestinationPools(){
 const response=await fetch('/api/storage/pools',{credentials:'same-origin'});
 const result=await response.json();
 if(!response.ok)throw Error(result.error||'Could not load LightNAS destination pools');
 destinationPools=(result.pools||[]).filter(p=>p.online===true&&p.writable===true);
}
function compatiblePools(type){
 const content=type==='vm'?'images':type==='container'?'rootdir':type==='storage'||type==='share'?'files':null;
 if(!content)return [];
 return destinationPools.filter(p=>Array.isArray(p.content)&&p.content.includes(content));
}

const mappingById=Object.create(null);
const networkMappingById=Object.create(null);
let renderedNetworkIds=[], mappingReviewVersion=0;
function resetMigrationMappings(){
 mappingReviewVersion++;
 renderedNetworkIds=[];
 for(const mappings of [mappingById,networkMappingById])
  for(const key of Object.keys(mappings))delete mappings[key];
}
function localLinkNote(step){
 const data=step.localLinkEvidence;
 if(!data||data.scope!=='local-appliance')return '';
 const status={
  'inventory-unavailable':'Local interface inventory unavailable.',
  'interface-not-found':'Interface not found on this appliance.',
  'interface-down':'Interface is administratively down on this appliance.',
  'link-unconfirmed':'Interface exists locally; carrier is unconfirmed.',
  'interface-observed':'Interface and carrier observed locally.',
 };
 if(!Object.hasOwn(status,data.state))return '';
 const details=[
  Number.isInteger(data.mtu)?'MTU '+data.mtu:'',
  Number.isInteger(data.vlan)?'VLAN interface tag '+data.vlan:'',
 ].filter(Boolean);
 return '<span class="quiet" data-local-link-evidence>'+esc(status[data.state]+
  (details.length?' '+details.join(' · ')+'.':'')+' Switch configuration and guest reachability were not checked.')+'</span>';
}
function networkMappingField(step){
 return '<input type="text" data-network-mapping maxlength="32" autocomplete="off" aria-label="Proposed bridge or interface for '+
  esc(step.name)+'" value="'+esc(networkMappingById[step.id]||'')+'" placeholder="e.g. br-storage">'+
  '<span class="quiet">Proposal only. Network interface mapping requires a separate destination network check. Verify VLANs, isolation and connectivity before cutover.</span>'+localLinkNote(step);
}
function autoMapDestinationPool(poolId){
 const pool=destinationPools.find(p=>p.id===poolId);
 if(!pool)throw Error('Selected destination pool is unavailable');
 let mapped=0;
 for(const item of currentSelection){
  if(mappingById[item.id])continue;
  if(compatiblePools(item.type).some(p=>p.id===poolId)){
   mappingById[item.id]=poolId;
   mapped++;
  }
 }
 return mapped;
}

function renderMigrationPlan(result){
 renderedNetworkIds=result.steps.filter(step=>step.type==='network').map(step=>step.id);
 el('summary').textContent=result.steps.length+' selected · '+result.blockers.length+' compatibility blockers';
 el('plan').innerHTML='<table><thead><tr><th>Object</th><th>Type</th><th>Destination mapping</th><th>Status</th></tr></thead><tbody>'+
 result.steps.map((step,i)=>'<tr><td>'+esc(step.name)+'</td><td>'+esc(step.type)+'</td><td>'+
 (step.type==='app'?'Application-specific migration adapter required':step.type==='network'?networkMappingField(step):
 '<select data-mapping-index="'+i+'" aria-label="Destination pool for '+esc(step.name)+'"><option value="">Select an available LightNAS pool</option>'+compatiblePools(step.type).map(pool=>'<option value="'+esc(pool.id)+'"'+(mappingById[step.id]===pool.id?' selected':'')+'>'+esc(pool.name)+' ('+esc(pool.provider)+', '+Math.floor((pool.availableBytes||0)/1073741824)+' GiB free)</option>').join('')+'</select>')+
 '</td><td>'+esc(step.status==='needs-live-network-check'?'Needs live network check':step.status)+'</td></tr>').join('')+'</tbody></table>';
 el('plan').querySelectorAll('[data-mapping-index]').forEach(select=>select.addEventListener('change',async()=>{
  const item=currentSelection[Number(select.dataset.mappingIndex)];
  if(!item)return;
  mappingById[item.id]=select.value;
  if(select.value)autoMapDestinationPool(select.value);
  try{await checkMigrationMappings();}catch(error){el('review-status').textContent=error.message;}
 }));
 el('review-status').textContent=result.blockers.length?'Review mapping requirements before any transfer.':'Mappings recorded for review; no transfer has started.';
}
async function checkMigrationMappings(){
 const reviewVersion=++mappingReviewVersion;
 const inputs=[...el('plan').querySelectorAll('[data-mapping-index]')];
 const networkInputs=[...el('plan').querySelectorAll('[data-network-mapping]')];
 for(const input of inputs){
  const item=currentSelection[Number(input.dataset.mappingIndex)];
  if(item && (input.value.trim() || !mappingById[item.id]))mappingById[item.id]=input.value.trim();
 }
 for(const [index,input] of networkInputs.entries()){
  const id=renderedNetworkIds[index];
  if(id)networkMappingById[id]=input.value.trim();
 }
 const mappings=Object.create(null);
 for(const item of currentSelection){
  if(item.type==='network'){
   if(networkMappingById[item.id])mappings[item.id]={target:networkMappingById[item.id]};
   continue;
  }
  if(mappingById[item.id]&&!compatiblePools(item.type).some(pool=>pool.id===mappingById[item.id]))throw Error('Destination pool is not available or compatible for '+item.name);
  if(mappingById[item.id])mappings[item.id]={target:mappingById[item.id]};
 }
 const result=await post('/api/migration/plan',{source:el('source').value,items:currentSelection,mappings});
 if(reviewVersion===mappingReviewVersion)renderMigrationPlan(result);
}
el('review').onclick=async()=>{
 const includeNetwork=el('transfer-network-settings').checked;
 currentSelection=[...document.querySelectorAll('[data-workload]:checked')]
   .map(x=>inventory[Number(x.dataset.workload)]).filter(x=>includeNetwork||x.type!=='network');
 if(!currentSelection.length){el('scan-status').textContent='Select at least one item';return;}
 el('scan-status').textContent='Preparing destination compatibility plan…';
 try{await loadDestinationPools();await checkMigrationMappings();show(3);}catch(e){el('scan-status').textContent=e.message;}
};
el('plan').addEventListener('input',event=>{
 const input=event.target;
 if(!input.matches?.('[data-network-mapping]'))return;
 mappingReviewVersion++;
 input.parentElement?.querySelector('[data-local-link-evidence]')?.remove();
 el('review-status').textContent='Destination proposal changed. Run Check mappings to refresh the review.';
});
el('check-mappings').onclick=async()=>{
 el('check-mappings').disabled=true;
 try{await checkMigrationMappings();}catch(e){el('review-status').textContent=e.message;}
 finally{el('check-mappings').disabled=false;}
};
el('back1').onclick=()=>show(1);el('back2').onclick=()=>{mappingReviewVersion++;show(2)};el('advanced').onclick=()=>{location.href='/migration-center.html'};auth();
