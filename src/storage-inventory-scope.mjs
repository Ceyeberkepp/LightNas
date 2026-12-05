// The web service sees the same guest mounts as the main Storage dashboard.
// Never trust raw-device authorization from a separate privileged agent alone.
export function reconcileAdvancedInventory(agent, dashboard) {
 const rawAccess=dashboard.environment?.rawDiskAccess===true && agent.environment?.rawDiskAccess===true;
 const environment={...dashboard.environment,rawDiskAccess:rawAccess};
 const allowed=new Set((dashboard.disks||[]).map(d=>d.path));
 const disks=rawAccess?(agent.disks||[]).filter(d=>allowed.has(d.path)):[];
 const diskIds=new Set(disks.map(d=>d.id));
 const paths=new Set(disks.flatMap(d=>[d.path,...(d.children||[]).map(c=>c.path)]));
 const attachedVolumes=(dashboard.attachedVolumes||[]).map(v=>({
  id:v.id,path:v.mountPoint,type:v.type,readOnly:v.readOnly,writable:v.writable,
  size:v.totalBytes,availableBytes:v.availableBytes,usedBytes:v.usedBytes,capacitySource:v.capacitySource
 }));
 return {...agent,environment,disks,attachedVolumes,
  health:rawAccess?(agent.health||[]).filter(h=>diskIds.has(h.diskId)):[],
  filesystems:rawAccess?(agent.filesystems||[]).filter(f=>paths.has(f.device)&&(!f.devices||f.devices.every(p=>paths.has(p)))):[],
  pools:rawAccess?(agent.pools||[]).filter(p=>[p.device,p.parent,...(p.devices||[]),...(p.memberDevices||[])].filter(Boolean).every(p=>paths.has(p))):[],
  initializationEnabled:rawAccess&&agent.initializationEnabled===true,
  warnings:[...(rawAccess?(agent.warnings||[]):[]),...(!rawAccess?['Raw disk management is disabled. Only data volumes mounted in this LightNAS installation are shown.']:[])]
 };
}
export function assertRawStorageOperationAllowed(type,environment){
 if((['filesystem.create','pool.create'].includes(type)||String(type).startsWith('dataset.'))&&environment?.rawDiskAccess!==true)
  throw Object.assign(new Error('Raw disk and ZFS operations are prohibited in containers or unverified environments.'),{status:403});
}
