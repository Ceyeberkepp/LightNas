import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProtectionAdapter} from '../src/storage-agent/protection.js';

async function isolated(t){
 const dir=await mkdtemp(join(tmpdir(),'lightnas-backup-runtime-race-'));
 const adapter=new ProtectionAdapter({dir});
 await adapter.init();
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return {adapter,dir};
}

test('concurrent scheduler claims and job completions persist every task state',async t=>{
 const {adapter,dir}=await isolated(t);
 const operations=Array.from({length:32},(_,i)=>{
  const task='Backup'+String(i%8);
  return adapter.record(task,{['marker'+i]:i});
 });
 await Promise.all(operations);
 const state=await adapter.runtime();
 assert.equal(Object.keys(state).length,8,'all eight independent backup tasks survive');
 for(let i=0;i<32;i++)
  assert.equal(state['Backup'+(i%8)]['marker'+i],i,
   'a racing write must not erase another task or field');
 const files=await readdir(join(dir,'protection'));
 assert.deepEqual(files,['runtime.json'],'atomic writes must not leave orphaned state files');
});

test('a backup completion cannot erase the scheduler nextRun claim',async t=>{
 const {adapter}=await isolated(t);
 const due='2026-11-03T01:00:00.000Z';
 await Promise.all([
  adapter.record('CriticalBackup',{nextRun:due,lastRun:'2026-11-02T00:00:00Z'}),
  adapter.record('CriticalBackup',{lastJob:'job-123',status:'succeeded'}),
  adapter.record('DailyReplica',{nextRun:'2026-11-03T03:00:00.000Z'}),
  adapter.record('CriticalBackup',{error:null,verifiedAt:'2026-11-02T00:01:00Z'})
 ]);
 const state=await adapter.runtime();
 assert.equal(state.CriticalBackup.nextRun,due);
 assert.equal(state.CriticalBackup.lastJob,'job-123');
 assert.equal(state.CriticalBackup.status,'succeeded');
 assert.equal(state.CriticalBackup.verifiedAt,'2026-11-02T00:01:00Z');
 assert.equal(state.DailyReplica.nextRun,'2026-11-03T03:00:00.000Z');
});

test('an errored first state update reports its failure without permanently blocking later updates',async t=>{
 const {adapter}=await isolated(t);
 const originalRuntime=adapter.runtime.bind(adapter);
 let first=true;
 adapter.runtime=async()=>{
  if(first){first=false;throw Error('Injected state read failure');}
  return originalRuntime();
 };
 const failed=adapter.record('CriticalBackup',{status:'running'});
 const recovery=adapter.record('CriticalBackup',{status:'failed',error:'Read failed'});
 await assert.rejects(failed,/Injected state read failure/);
 await recovery;
 assert.deepEqual((await adapter.runtime()).CriticalBackup,{status:'failed',error:'Read failed'});
});

test('retains last successful run independently of a later failed attempt and clears stale errors on recovery', async t => {
 const {adapter}=await isolated(t);
 const first='2026-12-12T04:01:00.000Z', failed='2026-12-12T05:01:00.000Z', latest='2026-12-12T06:01:00.000Z';
 const scheduled={id:'Nightly',enabled:true,schedule:{frequency:'daily',time:'04:00'}};
 adapter.registry=async()=>({tasks:[scheduled]});
 await adapter.record('Nightly',{status:'succeeded',lastRun:first});
 await adapter.record('Nightly',{status:'failed',lastRun:failed,error:'remote unavailable',nextRun:'2001-01-01T04:00:00.000Z'});
 const [task]=(await adapter.inventory()).tasks;
 assert.deepEqual(task.timing,{scheduleState:'due',lastAttempt:failed,lastSuccess:first});
 assert.equal(task.runtime.status,'failed');
 await adapter.record('Nightly',{status:'succeeded',lastRun:latest,lastJob:'newest'});
 await adapter.record('Nightly',{status:'queued',lastJob:'newest'});
 const state=(await adapter.runtime()).Nightly;
 assert.equal(state.status,'succeeded');
 assert.equal(state.lastSuccess,latest);
 assert.equal(state.error,null);
});

test('does not label an estimate, disabled job, or manual job as actually scheduled', async t => {
 const {adapter}=await isolated(t);
 const schedule={frequency:'daily',time:'04:00'};
 adapter.registry=async()=>({tasks:[
  {id:'Waiting',enabled:true,schedule},{id:'Disabled',enabled:false,schedule},
  {id:'Manual',enabled:true,schedule:{frequency:'on-demand'}},
 ]});
 const [waiting,disabled,manual]=(await adapter.inventory()).tasks;
 assert.equal(waiting.timing.scheduleState,'awaiting-scheduler');
 assert.match(waiting.nextRun,/T04:00:00.000Z$/);
 assert.equal(disabled.timing.scheduleState,'disabled');
 assert.equal(manual.timing.scheduleState,'on-demand');
 assert.equal(disabled.nextRun,null);
 assert.equal(manual.nextRun,null);
});

