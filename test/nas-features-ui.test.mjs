import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';
import {createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible} from '../public/s3-backup-ui.js';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
const data={zfs:{available:true,datasets:[{name:'tank/docs',type:'filesystem',mountpoint:'/mnt/docs',used:100,available:200,encryption:'off',keystatus:'-'}]},protection:{tasks:[],cloudRemotes:[],replicationProfiles:[]},certificates:{certificates:[],requests:[],dnsProfiles:[]}};
async function script(){return (await read('public/nas-features.js')).replace(/^import[^\n]+\n/gm,'').split('const observer=new MutationObserver')[0];}
test('feature screens use the existing LightNAS panels/cards/dialogs and escape host data',async()=>{
 const context={document:{addEventListener:()=>{}},window:{},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,fetch:async()=>{},setTimeout};vm.createContext(context);vm.runInContext(await script(),context);
 context.data=data;const markup=vm.runInContext('datasetMarkup(data.zfs)+protectionMarkup(data.protection)+certificatesMarkup(data.certificates)',context);
 for(const label of ['Create dataset','Add volume','Take snapshot','Add','Create CSR','DNS authenticator','ACME certificate'])assert.ok(markup.includes(label));assert.match(markup,/class="panel dataset-card"/);assert.match(markup,/class="storage-row"|class="storage-list"/);assert.doesNotMatch(markup,/TrueNAS|<style|style=/);
 context.evil={available:true,datasets:[{...data.zfs.datasets[0],name:'<script>bad</script>'}]};assert.doesNotMatch(vm.runInContext('datasetMarkup(evil)',context),/<script>/);
 const html=await read('public/index.html');assert.match(html,/type="module" src="\/nas-features.js"/);
});
test('enhancement runs again after existing app replaces its content without adding global navigation',async()=>{
 let host={dataset:{},innerHTML:''};const content={isConnected:true,contains:value=>value===host,querySelector:selector=>selector==='.dataset-workspace'?host:null};
 const context={document:{addEventListener:()=>{},querySelector:selector=>selector==='#content'?content:null},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,window:{LightNASOverview:{appliance:{role:'administrator'}}},location:{hash:'#pools'},fetch:async()=>({ok:true,json:async()=>data}),setTimeout};vm.createContext(context);vm.runInContext(await script(),context);
 await vm.runInContext('enhance()',context);assert.match(host.innerHTML,/tank\/docs/);const old=host;host={dataset:{},innerHTML:''};await vm.runInContext('enhance()',context);assert.match(host.innerHTML,/tank\/docs/);assert.notEqual(host,old);
});

test('backup schedule and job detail distinguish success history, estimated times, and disabled jobs',async()=>{
 const context={document:{addEventListener:()=>{}},window:{},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,setTimeout};vm.createContext(context);vm.runInContext(await script(),context);
 const timing={scheduleState:'awaiting-scheduler',lastAttempt:'2026-12-12T05:00:00Z',lastSuccess:'2026-12-11T05:00:00Z'};
 const main={id:'Nightly',kind:'snapshot',enabled:true,schedule:{frequency:'daily'},runtime:{status:'failed'},timing,nextRun:'2026-12-13T05:00:00Z'};
 context.jobs={...data.protection,tasks:[main,{...main,id:'Disabled',enabled:false}]};
 const table=vm.runInContext('protectionMarkup(jobs)',context);
 assert.match(table,/Estimated: 2026-12-13T05:00:00Z/);
 assert.match(table,/<span>Disabled<\/span>/);
 const detail=vm.runInContext('backupTimingText(jobs.tasks[0])',context);
 assert.match(detail,/Latest status: failed/);
 assert.match(detail,/Last attempt: 2026-12-12T05:00:00Z/);
 assert.match(detail,/Last successful run: 2026-12-11T05:00:00Z/);
 assert.match(detail,/does not prove a restore/);
});

