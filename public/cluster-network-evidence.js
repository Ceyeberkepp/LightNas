// Read-only presentation for the cluster evidence endpoint. The caller owns
// authentication and refresh; this renderer neither fetches nor applies changes.
const labels = new Map([
  ['destination-observation-matches', ['inventory-matches','Matches declared network']],
  ['destination-vnet-not-observed', ['needs-inventory','Not observed']],
  ['ambiguous-observations', ['needs-inventory','Conflicting observations']],
  ['observation-time-unverified', ['needs-inventory','Observation time unverified']],
  ['destination-observation-stale', ['needs-inventory','Observation out of date']],
  ['destination-mtu-not-observed', ['needs-inventory','MTU not observed']],
  ['destination-outside-zone', ['blocked','Node is outside the network zone']],
  ['destination-vnet-inactive', ['blocked','Network inactive']],
  ['encapsulation-mismatch', ['blocked','Network type or VLAN/VNI does not match']],
  ['destination-mtu-too-small', ['blocked','MTU is below the required value']],
]);
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
function rowsFor(snapshot) {
  if (snapshot?.evidenceOnly !== true || !Array.isArray(snapshot.nodes) || snapshot.nodes.length > 1024) return null;
  const ids = new Set(), rows = [];
  for (const node of snapshot.nodes) {
    if (!identifier(node?.nodeId) || ids.has(node.nodeId) ||
        !Array.isArray(node.networks) || rows.length + Math.max(1,node.networks.length) > 4096) return null;
    ids.add(node.nodeId);
    const networks = new Set();
    if (!node.networks.length) rows.push([node.nodeId,'—','—','No networks declared for this node']);
    for (const n of node.networks) {
      if (!identifier(n?.vnetId) || !identifier(n.zoneId) || networks.has(n.vnetId)) return null;
      networks.add(n.vnetId);
      const label = labels.get(n.reason);
      rows.push([node.nodeId,n.vnetId,n.zoneId,label?.[0] === n.state ? label[1] : 'Unverified']);
    }
  }
  return rows;
}

export function renderClusterNetworkEvidence(container, snapshot) {
  const doc = container.ownerDocument;
  const el = (tag, text) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const rows = rowsFor(snapshot);
  const note = el('p','Read-only inventory. A match does not authorize a move or recovery.');
  if (rows === null || rows.length === 0) {
    const status = el('p',rows ? 'No cluster nodes have been reported.' : 'Cluster network evidence is unavailable.');
    status.setAttribute('role','status');
    container.replaceChildren(note,status);
    return;
  }
  const table = el('table'), head = el('thead'), headings = el('tr'), body = el('tbody');
  table.append(el('caption','Network evidence by node'),head,body);
  head.append(headings);
  for (const name of ['Node','Network','Zone','Observation']) {
    const th = el('th',name);
    th.setAttribute('scope','col');
    headings.append(th);
  }
  for (const values of rows) {
    const tr = el('tr');
    for (const value of values) tr.append(el('td',value));
    body.append(tr);
  }
  container.replaceChildren(note,table);
}
