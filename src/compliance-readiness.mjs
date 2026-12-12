import {complianceProfiles} from '../public/compliance-profiles.js';

const profileControls = Object.freeze({
  gdpr: {
    observations: [['admin-mfa','Art. 32(1)(b)'],['transport','Art. 32(1)(a)'],['backup-config','Art. 32(1)(c)']],
    manual: [['gdpr-processing','Processing inventory and retention','Art. 5, 30','Review processing records, retention limits, deletion procedures and data ownership.'],['gdpr-restore-test','Restore and security testing','Art. 32(1)(c)–(d)','Review a successful restore and recurring safeguard testing for the actual data in scope.']]
  },
  soc2: {
    observations: [['admin-mfa','CC6'],['transport','CC6'],['local-audit','CC7'],['update-trust','CC8']],
    manual: [['soc2-period','Audit-period evidence','CC4, CC7','Provide change approvals, alert reviews and evidence that controls operated during the audit period.'],['soc2-availability','Availability controls','A1, if in scope','Confirm the availability criteria selected for the engagement and provide restore and recovery-test evidence.']]
  },
  hipaa: {
    observations: [['admin-mfa','45 CFR § 164.312(d)'],['transport','45 CFR § 164.312(e)(1)'],['local-audit','45 CFR § 164.312(b)'],['backup-config','45 CFR § 164.308(a)(7)']],
    manual: [['hipaa-risk','ePHI risk analysis','45 CFR § 164.308(a)(1)','Confirm ePHI locations, risk analysis and assigned safeguards.'],['hipaa-contingency','Contingency and recovery tests','45 CFR § 164.308(a)(7)','Review documented disaster recovery, emergency operations and contingency testing.']]
  },
  fedramp: {
    observations: [['admin-mfa','IA-2'],['transport','SC-8'],['local-audit','AU-12'],['update-trust','SI-2'],['backup-config','CP-9']],
    manual: [['fedramp-boundary','Cloud boundary and inherited controls','PL-2, SA-9','Review authorization scope, selected baseline, external services and inherited responsibilities.'],['fedramp-restore','Recovery and reconstitution','CP-10','Provide recovery test evidence for the selected baseline and authorization boundary.']]
  },
  cmmc: {
    observations: [['admin-mfa','Identification and authentication'],['transport','System and communications protection'],['local-audit','Audit and accountability']],
    manual: [['cmmc-scope','Required level and FCI/CUI boundary','32 CFR Part 170; award clauses','Determine the applicable level, data boundary, assessment scope and contract requirements.'],['cmmc-award','DARPA or other DoD award requirements','Award-specific','Review the actual award clauses and approved systems; this is not a generic DARPA certification.']]
  },
  iso27001: {
    observations: [['admin-mfa','Annex A: secure authentication'],['local-audit','Annex A: logging'],['backup-config','Annex A: information backup'],['update-trust','Annex A: technical vulnerability management']],
    manual: [['iso-isms','ISMS scope and Statement of Applicability','Clauses 4 and 6','Review ISMS scope, risk treatment and applicable control selections.'],['iso-audit','Internal audit and improvement','Clauses 9 and 10','Review evidence of internal audits, management review and corrective action.']]
  },
  ferpa: {
    observations: [],
    manual: [['ferpa-access','Education record access','34 CFR § 99.31(a)(1)','Verify users with access have legitimate educational interests and confirm role assignments for the datasets in scope.'],['ferpa-disclosure','Disclosure and redisclosure','34 CFR §§ 99.32–99.33','Review disclosure records, exceptions and downstream disclosure rules. LightNAS activity logs are not a FERPA disclosure register.']]
  },
  publicsector: {
    observations: [],
    manual: [['public-baseline','Jurisdiction and agency baseline','Agency-specific','Identify the state, local agency, workload classification and contract or policy baseline.'],['public-retention','Records retention and access','Jurisdiction-specific','Review public records retention, legal holds and authorized roles against that jurisdiction’s rules.']]
  }
});

function managementTransportCheck({directTls, negotiatedTls}) {
  // The TLS socket is authoritative for this request, not a proxy header.
  const modern = negotiatedTls === 'TLSv1.2' || negotiatedTls === 'TLSv1.3';
  const legacy = negotiatedTls === 'TLSv1' || negotiatedTls === 'TLSv1.1';
  let result = 'not-verified';
  let evidence = 'Direct TLS was not observed. Check TLS termination at your proxy or client separately.';
  if (directTls === true) {
    if (modern) {
      result = 'observed';
      evidence = `Live connection check: this request negotiated ${negotiatedTls} directly with LightNAS. Other clients, protocols, certificates and proxy settings were not tested.`;
    } else if (legacy) {
      result = 'gap';
      evidence = `Live connection check: this request negotiated legacy ${negotiatedTls} directly with LightNAS. The appliance transport baseline is TLS 1.2 or newer.`;
    } else {
      evidence = 'Direct TLS was present but its negotiated version could not be verified.';
    }
  }
  return {id:'transport', title:'Management transport on this request',
    method:'live-connection', result, evidence};
}

