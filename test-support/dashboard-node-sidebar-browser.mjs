import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.LIGHTNAS_TEST_PLAYWRIGHT || 'playwright');
const source=await readFile(new URL('../public/dashboard-node-sidebar.js',import.meta.url));
const html=`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<nav><div>Dashboard</div><div id="nodes"></div><a id="global" href="#vms">All virtual machines</a></nav>
<output id="scope"></output><output id="detail"></output>
<script type="module">
import {createDashboardNodeSidebar} from '/module.js';
const node=(id,name,local)=>({id,name,local});
const view={availability:'enabled', sidebar:{selected:{kind:'node',id:'home'}, nodes:[node('home','Home',true),node('lab','Lab',false)],groups:[{id:'dev',name:'Development'}]},
 global:{nodes:[{nodeId:'home',inventory:'fresh'},{nodeId:'lab',inventory:'stale'}], workloads:{
 vms:[{key:'home-vm-101',nodeId:'home',name:'web-01'}], containers:[{key:'home-ct-101',nodeId:'home',name:'files'}],apps:[]}}};
const sidebar=createDashboardNodeSidebar(document.querySelector('#nodes'),{
 onSelect(scope){view.sidebar.selected=scope;document.querySelector('#scope').textContent=scope.kind+':'+(scope.id||'all');sidebar.render(view);},
 onWorkload(item){document.querySelector('#detail').textContent=item.key;}
});
window.hideFixture=()=>sidebar.render({...view,sidebar:null});window.showFixture=()=>sidebar.render(view);
window.signoutFixture=()=>sidebar.dispose();sidebar.render(view);
</script>`;
const srv=createServer((req,res)=>{
  if(req.url==='/module.js'){res.setHeader('Content-Type','text/javascript');return res.end(source);}
  res.setHeader('Content-Type','text/html');res.end(html);
});
srv.listen(0,'127.0.0.1'); await once(srv,'listening');
try{
 const browser=await chromium.launch({executablePath:process.env.LIGHTNAS_TEST_CHROMIUM});
 try {
  const page=await browser.newPage({viewport:{width:390,height:700}});
  await page.goto('http://127.0.0.1:'+srv.address().port);
  await page.getByText('Home (This NAS)',{exact:true}).locator('xpath=self::summary').click();
  await page.getByRole('button',{name:'Virtual machines: web-01'}).click();
  assert.equal(await page.locator('#detail').textContent(),'home-vm-101');
  assert.equal(await page.locator('#scope').textContent(),'');
  await page.getByText('Lab',{exact:true}).locator('xpath=self::summary').click();
  await page.getByText('Inventory out of date').waitFor();
  await page.getByText('Home (This NAS)',{exact:true}).locator('xpath=self::summary').click();
  assert.equal(await page.getByRole('button',{name:'Virtual machines: web-01'}).count(),0);
  assert.equal(await page.getByText('Inventory out of date').isVisible(),true);
  await page.getByRole('combobox',{name:'Dashboard node or group'}).selectOption({label:'Development'});
  assert.equal(await page.locator('#scope').textContent(),'group:dev');
  assert.equal(await page.getByText('Inventory out of date').isVisible(),true);
  await page.evaluate(()=>window.hideFixture());
  assert.equal(await page.locator('#nodes').isVisible(),false);
  assert.equal(await page.locator('#global').getAttribute('href'),'#vms');
  await page.evaluate(()=>window.showFixture());
  assert.equal(await page.getByText('Inventory out of date').isVisible(),true);
  await page.evaluate(()=>{window.signoutFixture();window.showFixture();});
  assert.equal(await page.locator('#nodes').isVisible(),false);
  console.log('PASS: select and expand remain independent, stale data stays unavailable, hiding Nodes leaves global VMs and sign-out clears the sidebar.');
 } finally { await browser.close(); }
} finally { await new Promise(resolve=>srv.close(resolve)); }
