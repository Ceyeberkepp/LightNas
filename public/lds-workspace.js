// Dedicated LDS workspace. Development status is not a live cluster health check.
// No filesystem provisioning or destructive operations are enabled here.
export const LDS_SECTIONS = Object.freeze([
 ['Overview','Native LightNAS Distributed Storage','Engine components available in source; runtime deployment not verified.'],
 ['Pools & devices','Capacity, failure domains and RAID','Pool provisioning and device assignment are not yet connected to LDS.'],
 ['Nodes & cluster','Membership, quorum and placement','Consensus components exist; live cluster enrollment and failover are not qualified.'],
 ['Filesystems & mounts','Namespace and filesystem access','Read-only namespace contract exists; kernel mount driver is pending.'],
 ['Replication','Replica placement and recovery','Engine implements replica operations; live scheduling is not integrated.'],
 ['Erasure coding','Rust P/Q parity and stripe recovery','Experimental native parity backend; not qualified as disk RAID 5/6.'],
 ['Snapshots & recovery','Point-in-time data protection','Namespace snapshot operations exist; management and restore workflow pending.'],
 ['Integrity & scrub','Checksums and repair','Engine includes integrity and repair functions; live scrub scheduling pending.'],
 ['Performance','Throughput, latency and memory','Live LDS telemetry is not available.'],
 ['Tasks & events','Operation history and diagnostics','LDS task and event integration pending.'],
 ['Settings & security','Transport, access and resource limits','Cluster configuration and access management pending.']
]);
export function renderLdsWorkspace({pageHead,escapeHtml,canView}) {
 const links=[['storage','Storage inventory'],['pools','Existing pools'],['backups','Backups'],['logs','System logs']]
   .filter(([id])=>canView(id))
   .map(([id,label])=>'<button type="button" class="secondary" data-view-link="'+id+'">'+escapeHtml(label)+'</button>').join('');
 return pageHead('LDS · Distributed Storage','Native LightNAS enterprise storage workspace.',links)+
 '<section class="panel"><div class="panel-head"><div><span class="eyebrow">DEPLOYMENT STATUS</span><h2>Experimental development</h2><p>No live LDS cluster status is available. Existing storage pools are not automatically converted to LDS.</p></div></div><p>Do not use LDS for production data until the mount, durability and failover qualification is complete.</p></section>'+
 '<nav class="ln-context-links" aria-label="LDS sections">'+LDS_SECTIONS.map(([name],i)=>'<button type="button" data-lds-section="'+i+'">'+escapeHtml(name)+'</button>').join('')+'</nav>'+
 LDS_SECTIONS.map(([name,title,description],i)=>'<section class="panel" data-lds-panel="'+i+'"'+(i?' hidden':'')+'><div class="panel-head"><div><span class="eyebrow">'+escapeHtml(name)+'</span><h2>'+escapeHtml(title)+'</h2></div></div><p>'+escapeHtml(description)+'</p></section>').join('');
}
export function bindLdsWorkspace(root) {
 const buttons=[...root.querySelectorAll('[data-lds-section]')];
 const panels=[...root.querySelectorAll('[data-lds-panel]')];
 const select=index=>{
   buttons.forEach(button=>{const active=button.dataset.ldsSection===index;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');});
   panels.forEach(panel=>{panel.hidden=panel.dataset.ldsPanel!==index;});
 };
 buttons.forEach(button=>button.addEventListener('click',()=>select(button.dataset.ldsSection)));
 select('0');
}