// These are local point-in-time observations, not attestations or a full
// framework crosswalk. Do not inspect files, accounts, keys, or event payloads.
export function complianceReadiness(id, evidence, clock = () => new Date()) {
  if (!Object.hasOwn(complianceProfiles,id)) return null;
  const profile = complianceProfiles[id];
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const backupCount = count(evidence.backupCount);
  const activityCount = count(evidence.activityCount);
  const report = {
    schema:1, profile:id, title:profile.label, source:profile.source,
    assessedAt:clock().toISOString(),
    scope:'This LightNAS appliance only. No certification, compliance score, or external scan.',
    checks:[
      {id:'admin-mfa', title:'Signed-in administrator MFA enrollment',
        result:evidence.ownerMfa === true ? 'observed' : evidence.ownerMfa === false ? 'gap' : 'not-verified',
        evidence:evidence.ownerMfa === true ? 'At least one supported MFA method is configured for the signed-in administrator.'
          : evidence.ownerMfa === false ? 'No supported MFA method is configured for the signed-in administrator.' : 'MFA state unavailable.'},
      managementTransportCheck(evidence),
      {id:'update-trust', title:'Signed-update settings',
        result:evidence.updateTrustConfigured === true ? 'observed' : 'not-verified',
        evidence:evidence.updateTrustConfigured === true ? 'Manifest and trust-anchor settings are present; signature validity and patch level were not tested.'
          : 'A complete signed-update configuration was not observed.'},
      {id:'local-audit', title:'Local activity records',
        result:activityCount > 0 ? 'observed' : 'not-verified',
        evidence:activityCount > 0 ? 'Local activity records exist. Retention, completeness and tamper resistance were not checked.'
          : 'No local activity evidence was observed.'},
      {id:'backup-config', title:'Backup and recovery evidence',
        result:'not-verified',
        evidence:backupCount > 0 ? 'Legacy draft backup plans exist, but these plans do not execute backups; restores were not tested.'
          : 'No local backup plan was observed. Check for external protection.'},
      {id:'profile-evidence', title:'Framework-specific evidence',result:'manual-review',evidence:profile.manual},
      {id:'rest-encryption', title:'Storage encryption and key handling',result:'manual-review',
        evidence:'Validate encryption for each dataset and backup, key custody, recovery and provider responsibilities.'}
    ]
  };
  const nextSteps = {
    'admin-mfa': {action:'mfa', text:'In Settings & security, enroll a passkey or authenticator for this administrator, then rerun the check.'},
    transport: {text:'Verify the appliance or reverse proxy serves HTTPS with a valid certificate. If TLS ends at the proxy, document that connection separately; this check only sees direct TLS.'},
    'update-trust': {action:'updates', text:'Configure the signed release source and trusted public key, then use Check for updates to verify the signed manifest. Check patch status separately.'},
    'local-audit': {action:'audit', text:'Review appliance logs and confirm your required events, retention and any external logging destination.'},
    'backup-config': {action:'backups', text:'Use a backup workflow that creates a separate recovery copy, test a restore, and retain the run and restore records. Saving a legacy draft plan is not a backup.'},
    'rest-encryption': {text:'Identify protected datasets and backup copies, document key custody, then test recovery on non-production data.'}
  };
  report.checks = report.checks.map(check => {
    const next = Object.hasOwn(nextSteps,check.id) ? nextSteps[check.id] : null;
    return next && check.result !== 'observed' ? {...check, nextStep:next.text, action:next.action ?? null} : check;
  });
  const mapping = profileControls[id];
  if (!mapping) return report;
  const baseline = new Map(report.checks.map(check => [check.id, check]));
  report.checks = [
    ...mapping.observations.map(([key, reference]) => ({...baseline.get(key),reference})),
    ...mapping.manual.map(([id,title,reference,evidence]) => ({id,title,reference,evidence:'Requires evidence outside this appliance.',nextStep:evidence,result:'manual-review'})),
    baseline.get('profile-evidence'),
    ...(['gdpr','hipaa','fedramp','cmmc','iso27001'].includes(id) ? [baseline.get('rest-encryption')] : [])
  ];
  report.scope = 'Selected controls and local LightNAS evidence only. No certification, full audit, or assessment of VMs and containers.';
  return report;
}
