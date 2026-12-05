import test from 'node:test';
import assert from 'node:assert/strict';
import { guidedWorkflowModel, shareConnectionEntries } from '../public/guided-workflows.js';

const fixture = {
  overview: {
    storage: { provisional:false, configuredPools:[
      {name:'local', online:true, dedicated:false},
      {name:'data', online:true, dedicated:true, usedPercent:95},
      {name:'archive', online:false, dedicated:true}
    ], zfs:{pools:[{name:'tank',health:'DEGRADED'}]} },
    shares:[{system:true},{name:'Photos'}]
  },
  users:[{username:'guest'}],
  runtimes:{docker:{containers:[{managed:true,name:'lightnas-app-plex'},{name:'unmanaged'}]},virtualization:{machineDetails:[]}},
  canView:()=>true
};
test('guided task states use real inventory without treating configured plans as verified backups',()=>{
  const {cards,warnings}=guidedWorkflowModel(fixture);
  const status=Object.fromEntries(cards.map(c=>[c.view,c.status]));
  assert.equal(status.storage,'1 dedicated pool');
  assert.equal(status.shares,'1 custom share');
  assert.equal(status.users,'1 additional account');
  assert.equal(status.apps,'1 installed app');
  assert.equal(status.vms,'Not configured');
  assert.equal(status.backups,'Protection not verified');
  assert.deepEqual(warnings.map(w=>w.reason),['Pool is at least 90% full','Pool is offline','ZFS reports DEGRADED']);
});
test('only available routes and authorized storage warnings are rendered',()=>{
  const {cards,warnings}=guidedWorkflowModel({...fixture,canView:view=>view==='shares'});
  assert.deepEqual(cards.map(c=>c.view),['shares']);
  assert.deepEqual(warnings,[]);
});
test('provisional or failed inventory is unknown, not empty or healthy',()=>{
  const {cards,warnings}=guidedWorkflowModel({...fixture,overview:{storage:{...fixture.overview.storage,provisional:true}},users:null,runtimeError:'failed'});
  const status=Object.fromEntries(cards.map(c=>[c.view,c.status]));
  assert.equal(status.storage,'Checking…');
  assert.equal(status.shares,'Checking…');
  assert.equal(status.users,'Checking…');
  assert.equal(status.apps,'Inventory unavailable');
  assert.deepEqual(warnings,[]);
});
test('copyable addresses only include supplied protocols and preserve exact address',()=>{
  assert.deepEqual(shareConnectionEntries({smb:'\\\\nas\\Photos',smbUrl:'smb://nas/Photos',nfs:null}),[
    ['Windows (SMB)','\\\\nas\\Photos'],['macOS / Linux (SMB)','smb://nas/Photos']
  ]);
  assert.deepEqual(shareConnectionEntries({nfs:'nas:/srv/files'}),[['NFS','nas:/srv/files']]);
});
