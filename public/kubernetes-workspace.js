const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const asList=value=>Array.isArray(value)?value:[];
const display=value=>value===null||value===undefined||value===''?'—':esc(value);
const chip=(text,tone='neutral')=>`<span class="ln-kube-chip" data-tone="${tone}">${esc(text)}</span>`;
const button=(action,label)=>`<button class="secondary" type="button" data-k8s-service="${action}">${label}</button>`;
function notices(data) {
 return `${data.notice?`<p class="module-note">${esc(data.notice)}</p>`:''}${data.error?`<p class="module-note" role="alert">${esc(data.error)}</p>`:''}`;
}
function setup(data) {
 const supported=data.supported===true;
 return `<div class="ln-kube-workspace"><section class="ln-kube-banner">
  <span class="ln-kube-kicker">K3s · Local Kubernetes</span><h2>${supported?'Set up Kubernetes':'Kubernetes unavailable on this appliance'}</h2>
  <p>${supported?'Create a single-node cluster or join an existing one.':`No bundled local K3s binary is available for ${display(data.architecture)}. This architecture still needs a compatible, tested runtime.`}</p>
  ${chip(supported?'Not installed':'Unsupported architecture')}
 </section>${notices(data)}${supported?`<div class="ln-kube-setup">
  <section class="ln-kube-card"><h3>Configure this node</h3>
   <form class="creation-form ln-kube-form" data-k8s-install>
    <label>Node role<select name="mode"><option value="server">Create single-node cluster</option><option value="agent">Join existing cluster</option></select></label>
    <fieldset data-k8s-role="server"><legend>Cluster networking</legend>
     <label>API bind address<input name="bindAddress" value="0.0.0.0"></label>
     <label>Pod network<input name="clusterCidr" value="10.242.0.0/16"></label>
     <label>Service network<input name="serviceCidr" value="10.243.0.0/16"></label>
    </fieldset>
    <fieldset data-k8s-role="agent" hidden><legend>Join credentials</legend>
     <label>Server HTTPS URL<input name="server" placeholder="https://cluster.local:6443"></label>
     <label>Secure join token<input name="token" type="password" autocomplete="new-password" placeholder="K10…"></label>
    </fieldset>
    <div class="form-error" role="alert"></div><button class="primary" type="submit">Review Kubernetes setup</button>
   </form></section>
   <aside class="ln-kube-card"><h3>Before you start</h3>
    <dl><div><dt>K3s build</dt><dd>${display(data.version)} · ${display(data.architecture)}</dd></div>
    <div><dt>Server minimum</dt><dd>4 GB total RAM · 2 cores</dd></div>
    <div><dt>Agent minimum</dt><dd>3 GB total RAM</dd></div></dl>
    <p class="muted">The base NAS retains its 2 GB target. Permit cluster API traffic only on the intended LAN. Existing firewall rules are preserved.</p>
   </aside>
  </div>`:''}</div>`;
}
const metric=(label,number,note)=>`<article class="ln-kube-metric"><span class="ln-kube-kicker">${label}</span><strong>${number}</strong><span class="muted">${note}</span></article>`;
function table(title,columns,rows,empty) {
 return `<section class="ln-kube-card"><h3>${title}</h3>${rows.length?
  `<div class="ln-kube-scroll" role="region" tabindex="0" aria-label="${title} table"><table><thead><tr>${columns.map(c=>`<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`:
  `<p class="ln-kube-empty muted">${empty}</p>`}</section>`;
}
const resource=name=>`<th scope="row"><strong>${display(name.name)}</strong><small>${display(name.namespace)}</small></th>`;
const deploymentControls=d=>`<div class="ln-kube-actions"><button class="secondary" type="button" data-k8s-scale data-name="${esc(d.name)}" data-namespace="${esc(d.namespace)}" data-replicas="${esc(d.replicas)}">Scale</button>
 <button class="secondary" type="button" data-k8s-restart data-name="${esc(d.name)}" data-namespace="${esc(d.namespace)}">Restart pods</button></div>`;
export function renderKubernetesWorkspace(data={}) {
 if(data.installed===false)return setup(data);
 if(data.installed!==true)return '<section class="ln-kube-banner"><h2>Kubernetes status unavailable</h2><p>Refresh to try reading the appliance status again.</p></section>'+notices(data);
 const online=data.running===true;
 const available=online&&!data.error&&!data.agentOnly;
 const inventory=key=>available?asList(data[key]):[];
 const nodes=inventory('nodes'),deployments=inventory('deployments'),pods=inventory('pods'),services=inventory('services');
 const count=(key,value)=>available&&Array.isArray(data[key])?value:'—';
 const empty=(key,message)=>available&&Array.isArray(data[key])?message:'Inventory unavailable.';
 return `<div class="ln-kube-workspace">
 <section class="ln-kube-banner ln-kube-live"><div><span class="ln-kube-kicker">K3s · Local Kubernetes</span><h2>Cluster overview</h2>
  <p>${chip(online?'Service running':data.running===false?'Service stopped':'Service state unknown',online?'ok':'warning')} <span>${display(data.architecture)} · Installed version ${display(data.installedVersion)}</span></p></div>
  <div class="ln-kube-actions" aria-label="K3s service controls">${button('start','Start')}${button('stop','Stop')}${button('restart','Restart')}</div>
 </section>${notices(data)}
 <div class="ln-kube-metrics" aria-label="Workload summary">
  ${metric('Ready nodes',count('nodes',nodes.filter(n=>n.ready).length+' / '+nodes.length),'Ready / reported')}
  ${metric('Deployments',count('deployments',deployments.length),'Reported workloads')}
  ${metric('Running pods',count('pods',pods.filter(p=>p.phase==='Running').length+' / '+pods.length),'Running / reported')}
  ${metric('Services',count('services',services.length),'Reported endpoints')}
 </div>
 <div class="ln-kube-inventory">
 ${table('Nodes',['Node','Architecture','Version','Readiness'],nodes.map(n=>`<tr><th scope="row">${display(n.name)}</th><td>${display(n.architecture)}</td><td>${display(n.version)}</td><td>${chip(n.ready?'Ready':'Not ready',n.ready?'ok':'warning')}</td></tr>`),empty('nodes','No nodes reported.'))}
 ${table('Deployments',['Workload','Ready / desired','Actions'],deployments.map(d=>`<tr>${resource(d)}<td>${display(d.ready)} / ${display(d.replicas)}</td><td>${deploymentControls(d)}</td></tr>`),empty('deployments','No deployments reported. Use your Kubernetes client to deploy workloads.'))}
 ${table('Pods',['Pod','Node','Phase','Restarts'],pods.map(p=>`<tr>${resource(p)}<td>${p.node?display(p.node):'Unscheduled'}</td><td>${chip(p.phase||'Unknown',p.phase==='Running'?'ok':p.phase==='Failed'||p.phase==='Pending'?'warning':'neutral')}</td><td>${display(p.restarts)}</td></tr>`),empty('pods','No pods reported.'))}
 ${table('Services',['Service','Type','Cluster IP','Ports'],services.map(s=>`<tr>${resource(s)}<td>${display(s.type)}</td><td>${display(s.clusterIP)}</td><td>${asList(s.ports).map(p=>esc(p.port+'/'+p.protocol)+(p.nodePort?' → '+esc(p.nodePort):'')).join(', ')||'—'}</td></tr>`),empty('services','No services reported.'))}
 </div></div>`;
}

export function syncKubernetesRole(form) {
 if(!form)return;
 const mode=form.elements.mode.value;
 for(const fields of form.querySelectorAll('[data-k8s-role]')){
  const active=fields.dataset.k8sRole===mode;
  fields.hidden=!active;
  fields.disabled=!active;
 }
}
