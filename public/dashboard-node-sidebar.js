// Mount only inside the Dashboard navigation's reserved Nodes section.
// Call dispose() at sign-out. No fetch, access decisions, or global link mutations.
export function createDashboardNodeSidebar(root, {onSelect, onWorkload} = {}) {
  if (typeof onSelect !== 'function' || typeof onWorkload !== 'function') {
    throw new TypeError('Dashboard navigation callbacks are required.');
  }
  const document = root.ownerDocument;
  const openNodes = new Set();
  let disposed = false;
  const setNode = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (text, action) => {
    const el = setNode('button',text);
    el.type = 'button';
    el.addEventListener('click',action);
    return el;
  };

  function render(view) {
    if (disposed) return;
    if (view?.availability !== 'enabled') openNodes.clear();
    if (!view?.sidebar) { root.replaceChildren(); root.hidden = true; return; }
    root.hidden = false;
    const {nodes,groups,selected} = view.sidebar;
    const currentIds = new Set(nodes.map(node=>node.id));
    for (const id of openNodes) if (!currentIds.has(id)) openNodes.delete(id);
    const label = setNode('label','Dashboard node or group');
    const picker = setNode('select');
    label.append(picker);
    const choices = [];
    function add(parent, scope, text) {
      const value = String(choices.push(scope)-1);
      const option = setNode('option',text);
      option.value = value;
      if (selected.kind === scope.kind && selected.id === scope.id) option.selected = true;
      parent.append(option);
    }
    add(picker,{kind:'all'},'All nodes');
    if (groups.length) {
      const group = setNode('optgroup');
      group.label = 'Groups';
      for (const item of groups) add(group,{kind:'group',id:item.id},item.name);
      picker.append(group);
    }
    const individual = setNode('optgroup');
    individual.label = 'Individual nodes';
    for (const node of nodes) add(individual,{kind:'node',id:node.id},
      node.local ? node.name+' (This NAS)' : node.name);
    picker.append(individual);
    picker.addEventListener('change',()=>{
      const scope = choices[Number(picker.value)];
      if (scope && !disposed) onSelect(scope);
    });
    const list = setNode('ul');
    const evidence = new Map(view.global.nodes.map(node=>[node.nodeId,node]));
    const byNode = new Map();
    for (const [kind,items] of [['Virtual machines',view.global.workloads.vms],['Containers',view.global.workloads.containers]]) {
      for (const item of items) {
        const bucket = byNode.get(item.nodeId) || [];
        bucket.push({kind,item}); byNode.set(item.nodeId,bucket);
      }
    }
    for (const node of nodes) {
      const item = setNode('li');
      const details = setNode('details');
      details.open = openNodes.has(node.id);
      const summary = setNode('summary',node.local ? node.name+' (This NAS)' : node.name);
      const selectNode = button('Open '+node.name+' dashboard',()=>onSelect({kind:'node',id:node.id}));
      if (selected.kind==='node' && selected.id===node.id) selectNode.setAttribute('aria-current','true');
      const data = setNode('div');
      function fill() {
        data.replaceChildren();
        if (!details.open) return;
        const nodeInventory = evidence.get(node.id);
        if (nodeInventory?.inventory !== 'fresh') {
          data.append(setNode('p',nodeInventory?.inventory === 'stale' ? 'Inventory out of date' : 'Inventory unavailable'));
          return;
        }
        const options = byNode.get(node.id) || [];
        if (!options.length) { data.append(setNode('p','No virtual machines or containers')); return; }
        const rows = setNode('ul');
        let index = 0;
        function more() {
          for (const {kind,item} of options.slice(index,index+20)) {
            const entry = setNode('li');
            entry.append(button(kind+': '+item.name,()=>onWorkload(item)));
            rows.append(entry);
          }
          index = Math.min(index+20,options.length);
          load.hidden = index===options.length;
        }
        const load = button('Show more on '+node.name,more);
        data.append(rows,load);
        more();
      }
      details.append(summary,selectNode,data);
      details.addEventListener('toggle',()=>{
        if (!root.contains(details) || disposed) return;
        if (details.open) openNodes.add(node.id); else openNodes.delete(node.id);
        fill();
      });
      item.append(details);
      list.append(item);
      fill();
    }
    root.replaceChildren(label,list);
  }
  return {render,dispose() { disposed=true; openNodes.clear(); root.replaceChildren(); root.hidden=true; }};
}
