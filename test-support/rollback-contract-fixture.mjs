// Test-only decision prototype. Inputs must eventually come from authenticated
// metadata; digest equality alone does not authenticate an external claim.
// No existing format IDs are assigned here. No migration or I/O is attempted.
const id=/^[a-z][a-z0-9._-]{0,47}$/;
const digest=/^[a-f0-9]{64}$/;
const plain=value=>value!==null&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype;
const shape=(value,fields)=>plain(value)&&Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k));
const validId=value=>typeof value==='string'&&id.test(value);
const validDigest=value=>typeof value==='string'&&digest.test(value);

export function evaluateRollbackFixture({expectedStores, inventory, previous, candidate, previousDigest, candidateDigest}={}) {
  const refuse=reason=>({compatible:false,reason,migrationAllowed:false});
  if(!Array.isArray(expectedStores)||expectedStores.length<1||expectedStores.length>32||
    !expectedStores.every(validId)||new Set(expectedStores).size!==expectedStores.length||
    !shape(inventory,expectedStores)||!expectedStores.every(k=>validId(inventory[k]))) return refuse('unknown-inventory');
  for(const [contract,expected] of [[previous,previousDigest],[candidate,candidateDigest]]) {
    if(!shape(contract,['contractVersion','artifactSha256','stores'])||contract.contractVersion!==1||
      !shape(contract.stores,expectedStores)) return refuse('missing-or-unknown-contract');
    if(!validDigest(expected)||contract.artifactSha256!==expected) return refuse('artifact-mismatch');
    for(const k of expectedStores) {
      const entry=contract.stores[k];
      if(!shape(entry,['reads','writes'])||!Array.isArray(entry.reads)||entry.reads.length<1||
        entry.reads.length>16||!entry.reads.every(validId)||new Set(entry.reads).size!==entry.reads.length||
        !validId(entry.writes)||!entry.reads.includes(entry.writes)) return refuse('unknown-format-claim');
    }
  }
  for(const k of expectedStores) {
    const old=previous.stores[k], next=candidate.stores[k], resident=inventory[k];
    if(!old.reads.includes(resident)||!next.reads.includes(resident)) return refuse('resident-format-unreadable');
    // Conservative first policy: not even a readable cross-format write is
    // allowed. Trial releases must leave each existing durable format intact.
    if(old.writes!==resident||next.writes!==resident) return refuse('format-change-needs-separate-migration');
  }
  return {compatible:true,reason:'same-format-claim-only',migrationAllowed:false};
}
