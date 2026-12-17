// Shared policy for the proposed Dashboard selector. Caller supplies a verified
// entitlement and explicitly authorized read inventory, never raw request fields.
export function clusterAvailability({ enterprise = false, enabled = false } = {}) {
  if (enterprise !== true) return 'enterprise-required';
  if (enabled !== true) return 'disabled';
  return 'enabled';
}

export function dashboardNodeScope({enterprise, enabled, localNodeId, nodes = [], groups = [], selection} = {}) {
  const availability = clusterAvailability({enterprise, enabled});
  const local = {kind:'node', id:localNodeId};
  if (availability !== 'enabled') {
    // A disabled or revoked cluster cannot retain stale remote IDs or groups.
    return {availability, active:local, groupOptions:[], nodeOptions:[], dashboardNodeIds:[localNodeId],
      combinedNodeIds:[localNodeId]};
  }
  const byId = new Map();
  for (const node of nodes) {
    if (typeof node?.id === 'string' && node.id && typeof node.name === 'string' && node.name &&
        !byId.has(node.id)) byId.set(node.id,{id:node.id,name:node.name,local:node.id===localNodeId});
  }
  const accepted = new Map();
  for (const group of groups) {
    if (typeof group?.id !== 'string' || !group.id || typeof group.name !== 'string' || !group.name ||
        !Array.isArray(group.members) || accepted.has(group.id)) continue;
    const memberIds = [...new Set(group.members.filter(id=>byId.has(id)))];
    // No membership is granted by a group, and empty or hidden groups aren't shown.
    if (memberIds.length) accepted.set(group.id,{id:group.id,name:group.name,memberIds});
  }
  const combinedNodeIds = [...byId.keys()];
  let active = byId.has(localNodeId) ? local : {kind:'all'};
  if (selection?.kind === 'node' && byId.has(selection.id)) active = {kind:'node',id:selection.id};
  if (selection?.kind === 'group' && accepted.has(selection.id)) active = {kind:'group',id:selection.id};
  if (selection?.kind === 'all') active = {kind:'all'};
  const dashboardNodeIds = active.kind === 'node' ? [active.id] :
    active.kind === 'group' ? accepted.get(active.id).memberIds : combinedNodeIds;
  return {availability, active, groupOptions:[...accepted.values()], nodeOptions:[...byId.values()],
    dashboardNodeIds, combinedNodeIds};
}
