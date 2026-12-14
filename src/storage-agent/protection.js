import {readFile,mkdir,realpath,lstat} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {atomic} from './persistence.js';
import {command,digest} from './storage.js';
import {dataPath,datasetName,snapshotName} from './datasets.js';
import {assertSeparateRsyncTrees} from './mount-identity.js';
import {pinBackupCredentials} from './credential-snapshot.js';
export const PROTECTION_TYPES=['protection.task.save','protection.task.delete','protection.run','cloud.remote.save','replication.profile.save'];
const name=value=>{if(typeof value!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{1,47}$/.test(value))throw Error('Use a 2–48 character task/profile name');return value;};
const remoteFields={s3:['provider','access_key_id','secret_access_key','region','endpoint'],drive:['token','root_folder_id','service_account_credentials','client_id','client_secret'],googlephotos:['token','client_id','client_secret','read_only'],dropbox:['token'],azureblob:['account','key','sas_url'],b2:['account','key'],tardigrade:['access_grant']};
async function json(path,fallback){try{return JSON.parse(await readFile(path,'utf8'));}catch(error){if(error.code==='ENOENT')return structuredClone(fallback);throw error;}}
export function nextRun(schedule,now=new Date()){
 if(schedule.frequency==='on-demand')return null;
 if(!['hourly','daily','weekly'].includes(schedule.frequency)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time||'')||schedule.frequency==='weekly'&&(!Number.isInteger(schedule.weekday)||schedule.weekday<0||schedule.weekday>6))throw Error('Use an hourly/daily/weekly UTC schedule with a valid time');
 const next=new Date(now),[hour,minute]=schedule.time.split(':').map(Number);next.setUTCSeconds(0,0);
 if(schedule.frequency==='hourly'){next.setUTCMinutes(minute);if(next<=now)next.setUTCHours(next.getUTCHours()+1);}
 else{next.setUTCHours(hour,minute);if(schedule.frequency==='weekly'){let days=(schedule.weekday-next.getUTCDay()+7)%7;if(days===0&&next<=now)days=7;next.setUTCDate(next.getUTCDate()+days);}else if(next<=now)next.setUTCDate(next.getUTCDate()+1);}
 return next.toISOString();
}
const replicaProfileBinding=profile=>digest([profile.name,profile.host,profile.user,profile.port,profile.hostKeyFingerprint||null]);
function recoveryEvidence(task,profiles,stored){
 if(task.kind!=='replication')return undefined;
 const profile=profiles.find(p=>p.name===task.profile);
 if(!stored||!profile||stored.profileBinding!==replicaProfileBinding(profile)||
    stored.source!==task.source||stored.target!==task.target||stored.profile!==task.profile){
  return {state:'not-verified'};
 }
 // Historical evidence only. Reading Backups neither contacts the remote nor
 // proves the snapshot remains available or has been restored.
 const {sourceSnapshot,remoteSnapshot,guid,verifiedAt}=stored;
 const prefix=task.source+'@lightnas-'+task.id+'-';
 if(typeof sourceSnapshot!=='string'||!sourceSnapshot.startsWith(prefix)||
    !/^\d+$/.test(sourceSnapshot.slice(prefix.length))||typeof guid!=='string'||!/^\d{1,20}$/.test(guid)||
    typeof verifiedAt!=='string'||!Number.isFinite(Date.parse(verifiedAt)))return {state:'not-verified'};
 const snapshot=sourceSnapshot.split('@')[1];
 if(remoteSnapshot!==task.target+'/'+snapshot+'@'+snapshot)return {state:'not-verified'};
 return {state:'verified-at-backup',sourceSnapshot,remoteSnapshot,guid,verifiedAt};
}
export function backupRunTimestamp(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))return null;
 const millis=Date.parse(value);
 if(!Number.isFinite(millis))return null;
 const normalized=new Date(millis).toISOString();
 return normalized===value||normalized.replace(/\.000Z$/,'Z')===value?value:null;
}
const RUN_HISTORY_LIMIT=12;
function backupRunHistory(value){
 if(!Array.isArray(value))return [];
 return value.slice(0,RUN_HISTORY_LIMIT).flatMap(entry=>{
  const at=backupRunTimestamp(entry?.at);
  if(!at||!['succeeded','failed'].includes(entry?.status))return [];
  const job=typeof entry.job==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(entry.job)?entry.job:null;
  return [{at,status:entry.status,job}];
 });
}
const lastSuccessfulRun=runtime=>backupRunTimestamp(runtime?.lastSuccess)||(runtime?.status==='succeeded'?backupRunTimestamp(runtime.lastRun):null);
function backupTiming(task,runtime,now){
 const lastAttempt=backupRunTimestamp(runtime.lastRun),lastSuccess=lastSuccessfulRun(runtime);
 if(!task.enabled)return {scheduleState:'disabled',lastAttempt,lastSuccess};
 if(task.schedule?.frequency==='on-demand')return {scheduleState:'on-demand',lastAttempt,lastSuccess};
 const claimed=backupRunTimestamp(runtime.nextRun);
 return {scheduleState:!claimed?'awaiting-scheduler':Date.parse(claimed)<=now.getTime()?'due':'scheduled',lastAttempt,lastSuccess};
}
const TRANSPORT_ENV=Object.freeze({PATH:'/usr/sbin:/usr/bin:/sbin:/bin',LANG:'C'});
export async function replicate(commands,timeout=1800000){
 return new Promise((resolve,reject)=>{
  let sender,receiver,timer,completed=0,failed=false,stdinFinished=false;
  const fail=()=>{
   if(failed)return;
   failed=true;
   if(timer)clearTimeout(timer);
   sender?.stdout?.unpipe(receiver?.stdin);
   sender?.kill('SIGKILL');
   receiver?.kill('SIGKILL');
   reject(Error('Replication failed; inspect source snapshot and destination before retrying'));
  };
  // spawn() can throw synchronously for invalid arguments. If the receiver
  // fails to spawn after ZFS starts, terminate ZFS rather than orphaning it.
  // Install each error listener before attempting the next spawn.
  try{
   sender=spawn(commands[0].bin,commands[0].args,{stdio:['ignore','pipe','pipe'],env:TRANSPORT_ENV});
   sender.on('error',fail);
   receiver=spawn(commands[1].bin,commands[1].args,{stdio:['pipe','ignore','pipe'],env:TRANSPORT_ENV});
   receiver.on('error',fail);
  }catch{fail();return;}
  timer=setTimeout(fail,timeout);
  sender.stdout.on('error',fail);
  receiver.stdin.on('error',fail);
  receiver.stdin.once('finish',()=>{stdinFinished=true;});
  sender.stdout.pipe(receiver.stdin);
  sender.stderr.resume();receiver.stderr.resume();
  for(const [index,child] of [sender,receiver].entries()){
   child.on('close',(code,signal)=>{
    completed++;
    if(code!==0||signal||(index===1&&!stdinFinished)){fail();return;}
    if(completed===2&&!failed){clearTimeout(timer);resolve();}
   });
  }
 });
}
export class ProtectionAdapter{
 constructor({dir='/var/lib/lightnas-storage',datasets,run=command,pipeline=replicate,retentionDelete=null,restoreRoot=process.env.LIGHTNAS_OFFSITE_RESTORE_ROOT,mountInfo=()=>readFile('/proc/self/mountinfo','utf8')}={}){this.dir=join(dir,'protection');this.dataDir=dirname(resolve(process.env.NAS_DATA_FILE||'/var/lib/lightnas/state.json'));this.datasets=datasets;this.run=run;this.pipeline=pipeline;this.retentionDelete=retentionDelete;this.restoreRoot=restoreRoot;this.mountInfo=mountInfo;}
 async rsyncTopology(source,target){return assertSeparateRsyncTrees(source,target,await this.mountInfo());}
 async init(){await mkdir(this.dir,{recursive:true,mode:0o700});}
 async registry(){return json(join(this.dir,'registry.json'),{tasks:[],cloudRemotes:[],replicationProfiles:[]});}
 async liveRemotes(){let text;try{text=await readFile(join(this.dir,'rclone.conf'),'utf8');}catch(error){if(error.code==='ENOENT')return json(join(this.dir,'remotes.json'),{});throw error;}const remotes={};let current;for(const raw of text.split('\n')){const line=raw.trim();if(!line||line.startsWith('#')||line.startsWith(';'))continue;const section=line.match(/^\[([^\]]+)\]$/);if(section){current=name(section[1]);remotes[current]={};continue;}const field=line.match(/^([a-z_]+)\s*=\s*(.*)$/);if(!current||!field)throw Error('Cloud configuration cannot be safely parsed');remotes[current][field[1]]=field[2];}for(const fields of Object.values(remotes)){const provider=fields.type==='google photos'?'googlephotos':fields.type;const allowed=remoteFields[provider];if(!allowed||Object.keys(fields).some(k=>k!=='type'&&!allowed.includes(k)))throw Error('Cloud configuration contains unsupported options');}return remotes;}
 async runtime(){return json(join(this.dir,'runtime.json'),{});}
 async inventory(){
  const registry=await this.registry(),runtime=await this.runtime(),now=new Date();
  return {...registry,offsiteRestorePreviewEnabled:!!this.offsiteRestoreRoot(),tasks:registry.tasks.map(t=>{
   const {verifiedReplica,...visibleRuntime}=Object.hasOwn(runtime,t.id)?runtime[t.id]||{}:{};
   const recovery=recoveryEvidence(t,registry.replicationProfiles||[],verifiedReplica);
   return {...t,runtime:{...visibleRuntime,recentRuns:backupRunHistory(visibleRuntime.recentRuns)},timing:backupTiming(t,visibleRuntime,now),...(recovery?{recovery}:{}),
    nextRun:t.enabled&&t.schedule?.frequency!=='on-demand'?(backupRunTimestamp(visibleRuntime.nextRun)||nextRun(t.schedule,now)):null};
  })};
 }
 offsiteRestoreRoot(){
  try{
   const parent=datasetName(this.restoreRoot);
   return parent.includes('/')?parent:null;
  }catch{return null;}
 }
 async previewOffsiteRestore(taskId, child){
  const id=name(taskId),parent=this.offsiteRestoreRoot();
  if(!parent)return {state:'not-configured'};
  if(typeof child!=='string'||!(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/).test(child))
   throw Error('Enter a new name directly under the configured recovery parent.');
  const destination=datasetName(parent+'/'+child);
  const inspect=async()=>{
   let result;
   try{result=await this.run('/usr/sbin/zfs',['list','-H','-p','-d','1','-t','filesystem,volume','-o','name,guid,type',parent],12000);}
   catch{return {state:'local-unavailable'};}
   const output=result?.stdout;
   if(!result?.ok||typeof output!=='string'||Buffer.byteLength(output)>2*1024*1024)return {state:'local-unavailable'};
   let parentGuid;
   const names=new Set();
   for(const line of output.trimEnd().split('\n')){
    const [dataset,guid,type,...extra]=line.split('\t');
    if(extra.length||!/^[0-9]{1,20}$/.test(guid||'')||!['filesystem','volume'].includes(type)||
       (dataset!==parent&&(!dataset.startsWith(parent+'/')||dataset.slice(parent.length+1).includes('/')))||names.has(dataset))
     return {state:'local-unavailable'};
    try{datasetName(dataset);}catch{return {state:'local-unavailable'};}
    names.add(dataset);
    if(dataset===parent&&type==='filesystem')parentGuid=guid;
   }
   if(!parentGuid)return {state:'local-unavailable'};
   if(names.has(destination))return {state:'destination-exists'};
   return {state:'available',parentGuid};
  };
  const findTask=async()=> (await this.registry()).tasks.find(task=>task.id===id&&task.kind==='replication');
  const task=await findTask();
  if(!task)return {state:'not-verified'};
  if([task.source,task.target].some(existing=>parent===existing||parent.startsWith(existing+'/')||
    destination===existing||existing.startsWith(destination+'/')))return {state:'overlap'};
  const before=await inspect();
  if(before.state!=='available')return before;
  const remote=await this.checkOffsiteRecovery(id);
  if(remote.state!=='snapshot-verified')return {state:'remote-not-verified',remoteState:remote.state};
  const after=await inspect();
  if(after.state!=='available')return after;
  if(before.parentGuid!==after.parentGuid)return {state:'changed'};
  // The final local read can take time. Check the task, profile (including
  // credential identity), receipt and configured parent after it completes.
  let identity;
  try{identity=await this.offsiteRecoveryIdentity(id);}
  catch{return {state:'changed'};}
  if(!identity||digest(identity.task)!==digest(task)||this.offsiteRestoreRoot()!==parent||
     identity.binding!==remote.recoveryBinding)return {state:'changed'};
  return {state:'preview-only',source:{snapshot:remote.evidence.remoteSnapshot,guid:remote.evidence.guid,checkedAt:remote.checkedAt,recoveryBinding:remote.recoveryBinding},
   destination:{name:destination,parent,parentGuid:after.parentGuid,existing:false,mode:'new-unmounted-dataset'},
   restoreExecuted:false};
 }
 async offsiteRecoveryIdentity(id){
   const registry=await this.registry(),runtime=await this.runtime(),task=registry.tasks.find(entry=>entry.id===id);
   if(!task||task.kind!=='replication')return null;
   const profile=registry.replicationProfiles.find(entry=>entry.name===task.profile);
   const receipt=Object.hasOwn(runtime,id)?runtime[id]?.verifiedReplica:null;
   const evidence=recoveryEvidence(task,registry.replicationProfiles,receipt);
   if(evidence.state!=='verified-at-backup'||!profile||!/^[a-f0-9]{64}$/.test(receipt.hostTrust||'')||
      !/^[a-f0-9]{64}$/.test(profile.keyFingerprint||'')||!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(profile.host)||
      !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(profile.user)||!Number.isInteger(profile.port)||profile.port<1||profile.port>65535)return null;
   return {task,profile,receipt,evidence,binding:digest({receipt,profile})};
 }
 async checkOffsiteRecovery(taskId){
  const id=name(taskId);
  if(this.offsiteCheckPending)return {state:'busy'};
  this.offsiteCheckPending=true;
  let staged=null;
  try{
   const selected=await this.offsiteRecoveryIdentity(id);
   if(!selected)return {state:'not-verified'};
   const {profile,receipt,evidence}=selected;
   try{
    staged=await pinBackupCredentials({directory:this.dir,kind:'replication',profile:profile.name,
     expected:{key:profile.keyFingerprint,hostKey:receipt.hostTrust}});
   }catch{return {state:'profile-unavailable',evidence};}
   const snapshot=snapshotName(evidence.remoteSnapshot);
   const args=staged.rewrite(['-T','-F','/dev/null','-o','BatchMode=yes','-o','ConnectTimeout=8',
    '-o','StrictHostKeyChecking=yes','-o','GlobalKnownHostsFile=/dev/null','-o','VerifyHostKeyDNS=no',
    '-o','UpdateHostKeys=no','-o','IdentitiesOnly=yes','-o','IdentityAgent=none','-o','ClearAllForwardings=yes',
    '-o','UserKnownHostsFile='+join(this.dir,profile.name+'.known_hosts'),'-i',join(this.dir,profile.name+'.key'),
    '-p',String(profile.port),profile.user+'@'+profile.host,'zfs get -H -o value guid '+snapshot]);
   let observed;
   try{observed=await this.run('/usr/bin/ssh',args,20000);}
   catch{return {state:'unavailable',evidence};}
   const current=await this.offsiteRecoveryIdentity(id);
   if(!current||current.binding!==selected.binding)return {state:'changed'};
   const guid=String(observed?.stdout||'').trim();
   const checkedAt=new Date().toISOString();
   if(!observed?.ok||!/^\d{1,20}$/.test(guid))return {state:'unavailable',evidence,checkedAt};
   if(guid!==evidence.guid)return {state:'snapshot-mismatch',evidence,checkedAt};
   return {state:'snapshot-verified',evidence,checkedAt,recoveryBinding:selected.binding};
  }finally{
   try{if(staged)await staged.cleanup();}finally{this.offsiteCheckPending=false;}
  }
 }
 async directory(path){try{path=dataPath(path);}catch(error){const managed=[join(this.dataDir,'files'),join(this.dataDir,'storage')];if(typeof path!=='string'||resolve(path)!==path||/[\r\n\0]/.test(path)||!managed.some(root=>path===root||path.startsWith(root+'/')))throw error;}if(await realpath(path)!==path)throw Error('Source/destination must not traverse a symlink');const st=await lstat(path);if(!st.isDirectory())throw Error('Choose an existing directory');return {path,ino:st.ino,dev:st.dev};}
 prepare(input){return input.type==='protection.run'?{...input,runStamp:input.runStamp||Date.now()}:input;}
 async normalizeTask(input,registry){
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')throw Error('Task enabled state must be a boolean');const id=name(input.id),kind=String(input.kind||'');if(!['snapshot','rsync','cloud','replication'].includes(kind))throw Error('Choose snapshot, rsync, cloud or ZFS replication');const schedule=input.schedule||{frequency:'on-demand'};nextRun(schedule);const task={id,kind,schedule,enabled:input.enabled!==false,source:String(input.source||''),target:String(input.target||''),retention:input.retention===undefined?7:Number(input.retention),mode:input.mode||'copy',direction:input.direction||'push'};if(!['copy','mirror'].includes(task.mode)||!['push','pull'].includes(task.direction))throw Error('Choose copy/mirror and push/pull');if(kind!=='cloud'&&task.direction!=='push')throw Error('Download direction is available only for cloud tasks');if(['snapshot','replication'].includes(kind)&&(task.mode!=='copy'||task.direction!=='push'))throw Error('Snapshot/replication jobs do not use copy direction or mirror mode');
  if(!Number.isInteger(task.retention)||task.retention<1||task.retention>1000)throw Error('Snapshot retention must be 1–1000');
  let source,target,mountTopology;
  if(['snapshot','replication'].includes(kind)){datasetName(task.source);const inv=await this.datasets.inventory();source=inv.datasets.find(d=>d.name===task.source);if(!source)throw Error('Source dataset not found');source={name:source.name,guid:source.guid};if(kind==='replication'){datasetName(task.target);task.profile=name(input.profile);if(!registry.replicationProfiles.some(p=>p.name===task.profile))throw Error('Select an SSH replication profile');}}
  else{source=await this.directory(task.source);if(kind==='rsync'){target=await this.directory(task.target);if(source.path===target.path||source.path.startsWith(target.path+'/')||target.path.startsWith(source.path+'/')||(source.dev===target.dev&&source.ino===target.ino))throw Error('Source and destination must be separate directory trees, including bind-mounted aliases');mountTopology=await this.rsyncTopology(source.path,target.path);const check=await this.run('/usr/bin/rsync',['--version']);if(!check.ok)throw Error('rsync is not installed');}
   else{if(!/^[A-Za-z][A-Za-z0-9_-]{1,47}:[A-Za-z0-9_./-]*$/.test(task.target)||task.target.split('/').some(p=>p==='..'||p==='.')||!registry.cloudRemotes.some(r=>r.name===task.target.split(':')[0]))throw Error('Choose a configured remote:path without traversal');const check=await this.run('/usr/bin/rclone',['version']);if(!check.ok)throw Error('rclone is not installed');}}
  return {task,source,target,mountTopology};
 }
 async plan(raw){
  const input=this.prepare(raw),{type}=input;if(!PROTECTION_TYPES.includes(type))throw Error('Unsupported protection operation');const before=await this.registry(),after=structuredClone(before),commands=[];let context={},result,privateValues={},files=[];
  if(type==='cloud.remote.save'){
   const remote=name(input.name),provider=String(input.provider||'');const fields=remoteFields[provider];const credentials=input.private?.credentials;if(!fields||!credentials||typeof credentials!=='object'||Array.isArray(credentials)||Object.entries(credentials).some(([k,v])=>!fields.includes(k)||typeof v!=='string'||v.length>20000||/[\r\n\0]/.test(v))||!Object.keys(credentials).length)throw Error('Provide supported cloud provider credentials with one-line values');
   const previousFile=await this.liveRemotes();privateValues={credentials,previousFile};files=[join(this.dir,'rclone.conf')];result={name:remote,provider,credentialFingerprint:digest(credentials)};after.cloudRemotes=after.cloudRemotes.filter(r=>r.name!==remote).concat(result);
  }else if(type==='replication.profile.save'){
   const profile=name(input.name),host=String(input.host||''),user=String(input.user||'');if(!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host)||! /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(user))throw Error('Enter a hostname/IP and Unix SSH user');const port=Number(input.port||22);if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid SSH port');const key=String(input.private?.privateKey||''),hostKey=String(input.private?.hostKey||'').trim();if(!key.includes('PRIVATE KEY')||key.length>20000||! /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/=]{40,2048}$/.test(hostKey))throw Error('Provide an unencrypted SSH private key and pinned host public key (algorithm base64)');
   privateValues={privateKey:key,hostKey};result={name:profile,host,user,port,keyFingerprint:digest(key),hostKeyFingerprint:digest(hostKey)};after.replicationProfiles=after.replicationProfiles.filter(p=>p.name!==profile).concat(result);files=[join(this.dir,profile+'.key'),join(this.dir,profile+'.known_hosts')];
  }else if(type==='protection.task.save'){
   const normalized=await this.normalizeTask(input,before);context={source:normalized.source,target:normalized.target,mountTopology:normalized.mountTopology};result=normalized.task;after.tasks=after.tasks.filter(t=>t.id!==result.id).concat(result);
  }else if(type==='protection.task.delete'){
   const id=name(input.id);if(!before.tasks.some(t=>t.id===id))throw Error('Task not found');after.tasks=after.tasks.filter(t=>t.id!==id);result={id,removed:true};
  }else{
   const task=before.tasks.find(t=>t.id===name(input.id));if(!task)throw Error('Task not found');const normalized=await this.normalizeTask(task,before);context={source:normalized.source,target:normalized.target,mountTopology:normalized.mountTopology,task};result={id:task.id,kind:task.kind};
   if(['snapshot','replication'].includes(task.kind)){
    if(!Number.isSafeInteger(input.runStamp)||input.runStamp<1)throw Error('Invalid task run stamp');const snap=snapshotName(task.source+'@lightnas-'+task.id+'-'+input.runStamp);const inv=await this.datasets.inventory();if(inv.snapshots.some(s=>s.name===snap))throw Error('Task snapshot already exists');context.snapshot=snap;
    commands.push({bin:'/usr/sbin/zfs',args:['snapshot',snap]});
    // Retention only touches snapshots created for this exact task/dataset.
    const owned=inv.snapshots.filter(s=>s.name.startsWith(task.source+'@lightnas-'+task.id+'-')&&/^\d+$/.test(s.name.slice((task.source+'@lightnas-'+task.id+'-').length))).sort((a,b)=>a.created-b.created);context.prune=owned.slice(0,Math.max(0,owned.length+1-task.retention)).map(s=>s.name);
    // A snapshot's name can be reused after destroy/recreate. Retention
    // approval must pin the immutable ZFS GUID of each snapshot to delete.
    // Resolve all identities during preview, before creating a new snapshot.
    context.pruneGuids={};
    // Deferred retention does not require any old GUID lookups. An old
    // snapshot may have been deleted/recreated out of band; that must not
    // block a new backup when no destructive cleanup is authorized.
    // Only the isolated legacy ordering-test executor pins old GUIDs.
    if(typeof this.retentionDelete==='function'){
     for(const oldSnapshot of context.prune){
      const identity=await this.run('/usr/sbin/zfs',['get','-H','-o','value','guid',oldSnapshot],120000);
      const oldGuid=String(identity?.stdout||'').trim();
      if(!identity?.ok||!/^[0-9]+$/.test(oldGuid))
       throw Error('Retention snapshot identity unavailable; refusing to schedule deletion');
      context.pruneGuids[oldSnapshot]=oldGuid;
     }
    }
    if(task.kind==='replication'){
     const profile=before.replicationProfiles.find(p=>p.name===task.profile);context.profile=profile;
     context.credentialState={key:digest(await readFile(join(this.dir,profile.name+'.key'),'utf8')),hostKey:digest(await readFile(join(this.dir,profile.name+'.known_hosts'),'utf8'))};
     // A successful SSH receive exit is not evidence that the expected replica
     // snapshot exists. Compare the immutable ZFS snapshot GUID at both ends.
     const remoteDataset=datasetName(task.target+'/lightnas-'+task.id+'-'+input.runStamp);
     const remoteSnapshot=snapshotName(remoteDataset+'@'+snap.split('@')[1]);
     const sshArgs=['-F','/dev/null','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','GlobalKnownHostsFile=/dev/null','-o','VerifyHostKeyDNS=no','-o','UpdateHostKeys=no','-o','IdentitiesOnly=yes','-o','UserKnownHostsFile='+join(this.dir,profile.name+'.known_hosts'),'-i',join(this.dir,profile.name+'.key'),'-p',String(profile.port),profile.user+'@'+profile.host];
     context.pipeline=[{bin:'/usr/sbin/zfs',args:['send',snap]},{bin:'/usr/bin/ssh',args:[...sshArgs,'zfs receive -u '+remoteDataset]}];
     context.remoteVerification={
      source:{bin:'/usr/sbin/zfs',args:['get','-H','-o','value','guid',snap]},
      target:{bin:'/usr/bin/ssh',args:[...sshArgs,'zfs get -H -o value guid '+remoteSnapshot]},
      snapshot:remoteSnapshot
     };
    }
   }else if(task.kind==='rsync')commands.push({bin:'/usr/bin/rsync',args:['-a','--safe-links','--numeric-ids',...(task.mode==='mirror'?['--delete']:[]),'--',task.source+'/',task.target+'/']});
   else {context.credentialState=digest(await readFile(join(this.dir,'rclone.conf'),'utf8'));commands.push({bin:'/usr/bin/rclone',args:[task.mode==='mirror'?'sync':'copy','--config',join(this.dir,'rclone.conf'),'--',...(task.direction==='pull'?[task.target,task.source]:[task.source,task.target])]});}
  }
  const fileState=[];for(const path of files){try{const bytes=await readFile(path);fileState.push({path,exists:true,bytes:bytes.length,fingerprint:digest(bytes.toString('base64'))});}catch(error){if(error.code!=='ENOENT')throw error;fileState.push({path,exists:false});}}
  const policy=type==='protection.run'?context.task:type==='protection.task.save'?result:null;const mirror=policy?.mode==='mirror';const destination=policy?.kind==='cloud'&&policy.direction==='pull'?policy.source:policy?.target;
  return {type,input,before,after,context,result,private:privateValues,commands,files,fileState,dataErased:!!mirror,confirmation:mirror?(type==='protection.task.save'?'AUTHORIZE MIRROR '+policy.id:'MIRROR '+destination):undefined,permissionChanges:false,affectedServices:[],warning:mirror?'Mirror policy can delete destination-only files and overwrite matching files. The approved schedule authorizes future deletions at this exact destination.':type==='protection.task.save'?'Approves this recurring policy. Future runs include files present at execution time. Automatic snapshot retention deletion is suspended until identity-atomic pruning is proven safe; recovery snapshots are preserved.':type==='protection.run'?(context.prune?.length?'Automatic ZFS pruning is suspended: old recovery snapshots will be retained and storage usage can grow. Arrange separate reviewed maintenance; no scheduled snapshot deletion will run.':'Copies may replace destination files of the same name. Copy jobs do not delete unrelated destination files. A remote receive creates a new unmounted dataset.'):'Stores only this task/profile configuration.',rollback:type==='protection.run'?'No automatic file/remote rollback. Inspect partially copied data or received datasets after failure.':'Restore saved configuration; already executed task runs cannot be undone.'};
 }
 async validate(impact){if(digest(await this.plan(impact.input))!==digest(impact))throw Error('Protection policy or data source changed; request another preview');}
 async apply(impact){await this.init();
  if(impact.type==='protection.run'){
   // A dataset name is not an ownership identity. A pool/dataset can be
   // destroyed and recreated under the same path after preview. Verify the
   // pinned immutable dataset GUID before creating or pruning snapshots.
   const verifySourceDataset=async()=>{
    if(!['snapshot','replication'].includes(impact.context?.task?.kind))return;
    const expected=impact.context.source,task=impact.context.task;
    if(expected?.name!==task.source||!/^[0-9]+$/.test(String(expected?.guid??'')))
     throw Error('Backup source dataset identity missing; refusing to operate');
    const live=await this.run('/usr/sbin/zfs',['get','-H','-o','value','guid',expected.name],120000);
    if(!live.ok||String(live.stdout||'').trim()!==String(expected.guid))
     throw Error('Backup source dataset identity changed; refusing to operate');
   };
   // Pin the actual subprocess input bytes, not only the preflight hashes.
   // A rotated source credential cannot alter the private per-run copy.
   const taskKind=impact.context?.task?.kind;
   const staged=await pinBackupCredentials({
    directory:this.dir,kind:taskKind,expected:impact.context?.credentialState,
    profile:impact.context?.task?.profile
   });
   try{
    const rewrite=command=>staged?{...command,args:staged.rewrite(command.args)}:command;
    const commands=impact.commands.map(rewrite);
    const pipeline=impact.context.pipeline?.map(rewrite);
    const remoteVerification=impact.context.remoteVerification?{
     ...impact.context.remoteVerification,
     source:rewrite(impact.context.remoteVerification.source),
     target:rewrite(impact.context.remoteVerification.target)
    }:null;
    // A validated preview cannot authorize a command that bypasses the
    // exact, private credential snapshot opened by the subprocess.
    if(taskKind==='cloud'){
     const args=commands[0]?.args||[];
     const stagedConfig=staged.paths.get(join(this.dir,'rclone.conf'));
     if(commands.length!==1||commands[0].bin!=='/usr/bin/rclone'||!args.includes('--config')||
        args[args.indexOf('--config')+1]!==stagedConfig)
      throw Error('Cloud backup must execute using pinned credentials');
    }
    if(taskKind==='replication'){
     if(!remoteVerification?.source||!remoteVerification?.target||!remoteVerification.snapshot)
      throw Error('Remote replica verification missing; existing recovery snapshots retained');
     const profile=impact.context.task.profile;
     const stagedKey=staged.paths.get(join(this.dir,profile+'.key'));
     const stagedKnown=staged.paths.get(join(this.dir,profile+'.known_hosts'));
     const safeSSH=c=>c?.bin==='/usr/bin/ssh'&&
      c.args.includes('-i')&&c.args[c.args.indexOf('-i')+1]===stagedKey&&
      c.args.includes('UserKnownHostsFile='+stagedKnown);
     if(!pipeline||pipeline.length!==2||!safeSSH(pipeline[1])||!safeSSH(remoteVerification?.target))
      throw Error('Replication must execute using pinned SSH credentials and host trust');
    }
   await verifySourceDataset();
   if(impact.context?.task?.kind==='rsync'){
    // A bind mount can alias one directory through unrelated absolute paths.
    // Recheck both inodes immediately before a destructive mirror command,
    // not only at preview time; never run rsync against a changed target.
    const source=await this.directory(impact.context.task.source);
    const target=await this.directory(impact.context.task.target);
    const priorSource=impact.context.source,priorTarget=impact.context.target;
    if(source.dev===target.dev&&source.ino===target.ino)throw Error('Backup source and target resolve to the same directory; refusing to run');
    const topology=await this.rsyncTopology(source.path,target.path);
    if(!impact.context.mountTopology||digest(topology)!==digest(impact.context.mountTopology))
     throw Error('Backup mount topology changed since preview; refusing to run');
    if(!priorSource||!priorTarget||source.dev!==priorSource.dev||source.ino!==priorSource.ino||target.dev!==priorTarget.dev||target.ino!==priorTarget.ino)
     throw Error('Backup source or target changed since preview; refusing to run');
   }
   for(const c of commands){const result=await this.run(c.bin,c.args,1800000);if(!result.ok)throw Error('Protection command failed; inspect task destination and operation history');}
   // Do not destroy the last usable recovery points when a snapshot command
   // reports success but ZFS inventory does not contain the new snapshot.
   const verifyCreatedSnapshot=async()=>{
    if(!impact.context.snapshot)return;
    const inv=await this.datasets.inventory();
    if(!inv.snapshots.some(s=>s.name===impact.context.snapshot))
     throw Error('Created snapshot not verified; existing recovery snapshots retained');
   };
   await verifyCreatedSnapshot();
   let verifiedReplicaGuid=null,verifiedLocalGuid=null;
   const guid=result=>result?.ok&&/^[0-9]+$/.test(String(result.stdout||'').trim())?result.stdout.trim():null;
   // Snapshot-only retention also needs immutable identity proof: the name
   // can be reused after an external destroy/recreate between inventory reads.
   // Fail closed before any prune if the new recovery point cannot be identified.
   if(impact.context.snapshot&&!impact.context.pipeline&&(impact.context.prune||[]).length){
    const result=await this.run('/usr/sbin/zfs',['get','-H','-o','value','guid',impact.context.snapshot],120000);
    verifiedLocalGuid=guid(result);
    if(!verifiedLocalGuid)throw Error('Created snapshot GUID not verified; existing recovery snapshots retained');
   }
   if(pipeline){
    await verifySourceDataset();
    await this.pipeline(pipeline);
    if(impact.context.task?.kind==='replication'){
     const verification=remoteVerification;
     if(!verification?.source||!verification?.target||!verification.snapshot)
      throw Error('Remote replica verification missing; existing recovery snapshots retained');
     const source=await this.run(verification.source.bin,verification.source.args,120000);
     const target=await this.run(verification.target.bin,verification.target.args,120000);
     if(!guid(source)||guid(source)!==guid(target))
      throw Error('Remote replica snapshot GUID not verified; existing recovery snapshots retained');
     verifiedReplicaGuid=guid(source);
    }
    // Recheck after a potentially long remote transfer before retention.
    await verifyCreatedSnapshot();
   }
   const replication=verifiedReplicaGuid&&impact.context.profile&&impact.context.task?.target?{
    verifiedReplica:{
     source:impact.context.task.source,target:impact.context.task.target,
     profile:impact.context.profile.name,profileBinding:replicaProfileBinding(impact.context.profile),
     hostTrust:impact.context.credentialState?.hostKey,
     sourceSnapshot:impact.context.snapshot,remoteSnapshot:remoteVerification.snapshot,
     guid:verifiedReplicaGuid,verifiedAt:new Date().toISOString()
    }
   }:{};
   // GUID lookup and zfs destroy are NOT atomic. An external ZFS writer can
   // rename or recreate the target between the commands. Production never
   // supplies a retentionDelete executor: pending snapshots are preserved.
   // Only isolated legacy tests inject a fake executor to test ordering.
   if((impact.context.prune||[]).length && typeof this.retentionDelete !== 'function'){
    return {...impact.result,...replication,snapshot:impact.context.snapshot||null,retention:{
     status:'deferred',reason:'atomic-identity-pruning-unavailable',
     candidates:impact.context.prune.map(s=>({name:s,expectedGuid:impact.context.pruneGuids?.[s]||null}))
    }};
   }
   for(const snap of impact.context.prune||[]){
    await verifySourceDataset();
    await verifyCreatedSnapshot();
    // A snapshot name can be reused after deletion; never prune based on a
    // replacement local snapshot that was not the one replicated remotely.
    if(verifiedLocalGuid){
     const current=await this.run('/usr/sbin/zfs',['get','-H','-o','value','guid',impact.context.snapshot],120000);
     if(guid(current)!==verifiedLocalGuid)
      throw Error('Created snapshot identity changed before retention; existing recovery snapshots retained');
    }
    if(verifiedReplicaGuid){
     const source=remoteVerification.source;
     const current=await this.run(source.bin,source.args,120000);
     if(guid(current)!==verifiedReplicaGuid)
      throw Error('Replicated source snapshot changed before retention; existing recovery snapshots retained');
    }
    // Do not destroy a replacement snapshot using a familiar old name.
    const expectedOldGuid=impact.context.pruneGuids?.[snap];
    if(typeof expectedOldGuid!=='string'||!/^[0-9]+$/.test(expectedOldGuid))
     throw Error('Retention snapshot identity missing; refusing to delete');
    const oldIdentity=await this.run('/usr/sbin/zfs',['get','-H','-o','value','guid',snap],120000);
    if(guid(oldIdentity)!==expectedOldGuid)
     throw Error('Retention snapshot identity changed since preview; refusing to delete');
    const result=await this.retentionDelete(snap,expectedOldGuid);
    if(!result.ok)throw Error('Task completed, but snapshot retention failed; inspect the snapshot list');
   }
   return {...impact.result,...replication,snapshot:impact.context.snapshot||null};
   }finally{if(staged)await staged.cleanup();}
  }
  const restore=[];const write=async(path,value)=>{let old=null;try{old=await readFile(path);}catch(e){if(e.code!=='ENOENT')throw e;}restore.push({path,old});await atomic(path,value);};
  try{
   if(impact.type==='cloud.remote.save'){const remotes={...impact.private.previousFile,[impact.result.name]:{type:impact.result.provider==='googlephotos'?'google photos':impact.result.provider,...impact.private.credentials}};await write(join(this.dir,'remotes.json'),JSON.stringify(remotes));await write(join(this.dir,'rclone.conf'),Object.entries(remotes).map(([id,fields])=>'['+name(id)+']\n'+Object.entries(fields).map(([k,v])=>k+' = '+v).join('\n')).join('\n\n')+'\n');}
   if(impact.type==='replication.profile.save'){const profile=impact.result;await write(join(this.dir,profile.name+'.key'),impact.private.privateKey);await write(join(this.dir,profile.name+'.known_hosts'),(profile.port===22?profile.host:'['+profile.host+']:'+profile.port)+' '+impact.private.hostKey+'\n');const check=await this.run('/usr/bin/ssh-keygen',['-y','-P','','-f',join(this.dir,profile.name+'.key')]);if(!check.ok)throw Error('SSH key must be valid and unencrypted');}
   await write(join(this.dir,'registry.json'),JSON.stringify(impact.after,null,2));
   if(impact.type==='protection.task.save'||impact.type==='protection.task.delete'){const runtime=await this.runtime();delete runtime[impact.input.id];await write(join(this.dir,'runtime.json'),JSON.stringify(runtime));}
   return impact.result;
  }catch(error){const {rm}=await import('node:fs/promises');for(const saved of restore.reverse())try{if(saved.old===null)await rm(saved.path,{force:true});else await atomic(saved.path,saved.old);}catch{error.recovery='Protection configuration restoration incomplete';}throw error;}
 }
 async record(id,values){
  // The scheduler and a completing job can update independent task records
  // concurrently. Without serializing the read/modify/write, both readers
  // observe the same old JSON and the last atomic rename silently drops the
  // other task's run state (including its nextRun claim).
  // This adapter is owned by the single root-only storage-agent process.
  // Serialize writes in-process and continue accepting writes after a failed
  // operation, while still reporting that failure to the original caller.
  const write=async()=>{
   const runtime=await this.runtime();
   const previous=Object.hasOwn(runtime,id)?runtime[id]||{}:{};
   if(values.status==='queued'&&values.lastJob===previous.lastJob&&['succeeded','failed','cancelled'].includes(previous.status))return;
   const previousSuccess=lastSuccessfulRun(previous);
   const success=values.status==='succeeded'&&backupRunTimestamp(values.lastRun);
   runtime[id]={...previous,...values,...(previousSuccess?{lastSuccess:previousSuccess}:{}),
    ...(success?{lastSuccess:success,error:null}:{})};
   const at=backupRunTimestamp(values.lastRun??previous.lastRun);
   if(at&&['succeeded','failed'].includes(values.status)){
    const [entry]=backupRunHistory([{at,status:values.status,job:values.lastJob}]);
    const prior=backupRunHistory(previous.recentRuns);
    runtime[id].recentRuns=[entry,...prior.filter(row=>
     entry.job?row.job!==entry.job:row.job!==null||row.at!==entry.at)].slice(0,RUN_HISTORY_LIMIT);
   }
   await atomic(join(this.dir,'runtime.json'),JSON.stringify(runtime));
  };
  const pending=(this.recordQueue||Promise.resolve()).catch(()=>{}).then(write);
  this.recordQueue=pending;
  await pending;
 }
}