test('the existing backup table shows schedule evidence alongside opt-in native S3 controls', async()=>{
 const context={document:{addEventListener(){}},window:{LightNASOverview:{appliance:{role:'administrator',nativeS3FileJobs:true,nativeS3Recovery:true}}},
  createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,setTimeout};
 vm.createContext(context);vm.runInContext(await script(),context);
 context.jobs={...data.protection,tasks:[{id:'Offsite',kind:'replication',enabled:true,schedule:{frequency:'daily'},
  runtime:{status:'failed'},timing:{scheduleState:'due'},nextRun:'2026-12-12T05:00:00Z',retention:7}]};
 const markup=vm.runInContext('protectionMarkup(jobs)',context);
 assert.match(markup,/Due: 2026-12-12T05:00:00Z/);
 assert.match(markup,/S3 recovery points/);
 assert.match(markup,/Replication connection/);
 context.window.LightNASOverview.appliance={role:'administrator',nativeS3Recovery:true};
 const recoveryOnly=vm.runInContext('protectionMarkup(jobs)',context);
 assert.match(recoveryOnly,/S3 recovery points/);
 assert.doesNotMatch(recoveryOnly,/Back up file to S3/);

});

test('offsite recovery actions serialize status updates and explain the actual blocker',async()=>{
 const children=[], requests=[];
 const context={document:{addEventListener(){},createElement:()=>({setAttribute(){}})},
  window:{},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,setTimeout,dialog:{append:node=>children.push(node)},
  task:{id:'offsite',recovery:{state:'verified-at-backup'}},
  request:(...args)=>{requests.push(args);return new Promise(resolve=>{context.resolve=resolve;});},
  choose:async()=>({name:'test-copy'})};
 vm.createContext(context);vm.runInContext(await script(),context);
 vm.runInContext('api=request; fieldsForm=choose; addOffsiteRecoveryControls(dialog,task,true)',context);
 const [status,check,preview]=children;
 const checking=check.onclick();
 assert.equal(check.disabled,true);assert.equal(preview.disabled,true);
 await preview.onclick();
 assert.equal(requests.length,1);
 context.resolve({state:'snapshot-verified'}); await checking;
 assert.match(status.textContent,/GUID matches now/);
 assert.equal(preview.disabled,false);
 const previewing=preview.onclick();
 await new Promise(setImmediate);
 assert.equal(requests.length,2);
 assert.match(status.textContent,/proposed local dataset/);
 context.resolve({state:'remote-not-verified',remoteState:'snapshot-mismatch'});await previewing;
 assert.match(status.textContent,/GUID differs/);
 assert.doesNotMatch(status.textContent,/Preview only/);
 vm.runInContext("fieldsForm=async()=>({name:'../bad'})",context);await preview.onclick();
 assert.equal(requests.length,2);
 assert.match(status.textContent,/without slashes/);
 assert.equal(check.disabled,false);
 const malformed=vm.runInContext("offsitePreviewMessage({state:'preview-only',restoreExecuted:true})",context);
 assert.doesNotMatch(malformed,/Preview only/);
 vm.runInContext("api=async()=>{throw Error('private host details')}",context);
 await check.onclick();
 assert.match(status.textContent,/No restore was run/);
 assert.doesNotMatch(status.textContent,/private host details/);
});

test('retention target is not an observed count and copy jobs show no snapshot policy',async()=>{
 const context={document:{addEventListener:()=>{}},window:{},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,setTimeout};vm.createContext(context);vm.runInContext(await script(),context);
 context.jobs={...data.protection,tasks:[
  {id:'Snapshot',kind:'snapshot',enabled:true,schedule:{frequency:'daily'},retention:7,runtime:{lastRetentionReview:{state:'deferred',candidateCount:3}}},
  {id:'Copy',kind:'rsync',enabled:true,schedule:{frequency:'on-demand'},retention:7,runtime:{}},
 ]};
 const markup=vm.runInContext('protectionMarkup(jobs)',context);
 assert.match(markup,/Target: 7 snapshots/);
 assert.match(markup,/Not applicable/);
 const detail=vm.runInContext('backupTimingText(jobs.tasks[0])',context);
 assert.match(detail,/automatic pruning was deferred; 3 candidates were left in place/);
});

