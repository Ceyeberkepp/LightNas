import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {request} from 'node:https';

test('fresh Community and signed paid Support cannot operate Enterprise-only features',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ln-community-fixture-'));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const receipt=join(dir,'receipt.json');
 let server,cookie,browser;
 try{
  Object.assign(process.env,{NAS_DATA_FILE:join(dir,'state.json'),NAS_SHARE_ROOT:join(dir,'files'),
    LIGHTNAS_HOST_SOCKET:join(dir,'absent-host.sock'),LIGHTNAS_STORAGE_AGENT_SOCKET:join(dir,'absent-agent.sock'),
    LIGHTNAS_LDS_STATE_DIR:join(dir,'absent-lds'),LIGHTNAS_UPDATE_MANIFEST_URL:'',LIGHTNAS_LICENSE_SERVER_URL:'',
    LIGHTNAS_LICENSE_RECEIPT:receipt,LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:publicKey.export({type:'spki',format:'pem'})});
  const certFile=join(dir,'cert.pem'), keyFile=join(dir,'key.pem');
  execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',keyFile,'-out',certFile],{stdio:'ignore'});
  const ca=await readFile(certFile);
  const {createServer}=await import('../src/server.mjs');
  server=createServer({tls:{cert:ca,key:await readFile(keyFile)}});
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  const port=server.address().port,origin='https://127.0.0.1:'+port;
  const call=(path,method='GET',data)=>new Promise((ok,fail)=>{
    const body=data===undefined?null:JSON.stringify(data);
    const req=request({hostname:'127.0.0.1',port,path,method,ca,headers:{origin,'x-lightnas-request':'1',
      ...(cookie?{cookie}:{}),...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})}},res=>{
        const output=[];res.on('data',d=>output.push(d));res.once('error',fail);
        res.on('end',()=>{try{ok({status:res.statusCode,body:JSON.parse(Buffer.concat(output).toString()),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]});}catch(e){fail(e);}});
    });req.setTimeout(15000,()=>req.destroy(Error('fixture timed out')));req.once('error',fail);req.end(body);
  });
  const password=randomBytes(24).toString('hex');
  const setup=await call('/api/setup','POST',{deviceName:'community-fixture',username:'owner',password,timezone:'UTC'});
  assert.equal(setup.status,201);cookie=setup.cookie;
  const initial=(await call('/api/license')).body;assert.equal(initial.edition,'community');
  async function assertLocks(support){
    const license=(await call('/api/license')).body;
    assert.equal(license.edition,'community');assert.equal(license.supportAvailable,support);
    const {premium}= (await call('/api/features')).body;
    assert.equal(premium.support,support);
    for(const feature of ['distributed_lds','advanced_kubernetes','compliance_assessments','branding'])assert.equal(premium.features[feature],false);
    assert.equal((await call('/api/lds/cluster')).body.locked,true);
    for(const [path,method,body] of [
      ['/api/lds/cluster','POST',{}],['/api/lds/mount','POST',{operation:'mount',confirm:false}],
      ['/api/lds/mount','POST',{operation:'unmount',confirm:false}],
      ['/api/storage/agent/kubernetes'],['/api/storage/agent/preview','POST',{type:'kubernetes.install'}],
      ['/api/admin/compliance?profile=baseline'],['/api/branding/logo','DELETE'],['/api/branding/favicon','DELETE'],
    ]){
      const r=await call(path,method,body);assert.equal(r.status,403,path);assert.equal(r.body.code,'FEATURE_LOCKED',path);
    }
    assert.equal((await call('/api/branding')).body.defaultBranding,true);
    await assert.rejects(stat(join(dir,'branding')),{code:'ENOENT'});
  }
  const require=createRequire(import.meta.url);
  const {chromium}=require(process.env.LIGHTNAS_QA_PLAYWRIGHT);
  browser=await chromium.launch({executablePath:process.env.LIGHTNAS_QA_CHROME||undefined,args:['--no-sandbox']});

  async function assertBrowser(paid,width){
    const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width,height:900}});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    page.setDefaultTimeout(12000);
    try{
      const login=await context.request.post(origin+'/api/login',{
        headers:{origin,'x-lightnas-request':'1'},data:{username:'owner',password}});
      assert.equal(login.status(),200,'Fixture owner sign-in');
      await page.goto(origin+'/#lds');
      const content=page.locator('#content');
      const route=async name=>{
        await page.evaluate(view=>{location.hash=view;},name);
        await page.waitForFunction(view=>document.querySelector('#content')?.dataset.currentView===view,name);
      };
      await route('lds');
      await content.getByRole('heading',{name:/LDS management/}).waitFor();
      assert.equal(await content.locator('#lds-initialize,#lds-live-mount,#lds-refresh').count(),0);
      await page.waitForFunction(()=>document.querySelector('#nav [data-view="lds"]')?.getAttribute('aria-label')==='LDS — Enterprise required');
      assert.equal(await page.locator('#nav [data-view="lds"] [data-premium-lock]:not([hidden])').count(),1);

      await route('kubernetes');
      await content.getByRole('heading',{name:/Kubernetes management/}).waitFor();
      assert.equal(await content.locator('#kubernetes-panel,[data-k8s-refresh]').count(),0);
      assert.equal(await page.locator('#nav [data-view="kubernetes"] [data-premium-lock]:not([hidden])').count(),1);

      await route('admin');
      const openCompliance=content.getByRole('button',{name:'Open compliance',exact:true});
      await openCompliance.click();
      await content.getByRole('heading',{name:/Compliance readiness/}).waitFor();
      assert.equal(await content.locator('[data-compliance-scan]').count(),0);

      console.log('PASS locked LDS, Kubernetes and Compliance controls hidden at '+width+'px');
      await content.locator('.admin-center-nav [data-admin-section="settings"]').click();
      await content.getByRole('button',{name:'Appliance identity & branding',exact:true}).first().click();
      await content.getByRole('heading',{name:/Custom branding/}).waitFor();
      assert.equal(await content.locator('#logo-upload,#favicon-upload,[name="accentColor"]').count(),0);
      assert.ok(await content.locator('#settings-form [name="deviceName"]').isEnabled());
      assert.ok(await content.locator('#settings-form [name="timezone"]').isEnabled());

      for (const view of ['vms','containers']){
        await route(view);
        assert.equal(await page.locator('#nav [data-view="'+view+'"] [data-premium-lock]').count(),0);
        assert.equal(await content.getByText('Activate a verified Enterprise license in Software Updates & Licensing.').count(),0);
      }
      await page.waitForFunction(expectLocked=>document.querySelector('.sidebar-foot [data-view="support"]')?.dataset.locked===expectLocked,String(!paid));
      assert.deepEqual(errors,[]);
      console.log('PASS visible LDS, Kubernetes, Compliance and branding locks; VM/CT remain available; Support '+(paid?'unlocked':'locked')+' at '+width+'px');
    }finally{await context.close();}
  }
  await assertLocks(false);
  for(const width of [1440,390])await assertBrowser(false,width);

  const payload=Buffer.from(JSON.stringify({instanceId:initial.instanceId,edition:'community',expiresAt:new Date(Date.now()+10*60000).toISOString(),
    features:{support:true,distributed_lds:true,advanced_kubernetes:true,compliance_assessments:true,branding:true}}));
  await writeFile(receipt,JSON.stringify({payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')}),{mode:0o600});
  await assertLocks(true);
  for(const width of [1440,390])await assertBrowser(true,width);
  console.log('PASS fresh Community locks LDS init/mount/unmount, Kubernetes, Compliance, branding; signed paid Community unlocks Support only');
 }finally{await browser?.close();if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}await rm(dir,{force:true,recursive:true});}
});
