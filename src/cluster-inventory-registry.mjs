import {createPublicKey} from 'node:crypto';
import {createInventoryExchange} from './cluster-inventory-exchange.mjs';
import {buildClusterWorkspace} from './cluster-workspace.mjs';

const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);

function activeKey(row,nodeId) {
  // The enrollment authority increments generation on disable, re-enable or key change.
  if (row?.nodeId!==nodeId || row.active!==true || typeof row.publicKey!=='string' ||
      !Number.isSafeInteger(row.generation) || row.generation<=0) return null;
  try {
    const key=createPublicKey(row.publicKey);
    return key.asymmetricKeyType==='ed25519' ? JSON.stringify([row.generation,key.export({format:'pem',type:'spki'})]) : null;
  } catch { return null; }
}

// Private, per-controller cache. Sessions supply already authorized nodes and
// verified entitlement; never pass raw request bodies as the view context.
export function createClusterInventoryRegistry({audience,challenges,getEnrollment,
  clock=Date.now,maxNodes=512}) {
  if (typeof getEnrollment!=='function' || !Number.isSafeInteger(maxNodes) ||
      maxNodes<1 || maxNodes>512) throw new TypeError('Invalid inventory registry.');
  const entries=new Map();
  const exchange=createInventoryExchange({audience,challenges,getEnrollment,clock});
  return {
    issue:exchange.issue,
    async submit(value,report,identity) {
      const pending=await challenges.lookup(value);
      if (!pending || pending.audience!==audience || (identity && pending.nodeId!==identity.nodeId)) return false;
      const row=await getEnrollment(pending.nodeId);
      if (identity && row?.generation!==identity.generation) return false;
      const before=activeKey(row,pending.nodeId);
      if (!before) return false;
      const snapshot=await exchange.accept(value,report);
      if (!snapshot) return false;
      const nodeId=snapshot.nodeId;
      const after=activeKey(await getEnrollment(nodeId),nodeId);
      if (after!==before) return false;
      const previous=entries.get(nodeId);
      if (previous?.key===after && previous.snapshot.observedAt>=snapshot.observedAt) return false;
      if (!previous && entries.size>=maxNodes) return false;
      entries.set(nodeId,{key:after,snapshot});
      return true;
    },
    discard(nodeId) {
      if (id(nodeId)) entries.delete(nodeId);
    },
    async workspace({enterprise,enabled,localNodeId,nodes,groups,selection,hiddenSidebar,
      localSnapshot,maxAgeMs=120_000,activeRemoteOnly=false}) {
      if (!Array.isArray(nodes) || nodes.length>512) throw new TypeError('Invalid node scope.');
      const snapshots=[], visible=[];
      if (localSnapshot?.nodeId===localNodeId) snapshots.push(localSnapshot);
      if (enterprise===true && enabled===true) {
        for (const node of nodes) {
          const nodeId=node.id;
          if (nodeId===localNodeId) { visible.push(node); continue; }
          const cached=entries.get(nodeId);
          if (!cached && !activeRemoteOnly) continue;
          const current=activeKey(await getEnrollment(nodeId),nodeId);
          if (current) visible.push(node);
          // Key changes, revoked enrollment and unsanctioned nodes cannot show cached records.
          if (current && cached?.key===current && entries.get(nodeId)===cached) snapshots.push(cached.snapshot);
        }
      }
      return buildClusterWorkspace({enterprise,enabled,localNodeId,
        nodes:activeRemoteOnly&&enterprise===true&&enabled===true?visible:nodes,groups,selection,
        hiddenSidebar,snapshots,now:clock(),maxAgeMs});
    },
  };
}
