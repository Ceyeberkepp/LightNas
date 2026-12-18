const PREMIUM = Object.freeze([
  'distributed_lds','storage_clustering','storage_ha','snapshot_policies','storage_tiering',
  'enterprise_file_audit','retention_policies','vm_replication','live_migration','automatic_failover',
  'load_balancing','advanced_kubernetes','advanced_sdn','backup_orchestration','multi_site_replication',
  'disaster_recovery','site_recovery','bulk_migration','directory_integration','saml_sso',
  'centralized_management','advanced_analytics','compliance_assessments','premium_support',
  'remote_assistance','branding'
]);

export function premiumEntitlements(status, now = Date.now()) {
  const fresh = status?.verified === true && Date.parse(status.expiresAt) > now;
  const enterprise = fresh && status.edition === 'enterprise';
  return {
    edition: enterprise ? 'enterprise' : 'community',
    expiresAt: fresh ? status.expiresAt : null,
    support: fresh && status.supportAvailable === true,
    features: Object.fromEntries(PREMIUM.map(key=>[key, enterprise && status.features?.[key] === true])),
  };
}