test('a prior journal success cannot hide a newer persisted failure', async t => {
 const {FeatureAdapter}=await import('../src/storage-agent/features.js');
 const {adapter}=await isolated(t);
 adapter.registry=async()=>({tasks:[{id:'Nightly',enabled:true,schedule:{frequency:'daily',time:'04:00'}}]});
 await adapter.record('Nightly',{lastJob:'old-job',status:'succeeded',lastRun:'2026-12-11T04:00:00Z'});
 await adapter.record('Nightly',{status:'failed',lastRun:'2026-12-12T04:00:00Z',error:'plan failed'});
 const features=new FeatureAdapter({protection:adapter,datasets:{},kubernetes:{},certificates:{}});
 features.ops={jobs:new Map([['old-job',{status:'succeeded',progress:100,logs:[]} ]])};
 const [task]=(await features.protectionInventory()).tasks;
 assert.equal(task.runtime.status,'failed');
 assert.equal(task.timing.lastSuccess,'2026-12-11T04:00:00Z');
});

test('completed backup records deferred retention counts without exposing snapshot names and failure keeps history', async t => {
 const {Operations}=await import('../src/storage-agent/operations.js');
 const {adapter}=await isolated(t);
 const job={id:'proof-job',impact:{type:'protection.run',input:{id:'Nightly'}},logs:[]};
 const owner={features:{protection:adapter,apply:async()=>({retention:{
  status:'deferred',candidates:[{name:'pool/private@old',expectedGuid:null}],
 }})},event:async()=>{},recheck:async()=>{}};
 await Operations.prototype.executeFeature.call(owner,job);
 const first=(await adapter.runtime()).Nightly.lastRetentionReview;
 assert.equal(first.state,'deferred');
 assert.equal(first.candidateCount,1);
 assert.equal(Object.hasOwn(first,'candidates'),false);
 owner.features.apply=async()=>{throw Error('Execution failed');};
 await Operations.prototype.executeFeature.call(owner,{...job,id:'new-failure',logs:[]});
 let state=(await adapter.runtime()).Nightly;
 assert.equal(state.status,'failed');
 assert.deepEqual(state.lastRetentionReview,first);
 owner.features.apply=async()=>({snapshot:'pool/private@new'});
 await Operations.prototype.executeFeature.call(owner,{...job,id:'new-success',logs:[]});
 state=(await adapter.runtime()).Nightly;
 assert.equal(state.lastRetentionReview,null);
});

test('scheduler repairs missing and malformed timestamps without executing those tasks', async t => {
 const {FeatureAdapter}=await import('../src/storage-agent/features.js');
 const {adapter}=await isolated(t);
 const schedule={frequency:'daily',time:'04:00'};
 adapter.registry=async()=>({tasks:['Missing','Invalid','Impossible','Future','Due'].map(id=>({id,enabled:true,schedule}))});
 await adapter.record('Invalid',{nextRun:'unreadable data',status:'failed'});
 await adapter.record('Impossible',{nextRun:'2001-02-31T04:00:00.000Z'});
 await adapter.record('Future',{nextRun:'2099-10-01T04:00:00.000Z'});
 await adapter.record('Due',{nextRun:'2001-01-01T04:00:00.000Z'});
 const approvals=[];
 const ops={busy:false,preview:async input=>({id:input.id,approvalHash:'fixture'}),
  approve:async id=>{approvals.push(id);},jobs:new Map()};
 const features=new FeatureAdapter({protection:adapter,datasets:{},kubernetes:{},certificates:{}});
 const scheduler=features.startScheduler(ops);
 t.after(scheduler.stop);
 await scheduler.tick();
 await scheduler.tick();
 const state=await adapter.runtime();
 assert.deepEqual(approvals,['Due']);
 for(const id of ['Invalid','Impossible','Missing']) {
  assert.ok(Date.parse(state[id].nextRun)>Date.now());
  assert.equal(Object.hasOwn(state[id],'lastRun'),false);
 }
 assert.equal(state.Invalid.status,'failed');
 assert.equal(state.Future.nextRun,'2099-10-01T04:00:00.000Z');
 assert.equal(state.Due.status,'queued');
});

test('recent outcomes persist across restart, are bounded and omit command errors',async t=>{
 const {adapter,dir}=await isolated(t);
 const task={id:'Nightly',kind:'snapshot',enabled:true,schedule:{frequency:'on-demand'}};
 adapter.registry=async()=>({tasks:[task]});
 const when=i=>new Date(Date.UTC(2026,11,13,0,i)).toISOString();
 await Promise.all(Array.from({length:14},(_,i)=>adapter.record(task.id,
  {lastJob:'job-'+i,lastRun:when(i),status:i%2?'failed':'succeeded',error:'private process error'})));
 await adapter.record(task.id,{lastJob:'job-13',lastRun:when(13),status:'failed',error:'updated error'});
 await adapter.record(task.id,{nextRun:when(30)});
 const reopened=new ProtectionAdapter({dir});
 reopened.registry=adapter.registry;
 const [result]=(await reopened.inventory()).tasks;
 const history=result.runtime.recentRuns;
 assert.equal(history.length,12);
 assert.deepEqual(history[0],{at:when(13),status:'failed',job:'job-13'});
 assert.deepEqual(history.at(-1),{at:when(2),status:'succeeded',job:'job-2'});
 assert.equal(history.filter(x=>x.job==='job-13').length,1);
 assert.doesNotMatch(JSON.stringify(history),/private|updated error/);
 assert.equal(result.timing.lastSuccess,when(12));
});
