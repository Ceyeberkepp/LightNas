import test from 'node:test';
import assert from 'node:assert/strict';
import {ldsWorkspaceMarkup,renderLdsClusterOverview,renderLdsMountStatus} from '../public/lds-workspace.js';

const peer=(n,reachable)=>({id:'replica'+n,domain:'rack'+n,reachable,latencyMs:15});
test('existing LDS panels and roles are preserved without adding navigation',()=>{
 for(const admin of [true,false]){
  const markup=ldsWorkspaceMarkup(admin);
  assert.doesNotMatch(markup,/<nav|class="[^"]*sidebar|href="#/);
  assert.match(markup,/id="lds-status"/);
  for(const id of ['lds-cluster','lds-live-mount']){
   assert.equal(markup.includes('id="'+id+'"'),admin);
  }
 }
});
test('cluster health distinguishes full reachability, degraded quorum and lost quorum',()=>{
 const cluster={cluster:'lab',phase:'initialized',required:2};
 const go=peers=>renderLdsClusterOverview({...cluster,peers});
 assert.match(go([peer(1,true),peer(2,true),peer(3,true)]),/All replicas reachable/);
 const degraded=go([peer(1,true),peer(2,true),peer(3,false)]);
 assert.match(degraded,/Degraded/);assert.match(degraded,/>2 \/ 3</);assert.match(degraded,/Enough replicas reachable/);
 const lost=go([peer(1,true),peer(2,false)]);
 assert.match(lost,/No write quorum/);assert.match(lost,/>1 \/ 2</);
 assert.match(lost,/No automatic failover/);
});
test('uninitialized content preserves confirmation and does not invent usage metrics',()=>{
 const cluster={cluster:'<script>oops</script>',phase:'ready-to-configure',required:2,peers:[peer(1,true),peer(2,true)],canInitialize:true};
 const html=renderLdsClusterOverview(cluster);
 assert.match(html,/Setup required/);
 assert.match(html,/<form id="lds-initialize">/);
 assert.match(html,/type="checkbox" required/);
 assert.match(html,/not data integrity or available capacity/);
 assert.doesNotMatch(html,/<script>|HEALTH_OK|standby|data used/i);
 assert.doesNotMatch(renderLdsClusterOverview({...cluster,canInitialize:false}),/<form id="lds-initialize">/);
});

test('mount observations distinguish absent, unavailable and incomplete inventory',()=>{
 assert.match(renderLdsMountStatus({mountInventoryAvailable:true,mounts:[],fuseDevice:'present'}),/No LDS mounts detected/);
 const unknown=renderLdsMountStatus({mountInventoryAvailable:false,mounts:[{mountPoint:'/not-verified',mode:'live',readOnly:false}]});
 assert.match(unknown,/Mount inventory unavailable/);
 assert.doesNotMatch(unknown,/not-verified|0 LDS mounts|No LDS mounts detected/);
 const incomplete=renderLdsMountStatus({mountInventoryAvailable:true,mounts:[{mountPoint:'/wrong',mode:'live'}]});
 assert.match(incomplete,/Mount inventory incomplete/);
 assert.doesNotMatch(incomplete,/\/wrong|Read\/write live/);
});
test('observed paths are escaped and FUSE is disclosed as experimental interface, not native engine',()=>{
 const result=renderLdsMountStatus({mountInventoryAvailable:true,fuseDevice:'present',mounts:[
  {mountPoint:'/mnt/<script>',mode:'live',readOnly:false},
  {mountPoint:'/mnt/readonly',mode:'snapshot',readOnly:true}
 ]});
 assert.match(result,/2 LDS mounts detected/);
 assert.match(result,/Read\/write live namespace \(experimental\)/);
 assert.match(result,/does not verify read\/write I\/O or replication health/);
 assert.match(result,/not a native kernel filesystem driver/);
 assert.match(result,/&lt;script&gt;/);
 assert.doesNotMatch(result,/<script>|Healthy|Ready to mount/);
 assert.match(ldsWorkspaceMarkup(true),/Filesystem mount status/);
 assert.doesNotMatch(ldsWorkspaceMarkup(true),/Native filesystem/);
});
