// Read-only guidance for the existing NAS workspace. No storage operations
// are authorized here; destination pages retain their own permission checks.
const count = items => Array.isArray(items) ? items.length : null;
const label = (n, noun) => n === null ? 'Checking…' : n === 0 ? 'Not configured' : n + ' ' + noun + (n === 1 ? '' : 's');

export function guidedWorkflowModel({overview, users, runtimes, canView, runtimeError}) {
  const storage = overview?.storage;
  const pools = storage?.provisional === false && Array.isArray(storage.configuredPools)
    ? storage.configuredPools : null;
  const dedicated = pools?.filter(pool => pool.dedicated && pool.online === true);
  const shares = Array.isArray(overview?.shares) ? overview.shares.filter(share => !share.system) : null;
  const apps = !runtimeError && Array.isArray(runtimes?.docker?.containers)
    ? runtimes.docker.containers.filter(app => app.managed && String(app.name || '').startsWith('lightnas-app-')) : null;
  const cards = [
    {view:'storage', title:'Prepare storage', description:'Review drives and choose a data pool before storing important files.', status:label(count(dedicated), 'dedicated pool'), action:'Manage storage'},
    {view:'shares', title:'Share a folder', description:'Connect from Windows, macOS or Linux using your existing network shares.', status:label(count(shares), 'custom share'), action:'Manage shares'},
    {view:'users', title:'Invite people', description:'Create individual sign-ins and assign access rather than sharing the owner account.', status:label(count(users), 'additional account'), action:'Manage users'},
    {view:'apps', title:'Install applications', description:'Browse the catalog and launch applications on your appliance.', status:runtimeError ? 'Inventory unavailable' : label(count(apps), 'installed app'), action:'Open App Store'},
    {view:'backups', title:'Protect your data', description:'Configure protection tasks and verify an independent restore.', status:'Protection not verified', action:'Review backups'},
    {view:'vms', title:'Run virtual machines', description:'Create or manage guest systems without leaving LightNAS.', status:runtimeError ? 'Inventory unavailable' : label(count(runtimes?.virtualization?.machineDetails), 'virtual machine'), action:'Manage VMs'}
  ].filter(card => canView(card.view));
  const warnings = [];
  if (canView('storage')) {
    for (const pool of pools || []) {
      if (pool.online === false) warnings.push({name:pool.name, reason:'Pool is offline'});
      else if (pool.capacityKnown !== false && Number.isFinite(pool.usedPercent) && pool.usedPercent >= 90)
        warnings.push({name:pool.name, reason:'Pool is at least 90% full'});
    }
    if (storage?.provisional === false) {
      for (const pool of storage?.zfs?.pools || []) {
        if (typeof pool.health === 'string' && pool.health.trim() && pool.health.toUpperCase() !== 'ONLINE')
          warnings.push({name:pool.name, reason:'ZFS reports ' + pool.health});
      }
    }
  }
  return {cards,warnings};
}

export function shareConnectionEntries(share) {
  return [['Windows (SMB)',share.smb], ['macOS / Linux (SMB)',share.smbUrl],
    ['SFTP',share.sftp], ['NFS',share.nfs]].filter(([,address]) => typeof address === 'string' && address.length > 0);
}
