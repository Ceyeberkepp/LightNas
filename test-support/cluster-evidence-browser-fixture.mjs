import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.LIGHTNAS_TEST_PLAYWRIGHT || 'playwright');
const moduleSource = await readFile(new URL('../public/cluster-network-evidence.js',import.meta.url));
const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<button id="existing">Existing network control (fixture)</button>
<button id="close">Leave view</button><section id="panel"></section>
<style>table{width:100%}th,td{border:1px solid;padding:4px;white-space:nowrap}</style>
<script type="module">
import {createClusterNetworkEvidenceView} from '/cluster-network-evidence.js';
const view=createClusterNetworkEvidenceView(document.querySelector('#panel'),fetch);
document.querySelector('#close').onclick=()=>view.close();
document.querySelector('#existing').onclick=e=>e.target.dataset.ran='yes';
await view.refresh();
</script>`;
let permit = true;
const requests = [];
const srv = createServer((req,res)=>{
  requests.push([req.method,req.url]);
  if(req.url==='/cluster-network-evidence.js') { res.setHeader('Content-Type','text/javascript'); return res.end(moduleSource); }
  if(req.url==='/v1/cluster/network/review' && req.method==='GET') {
    res.setHeader('Content-Type','application/json');
    if(!permit) { res.statusCode=403; return res.end('{}'); }
    return res.end(JSON.stringify({evidenceOnly:true,nodes:[{nodeId:'Node with a long name '.repeat(4),networks:[
      {vnetId:'management',zoneId:'local',state:'blocked',reason:'encapsulation-mismatch'},
    ]}]}));
  }
  if(req.url==='/') { res.setHeader('Content-Type','text/html'); return res.end(html); }
  res.statusCode=404; res.end();
});
srv.listen(0,'127.0.0.1');
await once(srv,'listening');
try {
  const browser = await chromium.launch({
    executablePath:process.env.LIGHTNAS_TEST_CHROMIUM,
    args:['--no-sandbox'],
  });
  try {
    const page = await browser.newPage({viewport:{width:390,height:720}});
    const origin='http://127.0.0.1:'+srv.address().port;
    await page.goto(origin);
    const region = page.getByRole('region',{name:'Cluster network evidence'});
    await region.getByText('Network type or VLAN/VNI does not match').waitFor();
    assert.equal(await region.getAttribute('tabindex'),'0');
    assert.ok(await region.evaluate(el=>el.scrollWidth>el.clientWidth));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await region.focus();
    assert.ok(await region.evaluate(el=>document.activeElement===el));
    await page.locator('#existing').click();
    assert.equal(await page.locator('#existing').getAttribute('data-ran'),'yes');
    await page.locator('#close').click();
    assert.equal(await region.count(),0);
    permit = false;
    await page.reload();
    await page.getByRole('status').getByText('Cluster network evidence is unavailable.').waitFor();
    assert.equal(await region.count(),0);
    assert.ok(requests.filter(([,path])=>path==='/v1/cluster/network/review').every(([method])=>method==='GET'));
    console.log('PASS: mobile scroll, existing control, route exit and denied inventory in Chromium.');
  } finally { await browser.close(); }
} finally { await new Promise(resolve=>srv.close(resolve)); }
