import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {openInventoryChallenges} from '../src/cluster-inventory-challenges.mjs';
import {createLocalInventorySigner} from '../src/cluster-inventory-exchange.mjs';
import {createClusterInventoryRegistry} from '../src/cluster-inventory-registry.mjs';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.LIGHTNAS_TEST_PLAYWRIGHT || 'playwright');
const src=await readFile(new URL('../public/dashboard-node-sidebar.js',import.meta.url));
const base=await mkdtemp(join(tmpdir(),'lightnas-signed-dashboard-'));
const challenge=await openInventoryChallenges(join(base,'store'));
const audience='fixture-nas';
const nodes=[{id:'home',name:'Home'},{id:'lab',name:'Lab'}];
const enrollment=new Map();
const registry=createClusterInventoryRegistry({audience,challenges:challenge,getEnrollment:id=>enrollment.get(id)});
const nodeId='lab';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const row={nodeId,active:true,generation:1,publicKey:publicKey.export({type:'spki',format:'pem'})};
enrollment.set(nodeId,row);
const signer=createLocalInventorySigner({nodeId,audience,privateKey:privateKey.export({type:'pkcs8',format:'pem'}),
  collect:()=>({vms:[{id:'101',name:'Lab VM'}],containers:[],apps:[]})});
const pending=await registry.issue(nodeId);
assert.equal(await registry.submit(pending.value,await signer(pending)),true);
const localSnapshot={nodeId:'home',observedAt:Date.now(),vms:[{id:'101',name:'Home VM'}],containers:[],apps:[]};
const html=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<nav><p>Dashboard</p><div id="nodes"></div><a href="#vm-list">Virtual machines</a></nav>
<p>Dashboard virtual machines</p><output id="local"></output>
<p>All virtual machines</p><output id="vm-list"></output><output id="detail"></output>
<script type="module">
import {createDashboardNodeSidebar} from '/component';
let scope={kind:'node',id:'home'};
const sidebar=createDashboardNodeSidebar(document.querySelector('#nodes'),{onSelect(selection){scope=selection;return refresh();},onWorkload(item){document.querySelector("#detail").textContent=item.key;}});
async function refresh(){
 const url=new URL('/fixture-view',location.origin);
 if(scope.id)url.searchParams.set('selection',scope.id);
 const res=await fetch(url,{cache:'no-store'});
 if(!res.ok)throw Error('Fixture unavailable');
 const state=await res.json();
 sidebar.render(state);
 for(const [id,rows] of [['local',state.dashboard.workloads.vms],['vm-list',state.global.workloads.vms]]){
  document.getElementById(id).textContent=rows.map(row=>row.name).join(', ');
 }
}
window.fixtureRefresh=refresh;await refresh();
</script>`;
const srv=createServer(async (req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/component'){res.setHeader('Content-Type','text/javascript');return res.end(src);}
  if(url.pathname==='/fixture-view'){
    const state=await registry.workspace({enterprise:true,enabled:true,localNodeId:'home',nodes,localSnapshot,
      selection:{kind:'node',id:url.searchParams.get('selection')}});
    res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(state));
  }
  res.setHeader('Content-Type','text/html');res.end(html);
});
srv.listen(0,'127.0.0.1'); await once(srv,'listening');
try {
 const browser=await chromium.launch({executablePath:process.env.LIGHTNAS_TEST_CHROMIUM});
 try {
  const page=await browser.newPage({viewport:{width:390,height:700}});
  await page.goto('http://127.0.0.1:'+srv.address().port);
  await page.getByText('Home VM, Lab VM',{exact:true}).waitFor();
  assert.equal(await page.locator('#local').textContent(),'Home VM');
  await page.getByRole('combobox',{name:'Dashboard node or group'}).selectOption({label:'Lab'});
  await page.waitForFunction(()=>document.querySelector('#local').textContent==='Lab VM');
  assert.equal(await page.locator('#vm-list').textContent(),'Home VM, Lab VM');
  await page.getByText("Lab",{exact:true}).locator("xpath=self::summary").click();
  await page.getByRole("button",{name:"Virtual machines: Lab VM"}).click();
  assert.equal(await page.locator("#detail").textContent(),JSON.stringify(["lab","vms","101"]));
  row.active=false;row.generation++;
  await page.evaluate(()=>window.fixtureRefresh());
  assert.equal(await page.locator('#local').textContent(),'');
  assert.equal(await page.locator('#vm-list').textContent(),'Home VM');
  console.log('PASS: signed Lab VM shown in the combined and selected views, then removed on enrollment revocation.');
 } finally {await browser.close();}
} finally {await new Promise(resolve=>srv.close(resolve));await rm(base,{recursive:true,force:true});}
