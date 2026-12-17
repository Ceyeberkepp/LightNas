const KINDS = Object.freeze(['vms','containers','apps']);
const MAX_NODES = 512;
const MAX_ITEMS = 4096;
const MAX_TOTAL_ITEMS = 20000;
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value);
const label = value => typeof value === 'string' && value.trim() && value.length <= 200 &&
  !/[\u0000-\u001f\u007f]/.test(value);

// Hand only already-authorized node records and authenticated, collected snapshots
// to this projection. It never opens a connection or authorizes a workload action.
export function projectClusterInventory({nodes, snapshots, now, maxAgeMs}) {
  if (!Array.isArray(nodes) || !Array.isArray(snapshots) || nodes.length > MAX_NODES ||
    snapshots.length > MAX_NODES * 2 || !Number.isSafeInteger(now) || now <= 0 ||
    !Number.isSafeInteger(maxAgeMs) || maxAgeMs <= 0) throw new TypeError('Invalid inventory boundary.');
  const allowed = new Map(), samples = new Map();
  for (const node of nodes) {
    if (!id(node?.id) || !label(node.name) || allowed.has(node.id)) throw new TypeError('Invalid approved node inventory.');
    allowed.set(node.id,node.name);
  }
  for (const snap of snapshots) {
    if (!allowed.has(snap?.nodeId)) continue;
    samples.set(snap.nodeId, samples.has(snap.nodeId) ? null : snap);
  }
  const groups = [], workloads = {vms:[],containers:[],apps:[]};
  let total = 0;
  for (const [nodeId,nodeName] of allowed) {
    const sample = samples.get(nodeId);
    const node = {nodeId,nodeName,inventory:'missing',counts:null};
    groups.push(node);
    if (!samples.has(nodeId)) continue;
    if (!sample || !Number.isSafeInteger(sample.observedAt) || sample.observedAt <= 0 || sample.observedAt > now) {
      node.inventory='unverified'; continue;
    }
    if (now-sample.observedAt > maxAgeMs) {
      node.inventory='stale'; continue;
    }
    const staged = {};
    for (const kind of KINDS) {
      const items = sample[kind];
      if (!Array.isArray(items) || items.length > MAX_ITEMS) break;
      const keys = new Set();
      if (items.some(item=>{
        if (!id(item?.id) || !label(item.name) || keys.has(item.id)) return true;
        keys.add(item.id);
        return false;
      })) break;
      staged[kind] = items.map(item=>({key:JSON.stringify([nodeId,kind,item.id]),
        nodeId,nodeName,id:item.id,name:item.name}));
    }
    if (KINDS.some(kind=>!staged[kind])) {
      node.inventory='incomplete'; continue;
    }
    total += KINDS.reduce((count,kind)=>count+staged[kind].length,0);
    if (total > MAX_TOTAL_ITEMS) throw new RangeError('Cluster inventory exceeds the bounded view.');
    node.inventory='fresh';
    node.counts=Object.fromEntries(KINDS.map(kind=>[kind,staged[kind].length]));
    for (const kind of KINDS) workloads[kind].push(...staged[kind]);
  }
  return {nodes:groups,workloads,complete:groups.length>0 && groups.every(node=>node.inventory==='fresh')};
}
