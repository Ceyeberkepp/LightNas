import {createDashboardNodeSidebar} from './dashboard-node-sidebar.js';

const nav=document.querySelector('#nav'), anchor=nav?.querySelector('[data-view="home"]');
const consoleRoot=document.querySelector('#console'), content=document.querySelector('#content');
const labels={vms:'Virtual machines',containers:'Containers',apps:'Installed apps'};
if(anchor&&consoleRoot&&content){
  let sidebar, section, panel, detail, scope, data, request, timer, identity, lastView;
  const make=(tag,text)=>{
    const el=document.createElement(tag);
    if(text!==undefined)el.textContent=text;
    return el;
  };
  function clear(){
    data=undefined;detail?.remove();detail=undefined;
    sidebar?.render(null);panel?.remove();panel=undefined;
  }
  function teardown(){
    clear();
    request?.abort();request=undefined;
    clearInterval(timer);timer=undefined;
    sidebar?.dispose();sidebar=undefined;
    section?.remove();section=undefined;
    scope=undefined;identity=undefined;lastView=undefined;
  }
  function details(item){
    detail?.remove();
    const nodeName=item.nodeName;
    detail=make('dialog');
    detail.setAttribute('aria-label','Read-only workload details');
    const close=make('button','Close');close.type='button';
    close.onclick=()=>detail?.close();
    detail.append(make('h2',item.name),make('p','Node: '+nodeName),make('p','ID: '+item.id),close);
    detail.addEventListener('close',()=>{detail?.remove();detail=undefined;},{once:true});
    document.body.append(detail);detail.showModal();
  }
  function renderPanel(){
    panel?.remove();panel=undefined;
    if(data?.availability!=='enabled')return;
    const view=content.dataset.currentView;
    if(view!=='home'&&!Object.hasOwn(labels,view))return;
    const heading=view==='home'?'Dashboard node inventory':'All nodes: '+labels[view];
    const state=view==='home'?data.dashboard:data.global;
    if(!state?.workloads)return;
    panel=make('section');
    panel.className='panel';
    panel.id='cluster-workspace-preview';
    panel.setAttribute('aria-label',heading);
    panel.append(make('h2',heading));
    panel.append(make('p','Read-only preview. Existing local controls have not changed.'));
    if(!state.complete)panel.append(make('p','Some node inventory is unavailable or out of date.'));
    const kinds=view==='home'?Object.keys(labels):[view];
    for(const kind of kinds){
      const items=state.workloads[kind];
      if(!Array.isArray(items))continue;
      if(view==='home')panel.append(make('h3',labels[kind]));
      if(!items.length){panel.append(make('p','No current entries'));continue;}
      const rows=make('ul'), more=make('button','Show more '+labels[kind]);
      more.type='button';let offset=0;
      function add(){
        for(const item of items.slice(offset,offset+40)){
          const row=make('li'), button=make('button',item.name+' · '+item.nodeName);
          button.type='button';button.addEventListener('click',()=>details(item));row.append(button);rows.append(row);
        }
        offset+=40;more.hidden=offset>=items.length;
      }
      more.addEventListener('click',add);add();panel.append(rows,more);
    }
    content.prepend(panel);
  }
  function currentIdentity(){
    const appliance=window.LightNASOverview?.appliance;
    return !consoleRoot.classList.contains('hidden')&&appliance?.clusterWorkspacePreview===true&&
      typeof appliance.username==='string'?appliance.username:undefined;
  }
  async function load(){
    if(identity!==currentIdentity()||!identity){teardown();return;}
    request?.abort();
    const controller=new AbortController();
    request=controller;
    try{
      const params=new URLSearchParams();
      if(scope){params.set('kind',scope.kind);if(scope.id)params.set('id',scope.id);}
      const response=await fetch('/api/admin/cluster-preview/workspace'+(params.size?'?'+params:''),{
        cache:'no-store',credentials:'same-origin',signal:controller.signal
      });
      const next=response.ok?await response.json():null;
      if(request!==controller||identity!==currentIdentity())return;
      if(next?.availability!=='enabled'){clear();return;}
      detail?.remove();detail=undefined;
      data=next;scope=next.dashboard?.scope;
      sidebar.render(next);renderPanel();
    }catch{if(request===controller)clear();}
  }
  let enrollmentPanel, enrollmentRead;
  function clearEnrollment(){
    enrollmentRead?.abort();enrollmentRead=undefined;
    enrollmentPanel?.remove();enrollmentPanel=undefined;
  }
  async function refreshEnrollment(){
    clearEnrollment();
    const owner=currentIdentity();
    if(!owner||content.dataset.currentView!=='admin')return;
    const controller=new AbortController();enrollmentRead=controller;
    try{
      const settings={cache:'no-store',credentials:'same-origin',signal:controller.signal};
      const [response,inventory]=await Promise.all([
        fetch('/api/admin/cluster-preview/enrollments',settings),
        fetch('/api/admin/cluster-preview/workspace',settings)
      ]);
      if(!response.ok||!inventory.ok)return;
      const [{nodes},workspace]=await Promise.all([response.json(),inventory.json()]);
      if(workspace.availability!=='enabled'||!Array.isArray(workspace.global?.nodes))return;
      const freshIds=new Set(workspace.global.nodes.filter(node=>node?.inventory==='fresh').map(node=>node.nodeId));
      if(enrollmentRead!==controller||currentIdentity()!==owner||content.dataset.currentView!=='admin'||!Array.isArray(nodes))return;
      const panel=make('section');panel.className='panel';panel.setAttribute('aria-label','Cluster enrollment status');
      panel.append(make('h2','Cluster enrollment status'),make('p','Enrollment authorizes signed reports. It does not activate remote management or mean a node is online.'));
      const list=make('ul');
      const states={'not-enrolled':'Not enrolled',enrolled:'Enrolled',revoked:'Revoked'};
      for(const node of nodes.slice(0,100))
        if(typeof node?.name==='string'&&Object.hasOwn(states,node.state)){
          const item=make('li');
          item.append(make('span',node.name+': '+states[node.state]+(node.state==='enrolled'
            ? (freshIds.has(node.nodeId)?' · Fresh signed report':' · No fresh signed report') : '')));
          if(Number.isSafeInteger(node.expectedGeneration)&&node.expectedGeneration>=0)
            item.append(make('p','Enrollment revision: '+node.expectedGeneration));
          list.append(item);
        }
      panel.append(list);
      const reload=make('button','Refresh enrollment status');reload.type='button';
      reload.addEventListener('click',()=>void refreshEnrollment());
      panel.append(reload);content.prepend(panel);enrollmentPanel=panel;
    }catch{/* No data remains visible on a failed read. */}
    finally{if(enrollmentRead===controller)enrollmentRead=undefined;}
  }
  function update(){
    if(content.dataset.currentView!=='admin'||!currentIdentity())clearEnrollment();
    else if(!enrollmentPanel?.isConnected&&!enrollmentRead)void refreshEnrollment();
    const next=currentIdentity();
    if(!next){if(identity)teardown();return;}
    if(identity!==next){
      teardown();identity=next;
      section=make('div');section.id='dashboard-node-preview';section.hidden=true;
      anchor.after(section);
      sidebar=createDashboardNodeSidebar(section,{onSelect(selection){scope=selection;void load();},onWorkload:details});
      timer=setInterval(()=>{if(!document.hidden)void load();},10000);
      void load();
    }else{
      if(!panel?.isConnected)renderPanel();
      if(lastView!==content.dataset.currentView){detail?.remove();detail=undefined;}
    }
    lastView=content.dataset.currentView;
  }
  const observer=new MutationObserver(update);
  observer.observe(consoleRoot,{attributes:true,attributeFilter:['class']});
  observer.observe(content,{attributes:true,attributeFilter:['data-current-view']});
  document.querySelector('#logout')?.addEventListener('click',()=>{clearEnrollment();teardown();},{capture:true});
  document.addEventListener('visibilitychange',()=>{if(identity&&!document.hidden)void load();});
  window.addEventListener('pagehide',()=>{clearEnrollment();teardown();});
  window.addEventListener('pageshow',update);
  update();
}
