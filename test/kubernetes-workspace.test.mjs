import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {renderKubernetesWorkspace,syncKubernetesRole} from '../public/kubernetes-workspace.js';

test('overview renders only reported resources and retains every original action',()=>{
 const page=renderKubernetesWorkspace({installed:true,running:true,architecture:'amd64',installedVersion:'v1.32.2',
  nodes:[{name:'node1',ready:true},{name:'node2',ready:false}],
  deployments:[{name:'web',namespace:'dev',ready:1,replicas:2}],
  pods:[{name:'web-1',namespace:'dev',phase:'Running',restarts:0},{name:'web-2',namespace:'dev',phase:'Pending'}],
  services:[{name:'web',namespace:'dev',type:'NodePort',clusterIP:'10.0.0.8',ports:[{port:80,protocol:'TCP',nodePort:30080}]}]});
 for(const action of ['start','stop','restart'])assert.match(page,new RegExp('data-k8s-service="'+action+'"'));
 assert.match(page,/data-k8s-scale data-name="web" data-namespace="dev" data-replicas="2"/);
 assert.match(page,/data-k8s-restart data-name="web" data-namespace="dev"/);
 assert.match(page,/Running pods<\/span><strong>1 \/ 2/);
 assert.match(page,/Ready nodes<\/span><strong>1 \/ 2/);
 assert.match(page,/80\/TCP → 30080/);
 assert.doesNotMatch(page,/<nav|sidebar/);
});
test('stopped or failed inventory stays distinct from a healthy empty cluster',()=>{
 const stopped=renderKubernetesWorkspace({installed:true,running:false});
 assert.match(renderKubernetesWorkspace({installed:true,running:true,agentOnly:true}),/Deployments<\/span><strong>—/);
 assert.match(stopped,/Service stopped/);assert.match(stopped,/Deployments<\/span><strong>—/);
 const failed=renderKubernetesWorkspace({installed:true,running:true,error:'<script>unavailable</script>'});
 assert.match(failed,/&lt;script&gt;unavailable/);assert.doesNotMatch(failed,/<script>/);
 assert.match(failed,/Deployments<\/span><strong>—/);
 assert.match(renderKubernetesWorkspace({installed:true,running:true,deployments:[]}),/Deployments<\/span><strong>0/);
});
test('setup keeps existing server and join inputs but shows only the selected role',()=>{
 const page=renderKubernetesWorkspace({installed:false,supported:true,version:'v1',architecture:'amd64'});
 assert.match(page,/data-k8s-install/);
 assert.match(page,/data-k8s-role="agent" hidden/);
 for(const name of ['bindAddress','clusterCidr','serviceCidr','server','token'])assert.match(page,new RegExp('name="'+name+'"'));
 const fields=['server','agent'].map(k8sRole=>({dataset:{k8sRole}}));
 const form={elements:{mode:{value:'agent'}},querySelectorAll:()=>fields};
 syncKubernetesRole(form);
 assert.deepEqual(fields.map(({hidden,disabled})=>[hidden,disabled]),[[true,true],[false,false]]);
 form.elements.mode.value='server';syncKubernetesRole(form);
 assert.deepEqual(fields.map(({hidden,disabled})=>[hidden,disabled]),[[false,false],[true,true]]);
 assert.doesNotMatch(renderKubernetesWorkspace({installed:false,supported:false}),/data-k8s-install/);
});

test('Kubernetes uses its own workspace assets without replacing the app shell styling',()=>{
 const shell=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const entry=readFileSync(new URL('../public/kubernetes.js',import.meta.url),'utf8');
 for(const stylesheet of ['kubernetes-workspace.css','lds-workspace.css']){
  assert.equal(shell.split('href="/'+stylesheet+'"').length,2);
 }
 assert.match(shell,/<script type="module" src="\/kubernetes\.js"><\/script>/);
 assert.match(entry,/import [^\n]+ from '\.\/kubernetes-workspace\.js'/);
});

test('unknown and stale inventory never becomes live sample data',()=>{
 assert.match(renderKubernetesWorkspace({}),/Kubernetes status unavailable/);
 const unavailable=renderKubernetesWorkspace({installed:true,running:true,error:'API unavailable',nodes:[{name:'stale-node'}]});
 assert.doesNotMatch(unavailable,/stale-node/);
 assert.match(unavailable,/Inventory unavailable/);
 assert.match(renderKubernetesWorkspace({installed:true,running:true}),/Deployments<\/span><strong>—/);
});
