import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createClusterNetworkEvidenceView, CLUSTER_NETWORK_REVIEW_PATH} from '../public/cluster-network-evidence.js';

const payload = JSON.parse(readFileSync(0,'utf8'));
const doc = {createElement(tag) {
  return {tag, ownerDocument:doc, children:[], style:{}, textContent:'',
    append(...values) { this.children.push(...values); },
    replaceChildren(...values) { this.children = values; },
    setAttribute() {},
  };
}};
const root = doc.createElement('section');
const flatten = node => [node,...node.children.flatMap(flatten)];
const visible = () => flatten(root).map(node=>node.textContent);
const expectations = new Map([
  ['fresh','Matches declared network'],
  ['stale','Observation out of date'],
  ['missing','Not observed'],
  ['wrong VLAN','Network type or VLAN/VNI does not match'],
]);
const expected = expectations.get(process.argv[2]);
assert.ok(expected);
let count = 0;
const view = createClusterNetworkEvidenceView(root,async (path, options) => {
  assert.equal(path,CLUSTER_NETWORK_REVIEW_PATH);
  assert.equal(options.method,'GET');
  if (++count === 1) return {status:200,json:async()=>payload};
  return {status:403,json:()=>assert.fail('The UI must not parse the denial body.')};
});
await view.refresh();
assert.ok(visible().includes(expected),JSON.stringify(visible()));
assert.ok(!flatten(root).some(node=>['a','form','button'].includes(node.tag)));
await view.refresh();
assert.equal(flatten(root).filter(node=>node.tag==='table').length,0);
assert.ok(visible().includes('Cluster network evidence is unavailable.'));
