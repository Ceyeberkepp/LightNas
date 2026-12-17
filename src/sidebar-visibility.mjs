// This setting controls navigation only. It does not grant or revoke permission.
const labels = Object.freeze({
  nodes:'Nodes', storage:'Storage', pools:'Pools & datasets', lds:'LDS',
  files:'Files', shares:'Shares', backups:'Backups', hypervisor:'Hypervisor',
  apps:'Apps', ai:'AI', kubernetes:'Kubernetes', containers:'Containers',
  vms:'Virtual machines', network:'Networking', firewall:'Firewall',
  integrations:'Integrations', support:'Support',
});
export const sidebarItems = Object.freeze(Object.entries(labels).map(([id,label])=>Object.freeze({id,label})));
const allowed = new Set(sidebarItems.map(item=>item.id));

export function readHiddenSidebar(value) {
  if (!Array.isArray(value)) return [];
  const valid = new Set(value.filter(item=>typeof item==='string' && allowed.has(item)));
  return sidebarItems.map(item=>item.id).filter(id=>valid.has(id));
}

export function parseSidebarVisibility(input) {
  if (!input || Object.keys(input).length!==1 || !Object.hasOwn(input,'hidden') ||
    !Array.isArray(input.hidden) || input.hidden.length>allowed.size ||
    input.hidden.some(item=>typeof item!=='string' || !allowed.has(item))) return null;
  return readHiddenSidebar(input.hidden);
}
