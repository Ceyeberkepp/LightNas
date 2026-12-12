import {complianceProfiles} from '../public/compliance-profiles.js';

// These are local point-in-time observations, not attestations or a full
// framework crosswalk. Do not inspect files, accounts, keys, or event payloads.
export function complianceReadiness(id, evidence, clock = () => new Date()) {
  if (!Object.hasOwn(complianceProfiles,id)) return null;
  const profile = complianceProfiles[id];
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const backupCount = count(evidence.backupCount);
  const activityCount = count(evidence.activityCount);
  return {
    schema:1, profile:id, title:profile.label, source:profile.source,
    assessedAt:clock().toISOString(),
    scope:'This LightNAS appliance only. No certification, compliance score, or external scan.',
    checks:[
      {id:'admin-mfa', title:'Owner MFA enrollment',
        result:evidence.ownerMfa === true ? 'observed' : evidence.ownerMfa === false ? 'gap' : 'not-verified',
        evidence:evidence.ownerMfa === true ? 'At least one supported MFA method is configured for the owner.'
          : evidence.ownerMfa === false ? 'No supported MFA method is configured for the owner.' : 'MFA state unavailable.'},
      {id:'transport', title:'Management transport on this request',
        result:evidence.directTls === true ? 'observed' : 'not-verified',
        evidence:evidence.directTls === true ? 'This connection used TLS directly to LightNAS.'
          : 'Direct TLS was not observed. Check TLS termination at your proxy or client separately.'},
      {id:'update-trust', title:'Signed-update settings',
        result:evidence.updateTrustConfigured === true ? 'observed' : 'not-verified',
        evidence:evidence.updateTrustConfigured === true ? 'Manifest and trust-anchor settings are present; signature validity and patch level were not tested.'
          : 'A complete signed-update configuration was not observed.'},
      {id:'local-audit', title:'Local activity records',
        result:activityCount > 0 ? 'observed' : 'not-verified',
        evidence:activityCount > 0 ? 'Local activity records exist. Retention, completeness and tamper resistance were not checked.'
          : 'No local activity evidence was observed.'},
      {id:'backup-config', title:'Backup and recovery evidence',
        result:backupCount > 0 ? 'observed' : 'not-verified',
        evidence:backupCount > 0 ? 'One or more backup plans are configured. Successful runs and restores were not tested.'
          : 'No local backup plan was observed. Check for external protection.'},
      {id:'profile-evidence', title:'Framework-specific evidence',result:'manual-review',evidence:profile.manual},
      {id:'rest-encryption', title:'Storage encryption and key handling',result:'manual-review',
        evidence:'Validate encryption for each dataset and backup, key custody, recovery and provider responsibilities.'}
    ]
  };
}
