import {createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {inventorySigningBytes,verifyNodeInventory} from './cluster-signed-inventory.mjs';

const kinds=['vms','containers','apps'];
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const label = value => typeof value === 'string' && value.trim() && value.length <= 200 &&
  !/[\u0000-\u001f\u007f]/.test(value);

function publicInventory(source) {
  const result={};
  for (const kind of kinds) {
    const items=source?.[kind];
    if (!Array.isArray(items) || items.length>4096) throw new TypeError('Incomplete node inventory.');
    const seen=new Set();
    result[kind]=Array.from(items,item=>{
      if (!id(item?.id) || !label(item.name) || seen.has(item.id)) throw new TypeError('Invalid workload.');
      seen.add(item.id);
      return {id:item.id,name:item.name};
    });
  }
  return result;
}

// Run at the enrolled node, with its own private key and local read-only
// inventory source. Transport must authenticate the controller separately.
export function createLocalInventorySigner({nodeId,audience,privateKey,collect,clock=Date.now}) {
  if (!id(nodeId) || !id(audience) || typeof collect !== 'function') throw new TypeError('Invalid signer.');
  const key=createPrivateKey(privateKey);
  if (key.asymmetricKeyType!=='ed25519') throw new TypeError('Expected an Ed25519 node key.');
  return async challenge=>{
    const now=clock();
    if (challenge?.nodeId!==nodeId || challenge.audience!==audience ||
        typeof challenge.value!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge.value) ||
        !Number.isSafeInteger(challenge.expiresAt) || challenge.expiresAt<=now ||
        challenge.expiresAt>now+120_000) return null;
    const snapshot=publicInventory(await collect());
    const observedAt=clock();
    if (!Number.isSafeInteger(observedAt) || observedAt<=0 || observedAt>=challenge.expiresAt) return null;
    const payload=Buffer.from(JSON.stringify({nodeId,audience,challenge:challenge.value,observedAt,...snapshot}));
    return {payload,signature:sign(null,inventorySigningBytes(payload),key)};
  };
}

// This is an internal controller boundary, not enrollment or an HTTP handler.
// Trusted enrollment is obtained by lookup each time; reports supply no keys.
export function createInventoryExchange({audience,challenges,getEnrollment,clock=Date.now}) {
  if (!id(audience) || typeof getEnrollment!=='function') throw new TypeError('Invalid controller.');
  async function enrolled(nodeId) {
    if (!id(nodeId)) return null;
    const row=await getEnrollment(nodeId);
    if (row?.nodeId!==nodeId || row.active!==true) return null;
    try {
      const key=createPublicKey(row.publicKey);
      if (key.asymmetricKeyType!=='ed25519') return null;
      return {nodeId,publicKey:key.export({type:'spki',format:'pem'})};
    } catch { return null; }
  }
  return {
    async issue(nodeId) {
      if (!await enrolled(nodeId)) return null;
      return challenges.issue({nodeId,audience});
    },
    async accept(value,{payload,signature}={}) {
      const challenge=await challenges.lookup(value);
      if (challenge?.audience!==audience) return null;
      const enrollment=await enrolled(challenge.nodeId);
      if (!enrollment) return null;
      const result=await verifyNodeInventory({payload,signature,challenge,enrollment,now:clock(),
        consumeChallenge:async pending=>{
          const current=await enrolled(challenge.nodeId);
          return current?.publicKey===enrollment.publicKey && await challenges.consume(pending);
        }});
      if (!result) return null;
      try {
        return {nodeId:result.nodeId,observedAt:result.observedAt,...publicInventory(result)};
      } catch { return null; }
    },
  };
}
