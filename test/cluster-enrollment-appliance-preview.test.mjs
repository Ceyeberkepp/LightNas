import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtemp, mkdir, rm, readFile, writeFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request} from 'node:https';
import {createRequire} from 'node:module';
import {openClusterNodeEnrollments} from '../src/cluster-node-enrollments.mjs';
import {openInventoryChallenges} from '../src/cluster-inventory-challenges.mjs';
import {createClusterInventoryRegistry} from '../src/cluster-inventory-registry.mjs';
import {createLocalInventorySigner} from '../src/cluster-inventory-exchange.mjs';
test('appliance preview requires explicit startup, current owner credentials and licensed capability',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ln-admin-enrollment-'));
  const directory=join(root,'enroll');
  const db=join(directory,'node-enrollments.sqlite3');
  const receipt=join(root,'entitlement.json');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const servers=[];
  let peerStore,browser;
  try{
    await mkdir(directory,{mode:0o700});
    await mkdir(join(root,'shares'),{mode:0o700});
    execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',join(root,'tls.key'),'-out',join(root,'tls.pem')],{stdio:'ignore'});
    const tls={cert:await readFile(join(root,'tls.pem')),key:await readFile(join(root,'tls.key'))};
    Object.assign(process.env,{NAS_DATA_FILE:join(root,'state.json'),NAS_SHARE_ROOT:join(root,'shares'),
      LIGHTNAS_LICENSE_RECEIPT:receipt,LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:publicKey.export({type:'spki',format:'pem'}),
      LIGHTNAS_UPDATE_MANIFEST_URL:'',LIGHTNAS_LICENSE_SERVER_URL:''});
    const {createServer}=await import('../src/server.mjs');
    const challenges=await openInventoryChallenges(join(root,'challenges'));
    let timeOffset=0;
    const registry=createClusterInventoryRegistry({audience:'controller',challenges,clock:()=>Date.now()+timeOffset,getEnrollment:n=>peerStore?.getEnrollment(n)});
    let scopeReads=0, scopeAvailable=true;
    async function start(enabled){
      const server=createServer({tls,...(enabled?{clusterEnrollmentPreviewDirectory:directory,
        clusterWorkspacePreview:{registry,resolveOwnerScope:username=>{
          assert.equal(username,'owner');scopeReads++;
          if(!scopeAvailable)throw Error('Synthetic scope unavailable');
          return {enabled:true,localNodeId:'local',
            nodes:[{id:'local',name:'Home'},{id:'lab',name:'Lab'},{id:'ghost',name:'Do not report'}],
            groups:[{id:'mixed',name:'Lab group',members:['lab','ghost']}],
            localSnapshot:{nodeId:'local',observedAt:Date.now(),vms:[{id:'101',name:'local VM'}],containers:[],apps:[]}};
        }}}:{})});
      servers.push(server);
      await new Promise((done,fail)=>server.once('error',fail).listen(0,'127.0.0.1',done));
      const port=server.address().port,origin='https://127.0.0.1:'+port;
      return Object.assign((path,data,cookie,extra={})=>new Promise((done,fail)=>{
        const body=data===undefined?null:JSON.stringify(data);
        const req=request({hostname:'127.0.0.1',port,ca:tls.cert,agent:false,path,method:body?'POST':'GET',
          headers:{origin,'x-lightnas-request':'1',...(cookie?{cookie}:{}),
            ...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{}),...extra}},res=>{
          const chunks=[];res.on('data',ch=>chunks.push(ch));res.once('error',fail);
          res.once('end',()=>done({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString()),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]}));
        });
        req.setTimeout(10000,()=>req.destroy(Error('fixture timed out')));
        req.once('error',fail);req.end(body);
      }),{origin});
    }
    const defaultCall=await start(false), call=await start(true);
    const endpoint='/api/admin/cluster-preview/enrollments', view='/api/admin/cluster-preview/workspace';
    const nodeKeys=generateKeyPairSync('ed25519');
    const currentPassword=randomBytes(24).toString('hex');
    const setup=await call('/api/setup',{deviceName:'enrollment-lab',username:'owner',password:currentPassword,timezone:'UTC'});
    assert.equal(setup.status,201,JSON.stringify(setup.body));
    const owner=setup.cookie;
    const record={operation:'enroll',confirm:true,currentPassword,nodeId:'lab',expectedGeneration:0,
      fingerprint:randomBytes(32).toString('hex'),publicKey:nodeKeys.publicKey.export({type:'spki',format:'pem'})};
    assert.equal((await defaultCall(endpoint,record,owner)).status,404);
    assert.equal((await defaultCall(endpoint,undefined,owner)).status,404);
    assert.equal((await defaultCall(view,undefined,owner)).status,404);
    assert.equal((await call(view,undefined,owner)).body.code,'FEATURE_LOCKED');
    assert.equal((await call(endpoint,record,owner)).body.code,'FEATURE_LOCKED');
    await assert.rejects(stat(db),{code:'ENOENT'});
    const {instanceId}=(await call('/api/license',undefined,owner)).body;
    const payload=Buffer.from(JSON.stringify({instanceId,edition:'enterprise',expiresAt:new Date(Date.now()+60000).toISOString(),features:{centralized_management:true}}));
    await writeFile(receipt,JSON.stringify({payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')}));
    assert.equal((await call(endpoint,record)).status,403);
    const created=await call('/api/users',{username:'delegate',password:currentPassword,permissions:['nav.users','settings.manage']},owner);
    assert.equal(created.status,201,JSON.stringify(created.body));
    const logged=await call('/api/login',{username:'delegate',password:currentPassword});
    assert.equal(logged.status,200,JSON.stringify(logged.body));
    assert.equal((await call(endpoint,record,logged.cookie)).status,403);
    assert.equal((await call(view,undefined,logged.cookie)).status,403);
    assert.equal((await call(view,undefined,owner,{authorization:'Bearer fixture'})).status,403);
    assert.equal((await call(view+'?nodeIds=ghost',undefined,owner)).status,400);
    assert.equal(scopeReads,0);
    assert.equal((await call(endpoint,record,owner,{authorization:'Bearer fixture'})).status,403);
    assert.equal((await call(endpoint,record,owner,{origin:'https://other.invalid'})).status,403);
    assert.equal((await call(endpoint,record,owner,{'x-lightnas-request':'0'})).status,403);
    assert.equal((await call(endpoint,{...record,currentPassword:'wrong'},owner)).status,403);
    assert.equal((await call(endpoint,{...record,confirm:false},owner)).status,400);
    await assert.rejects(stat(db),{code:'ENOENT'});
    assert.equal((await call(endpoint,undefined,logged.cookie)).status,403);
    assert.equal((await call(endpoint+'?nodeId=lab',undefined,owner)).status,400);
    const before=await call(endpoint,undefined,owner);
    assert.equal(before.status,200);
    assert.deepEqual(before.body.nodes.find(row=>row.nodeId==='lab'),{nodeId:'lab',name:'Lab',state:'not-enrolled',expectedGeneration:0});
    for (const nodeId of ['local','outside']) {
      assert.equal((await call(endpoint,{...record,nodeId},owner)).status,403);
      assert.equal((await call(endpoint,{operation:'revoke',confirm:true,currentPassword,nodeId,expectedGeneration:0},owner)).status,403);
    }
    scopeAvailable=false;
    assert.equal((await call(endpoint,record,owner)).status,503);
    await assert.rejects(stat(db),{code:'ENOENT'});
    scopeAvailable=true;
    const accepted=await call(endpoint,record,owner);
    assert.deepEqual([accepted.status,accepted.body],[200,{changed:true,generation:1}]);
    const after=await call(endpoint,undefined,owner);
    assert.deepEqual(after.body.nodes.find(row=>row.nodeId==='lab'),{nodeId:'lab',name:'Lab',state:'enrolled',expectedGeneration:1});
    assert.ok(!JSON.stringify(after.body).includes(record.fingerprint));
    assert.equal((await call(endpoint,record,owner)).body.reason,'stale');
    peerStore=openClusterNodeEnrollments(directory,{authorizeChange:()=>false});
    const signer=createLocalInventorySigner({audience:'controller',nodeId:'lab',
      privateKey:nodeKeys.privateKey.export({type:'pkcs8',format:'pem'}),
      collect:()=>({vms:[{id:'101',name:'lab VM'}],containers:[{id:'101',name:'lab CT'}],apps:[{id:'app1',name:'lab App'}]})});
    const challenge=await registry.issue('lab');
    assert.equal(await registry.submit(challenge.value,await signer(challenge)),true);
    const selected=await call(view+'?kind=group&id=mixed',undefined,owner);
    assert.equal(selected.status,200);
    assert.deepEqual(selected.body.dashboard.workloads.vms.map(row=>row.name),['lab VM']);
    assert.deepEqual(selected.body.global.workloads.vms.map(row=>row.name).sort(),['lab VM','local VM']);
    assert.deepEqual(selected.body.sidebar.nodes.map(row=>row.id),['local','lab']);
    assert.ok(!JSON.stringify(selected.body).includes(record.fingerprint));
    let page;
    if(process.env.LIGHTNAS_TEST_PLAYWRIGHT){
      const {chromium}=createRequire(import.meta.url)(process.env.LIGHTNAS_TEST_PLAYWRIGHT);
      browser=await chromium.launch({executablePath:process.env.LIGHTNAS_TEST_CHROMIUM});
      page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:390,height:740}});
      page.setDefaultTimeout(10000);
      await page.route('**/*',route=>route.request().url().startsWith(call.origin+'/')?route.continue():route.abort());
      await page.context().addCookies([{name:'nas_session',value:owner.split('=')[1],url:call.origin,httpOnly:true,secure:true,sameSite:'Strict'}]);
      await page.goto(call.origin+'/#admin');
      const enrollment=page.getByRole('region',{name:'Cluster enrollment status'});
      await enrollment.getByText('Lab: Enrolled · Fresh signed report',{exact:true}).waitFor();
      await enrollment.getByText('Enrollment revision: 1',{exact:true}).waitFor();
      timeOffset=180_000;
      await enrollment.getByRole('button',{name:'Refresh enrollment status'}).click();
      await enrollment.getByText('Lab: Enrolled · No fresh signed report',{exact:true}).waitFor();
      timeOffset=0;
      await enrollment.getByRole('button',{name:'Refresh enrollment status'}).click();
      await enrollment.getByText('Lab: Enrolled · Fresh signed report',{exact:true}).waitFor();
      await enrollment.getByText('Enrollment authorizes signed reports.',{exact:false}).waitFor();
      await page.goto(call.origin+'/#home');
      await enrollment.waitFor({state:'detached'});
      const sidebar=page.locator('#dashboard-node-preview');
      await sidebar.waitFor({state:'attached',timeout:10000});
      assert.equal(await sidebar.evaluate(el=>el.previousElementSibling?.dataset.view),'home');
      await page.locator('#mobile-more').click();
      await sidebar.getByRole('combobox').selectOption({label:'Lab group'});
      await page.getByRole('region',{name:'Dashboard node inventory'}).getByRole('button',{name:'lab VM · Lab'}).waitFor();
      await page.locator('#nav a[data-view="vms"]').click();
      const combined=page.getByRole('region',{name:'All nodes: Virtual machines'});
      await combined.getByRole('button',{name:'local VM · Home'}).waitFor();
      await combined.getByRole('button',{name:'lab VM · Lab'}).click();
      await page.getByRole('dialog',{name:'Read-only workload details'}).getByText('Node: Lab').waitFor();
      await page.getByRole('button',{name:'Close',exact:true}).click();
      for (const [hash,section,name] of [['containers','Containers','lab CT'],['apps','Installed apps','lab App']]){
        await page.locator('#mobile-more').click();
        await page.locator('#nav a[data-view="'+hash+'"]').click();
        await page.getByRole('region',{name:'All nodes: '+section}).getByRole('button',{name:name+' · Lab'}).waitFor();
      }
      await page.locator('#mobile-more').click();
      await page.locator('#nav a[data-view="vms"]').click();
    }
    assert.deepEqual((await call(endpoint,{operation:'revoke',confirm:true,currentPassword,nodeId:'lab',expectedGeneration:1},owner)).body,
       {changed:true,generation:2});
    if(page){
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      const combined=page.getByRole('region',{name:'All nodes: Virtual machines'});
      await combined.getByRole('button',{name:'lab VM · Lab'}).waitFor({state:'detached'});
      assert.equal(await combined.getByRole('button',{name:'local VM · Home'}).count(),1);

    }
    const inactive=await call(endpoint,undefined,owner);
    assert.deepEqual(inactive.body.nodes.find(row=>row.nodeId==='lab'),{nodeId:'lab',name:'Lab',state:'revoked',expectedGeneration:2});
    const revoked=await call(view+'?kind=group&id=mixed',undefined,owner);
    assert.equal(revoked.status,200);
    assert.deepEqual(revoked.body.sidebar.nodes.map(row=>row.id),['local']);
    assert.deepEqual(revoked.body.global.workloads.vms.map(row=>row.name),['local VM']);
    assert.deepEqual(revoked.body.dashboard.scope,{kind:'node',id:'local'});
    await rm(receipt);
    assert.equal((await call(view,undefined,owner)).body.code,'FEATURE_LOCKED');
    if(page){
      await page.locator('#mobile-more').click();
      await page.locator('#logout').click();
      await page.locator('#dashboard-node-preview').waitFor({state:'detached'});
      await page.locator('#cluster-workspace-preview').waitFor({state:'detached'});
      console.log('PASS: full LightNAS mobile UI shows scoped Dashboard, combined VM/CT/App rows and safe details; revoked node and sign-out clear preview.');
    }
  }finally{
    await browser?.close();
    await Promise.all(servers.map(server=>new Promise(done=>server.close(done))));
    peerStore?.close();
    await rm(root,{recursive:true,force:true});
  }
});
