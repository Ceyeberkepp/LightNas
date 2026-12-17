import {dashboardNodeScope} from './cluster-dashboard-scope.mjs';
import {projectClusterInventory} from './cluster-inventory-view.mjs';

// This builds display data only from inventory already authenticated and scoped
// to the viewer. Sidebar visibility, Dashboard selection and authorization are
// independent. This does not enable multi-node or perform workload operations.
export function buildClusterWorkspace({enterprise, enabled, localNodeId, nodes = [], groups = [],
  selection, snapshots, hiddenSidebar, now, maxAgeMs}) {
  const scope = dashboardNodeScope({enterprise,enabled,localNodeId,nodes,groups,selection});
  const authorized = new Set(scope.combinedNodeIds);
  const global = projectClusterInventory({
    nodes:nodes.filter(node=>authorized.has(node.id)),snapshots,now,maxAgeMs,
  });
  const selected = new Set(scope.dashboardNodeIds);
  const dashboardNodes = global.nodes.filter(node=>selected.has(node.nodeId));
  const dashboard = {scope:scope.active,nodes:dashboardNodes,
    complete:dashboardNodes.length===selected.size && selected.size>0 &&
      dashboardNodes.every(node=>node.inventory==='fresh'),
    workloads:Object.fromEntries(Object.entries(global.workloads).map(([type,rows])=>
      [type,rows.filter(row=>selected.has(row.nodeId))])),
  };
  const sidebar = scope.availability==='enabled' && !hiddenSidebar?.includes('nodes') ?
    {nodes:scope.nodeOptions,groups:scope.groupOptions,selected:scope.active} : null;
  return {availability:scope.availability,sidebar,dashboard,global};
}