test('backup summary calls out failed and due jobs without double-counting or flagging disabled jobs', async()=>{
 const context={document:{addEventListener:()=>{}},window:{},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,setTimeout};vm.createContext(context);vm.runInContext(await script(),context);
 const task=(enabled,status,scheduleState,lastSuccess)=>({enabled,runtime:{status},timing:{scheduleState,lastSuccess}});
 context.jobs=[
  task(true,'failed','due','2026-12-11T05:00:00Z'),
  task(true,'failed','on-demand',null),
  task(true,'succeeded','due','2026-12-11T03:00:00Z'),
  task(true,'unknown','awaiting-scheduler',null),
  task(false,'failed','due',null),
 ];
 assert.equal(vm.runInContext('backupAttentionSummary(jobs)',context),
  '3 need attention · 2 latest attempts failed · 2 due · 2 with no recorded success · 1 awaiting scheduler');
 assert.equal(vm.runInContext('backupAttentionSummary([])',context),'No enabled backup jobs.');
});

test('attention filter shows only enabled failed or due jobs and clears invisible selection',async()=>{
 let focused=0;
 const context={document:{addEventListener:()=>{}},window:{},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,setTimeout,
  panel:{innerHTML:'',querySelector:()=>({focus(){focused++;}})}};
 vm.createContext(context);vm.runInContext(await script(),context);
 const task=(id,enabled,status,state)=>({id,enabled,kind:'snapshot',retention:7,schedule:{frequency:'daily'},
  runtime:{status},timing:{scheduleState:state}});
 context.jobs={...data.protection,tasks:[
  task('Healthy',true,'succeeded','scheduled'),
  task('Failed',true,'failed','scheduled'),
  task('Due',true,'succeeded','due'),
  task('Disabled',false,'failed','due'),
 ]};
 vm.runInContext("inventory={protection:jobs};selectedTask='Healthy';toggleBackupAttention(panel);",context);
 assert.match(context.panel.innerHTML,/aria-pressed="true"/);
 assert.match(context.panel.innerHTML,/data-nf-select="Failed"/);
 assert.match(context.panel.innerHTML,/data-nf-select="Due"/);
 assert.doesNotMatch(context.panel.innerHTML,/data-nf-select="(?:Healthy|Disabled)"/);
 assert.doesNotMatch(context.panel.innerHTML,/data-nf-action="task-run"/);
 assert.equal(vm.runInContext('selectedTask',context),'');
 vm.runInContext("jobs.tasks=[];panel.innerHTML=protectionMarkup(jobs);",context);
 assert.match(context.panel.innerHTML,/No failed or due enabled jobs/);
 vm.runInContext('toggleBackupAttention(panel);',context);
 assert.match(context.panel.innerHTML,/aria-pressed="false"/);
 assert.equal(focused,2);
});

test('job detail shows recent outcomes newest first',async()=>{
 const context={document:{addEventListener:()=>{}},window:{},createNativeS3BackupFlow,createNativeS3RecoveryFlow,nativeS3BackupVisible,nativeS3RecoveryVisible,setTimeout};vm.createContext(context);vm.runInContext(await script(),context);
 context.task={kind:'snapshot',enabled:true,schedule:{frequency:'daily'},runtime:{recentRuns:[
  {at:'2026-12-12T05:00:00Z',status:'failed'},{at:'2026-12-11T05:00:00Z',status:'succeeded'},
 ]}};
 const detail=vm.runInContext('backupTimingText(task)',context);
 assert.match(detail,/Recent outcomes \(UTC\):\n2026-12-12T05:00:00Z · Failed\n2026-12-11T05:00:00Z · Succeeded/);
});
