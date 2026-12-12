export const complianceProfiles = Object.freeze({
  baseline: {label:'LightNAS appliance baseline',source:null,manual:'Review workload scope and applicable organization or contract requirements; no individual guest has been assessed.'},
  gdpr: {label:'GDPR security readiness',source:'https://eur-lex.europa.eu/eli/reg/2016/679/oj',manual:'Review data inventory, processing purpose, retention and rights handling for the actual deployment.'},
  soc2: {label:'SOC 2 readiness',source:'https://www.aicpa-cima.com/resources/landing/system-and-organization-controls-soc-suite-of-services',manual:'Define system scope and applicable Trust Services Criteria; gather evidence across the audit period.'},
  hipaa: {label:'HIPAA Security Rule readiness',source:'https://www.hhs.gov/hipaa/for-professionals/security/laws-regulations/index.html',manual:'Document the ePHI risk analysis, policies, applicable agreements and safeguards outside this appliance.'},
  fedramp: {label:'FedRAMP cloud readiness',source:'https://www.fedramp.gov/2026/reference/rev5-control-guidance/',manual:'Define the cloud authorization boundary and baseline; verify inherited controls and authorization evidence.'},
  cmmc: {label:'Defense contracts: CMMC readiness',source:'https://www.acq.osd.mil/dpap/dars/dfars/html/current/204_75.htm',manual:'Identify the required CMMC level and contract clauses (including any DARPA award); confirm FCI/CUI scope and assessment evidence.'},
  iso27001: {label:'ISO/IEC 27001 readiness',source:'https://www.iso.org/standard/27001',manual:'Verify the organization’s ISMS scope, statement of applicability, risk treatment and internal audit evidence.'},
  ferpa: {label:'Schools: FERPA readiness',source:'https://studentprivacy.ed.gov/ferpa',manual:'Verify access and disclosure rules for education records, vendor agreements and applicable state student privacy rules.'},
  publicsector: {label:'State and local government readiness',source:null,manual:'Identify the jurisdiction, contract, data classification and agency baseline. No universal state or local baseline is assumed.'}
});
