// Read-only guidance for the existing NAS workspace. No storage operations
// are authorized here; destination pages retain their own permission checks.
const count = items => Array.isArray(items) ? items.length : null;
const label = (n, noun) => n === null ? 'Checking…' : n === 0 ? 'Not configured' : n + ' ' + noun + (n === 1 ? '' : 's');

export function guidedWorkflowModel({overview, canView}) {
  const storage = overview?.storage;
  const pools = storage?.provisional === false && Array.isArray(storage.configuredPools)
    ? storage.configuredPools : null;
  const dedicated = pools?.filter(pool => pool.dedicated && pool.online === true);
  const cards = [
    {view:'files', description:'Browse your files and photos.', status:'Your library', action:'Open Files'},
    {view:'storage', description:'See pool capacity and storage health.', status:label(count(dedicated), 'dedicated pool'), action:'Review Storage'},
    {view:'backups', description:'Review protection plans and verify a restore.', status:'Protection not verified', action:'Open Backups'}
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
