import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {uploadMissingDesktopFile} from '../desktop/nas-create.mjs';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile,realpath} from 'node:fs/promises';
import {request} from 'node:https';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDesktopPairingProof} from '../desktop/pairing-proof.mjs';
import {redeemDesktopPairing} from '../desktop/pairing-client.mjs';

test('standard HTTPS LightNAS server pairs a read-only desktop only by explicit opt-in',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'ln-desktop-server-')));
  const servers=[];
  t.after(async()=>{
    await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))));
    await rm(dir,{recursive:true,force:true});
  });
  process.env.NAS_DATA_FILE=join(dir,'test-state.json');
  const root=join(dir,'share'),stateDirectory=join(dir,'grants');
  await mkdir(root);await mkdir(stateDirectory,{mode:0o700});
  await writeFile(join(root,'photo.jpg'),'sample');
  const certPath=join(dir,'cert'),keyPath=join(dir,'key');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-out',certPath,'-keyout',keyPath],{stdio:'ignore'});
  const tls={cert:await readFile(certPath),key:await readFile(keyPath)};
  const {createServer}=await import('../src/server.mjs');
  async function listen(options) {
    const server=createServer(options);
    servers.push(server);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return server.address().port;
  }
  async function call(port,path,{body,headers={},method=body?'POST':'GET'}={}) {
    const data=body?JSON.stringify(body):undefined;
    return new Promise((done,fail)=>{
      const req=request({hostname:'127.0.0.1',port,path,method,ca:tls.cert,
        headers:{...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),...headers}},async res=>{
        try {
          const list=[];for await(const bytes of res)list.push(bytes);
          done({status:res.statusCode,headers:res.headers,text:Buffer.concat(list).toString()});
        } catch(error){fail(error);}
      });
      req.on('error',fail);req.end(data);
    });
  }
  const pair='/api/desktop-sync/pair/approve', inventory='/api/desktop-sync/inventory', catalog='/api/desktop-sync/approved-shares';
  assert.equal((await call(await listen({tls}),inventory)).status,404);
  let permitted=true;
  const desktopPreview={stateDirectory,listScopes:owner=>{assert.equal(owner,'owner');return [{id:'photos',identity:'preview/photos',label:'Approved photos',root}];},lookupScope:(actor,shareId,deviceId)=>permitted &&
    actor==='owner' && shareId==='photos' && ['test-desktop','second-desktop'].includes(deviceId)
    ? {root,identity:'preview/photos',canRead:true,canCreate:true}:null};
  const server=createServer({tls,desktopPreview});
  servers.push(server);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const port=server.address().port;
  const origin='https://127.0.0.1:'+port;
  desktopPreview.approvalOrigin=origin;
  const setup=await call(port,'/api/setup',{body:{deviceName:'desktop-fixture',username:'owner',
    password:'Temporary-fixture-628!',timezone:'UTC'},headers:{'X-LightNAS-Request':'1'}});
  assert.equal(setup.status,201);
  const cookie=setup.headers['set-cookie'][0].split(';')[0];
  const approvalHeaders={Origin:origin,Cookie:cookie,'X-LightNAS-Request':'1'};
  assert.equal((await call(port,catalog)).status,403);
  assert.equal((await call(port,catalog,{headers:{...approvalHeaders,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await call(port,catalog,{headers:{...approvalHeaders,Authorization:'Bearer invalid'}})).status,403);
  assert.equal((await call(port,'/api/users',{body:{username:'reader',password:'Temporary-fixture-628!'},headers:approvalHeaders})).status,201);
  const login=await call(port,'/api/login',{body:{username:'reader',password:'Temporary-fixture-628!'},headers:{'X-LightNAS-Request':'1'}});
  const reader=login.headers['set-cookie'][0].split(';')[0];
  assert.equal((await call(port,catalog,{headers:{...approvalHeaders,Cookie:reader}})).status,403);
  const catalogResponse=await call(port,catalog,{headers:{Cookie:cookie,'X-LightNAS-Request':'1'}});
  assert.equal(catalogResponse.status,200);
  assert.deepEqual(JSON.parse(catalogResponse.text),{shares:[{id:'photos',identity:'preview/photos',label:'Approved photos'}]});
  const proof=createDesktopPairingProof();
  const body={shareId:'photos',deviceId:'test-desktop',challenge:proof.challenge};
  assert.equal((await call(port,pair,{body,headers:{Origin:origin}})).status,403);
  assert.equal((await call(port,pair,{body,headers:{Origin:'https://other.invalid',Cookie:cookie,'X-LightNAS-Request':'1'}})).status,403);
  assert.equal((await call(port,pair,{body:{...body,allowUploads:true},headers:approvalHeaders})).status,403);
  const approved=await call(port,pair,{body,headers:approvalHeaders});
  assert.equal(approved.status,201,approved.text);
  const client=await redeemDesktopPairing({origin,ca:tls.cert,expectedIdentity:'preview/photos',
    expectedDeviceId:'test-desktop',allowUploads:false,approvalId:JSON.parse(approved.text).id,verifier:proof.verifier});
  assert.equal(client.createToken,undefined);
  const headers={Authorization:'Bearer '+client.token};
  const listed=await call(port,inventory,{headers});
  assert.equal(listed.status,200,listed.text);
  assert.match(listed.text,/photo\.jpg/);
  const download='/api/desktop-sync/download?path=photo.jpg';
  assert.equal((await call(port,download,{headers})).text,'sample');
  const devices='/api/desktop-sync/devices';
  const secondProof=createDesktopPairingProof();
  const second=await call(port,pair,{body:{...body,deviceId:'second-desktop',challenge:secondProof.challenge},headers:approvalHeaders});
  const secondClient=await redeemDesktopPairing({origin,ca:tls.cert,expectedIdentity:'preview/photos',
    expectedDeviceId:'second-desktop',allowUploads:false,approvalId:JSON.parse(second.text).id,verifier:secondProof.verifier});
  const pendingProof=createDesktopPairingProof();
  const pending=await call(port,pair,{body:{...body,challenge:pendingProof.challenge},headers:approvalHeaders});
  const devicesResult=await call(port,devices,{headers:approvalHeaders});
  assert.equal(devicesResult.status,200);
  assert.deepEqual(JSON.parse(devicesResult.text).devices.map(entry=>entry.deviceId),['second-desktop','test-desktop']);
  assert.doesNotMatch(devicesResult.text,/secret|Hash|root|token/i);
  const revoke={deviceId:'test-desktop',confirm:true};
  assert.equal((await call(port,devices,{body:revoke,headers:{...approvalHeaders,Cookie:reader}})).status,403);
  assert.equal((await call(port,devices,{body:revoke,headers:{...approvalHeaders,Authorization:'Bearer bogus'}})).status,403);
  assert.equal((await call(port,devices,{body:revoke,headers:{...approvalHeaders,Origin:'https://other.invalid'}})).status,403);
  assert.equal((await call(port,devices,{body:{deviceId:revoke.deviceId},headers:approvalHeaders})).status,400);
  const removed=await call(port,devices,{body:revoke,headers:approvalHeaders});
  assert.deepEqual(JSON.parse(removed.text),{revoked:1});
  assert.equal((await call(port,download,{headers})).status,403);
  assert.equal((await call(port,download,{headers:{Authorization:'Bearer '+secondClient.token}})).text,'sample');
  await assert.rejects(redeemDesktopPairing({origin,ca:tls.cert,expectedIdentity:'preview/photos',
    expectedDeviceId:'test-desktop',allowUploads:false,approvalId:JSON.parse(pending.text).id,verifier:pendingProof.verifier}));
  await t.test('the same NAS serves new-file uploads only with a separate grant and host opt-in',
      {skip:process.platform!=='linux'},async()=>{
    const freshGrants=join(dir,'upload-grants'), stage=join(dir,'upload-stage'), local=join(dir,'desktop-local');
    await Promise.all([freshGrants,stage,local].map(path=>mkdir(path,{mode:0o700})));
    let canCreate=false;
    const config={...desktopPreview,stateDirectory:freshGrants,newFileStagingDirectory:stage,
      listScopes:owner=>desktopPreview.listScopes(owner).map(row=>({...row,canCreate})),
      lookupScope:async (...args)=>{
        const scope=await desktopPreview.lookupScope(...args);
        return scope?{...scope,canCreate}:null;
      }};
    const uploadPort=await listen({tls,desktopPreview:config});
    const uploadOrigin=config.approvalOrigin='https://127.0.0.1:'+uploadPort;
    const owner=await call(uploadPort,'/api/login',{body:{username:'owner',password:'Temporary-fixture-628!'},
      headers:{'X-LightNAS-Request':'1'}});
    assert.equal(owner.status,200,owner.text);
    const auth={Origin:uploadOrigin,Cookie:owner.headers['set-cookie'][0].split(';')[0],'X-LightNAS-Request':'1'};
    const uploadProof=createDesktopPairingProof();
    const uploadBody={...body,challenge:uploadProof.challenge,allowUploads:true};
    assert.equal((await call(uploadPort,pair,{body:uploadBody,headers:auth})).status,403);
    const shares=await call(uploadPort,catalog,{headers:auth});
    assert.equal(JSON.parse(shares.text).shares[0].newFileUploads,undefined);
    canCreate=true;
    const enabled=await call(uploadPort,catalog,{headers:auth});
    assert.equal(JSON.parse(enabled.text).shares[0].newFileUploads,true);
    const accepted=await call(uploadPort,pair,{body:uploadBody,headers:auth});
    assert.equal(accepted.status,201,accepted.text);
    const writable=await redeemDesktopPairing({origin:uploadOrigin,ca:tls.cert,expectedIdentity:'preview/photos',
      expectedDeviceId:body.deviceId,allowUploads:true,approvalId:JSON.parse(accepted.text).id,verifier:uploadProof.verifier});
    const bytes='offline work from the paired desktop';
    const stageClient=join(dir,'client-stage');
    await mkdir(stageClient,{mode:0o700});
    for (const name of ['new.txt','later.txt','photo.jpg']) await writeFile(join(local,name),bytes);
    const push=(path,val=writable)=>uploadMissingDesktopFile({client:val,localRoot:local,stagingDirectory:stageClient,
      row:{action:'upload',path,local:createHash('sha256').update(bytes).digest('hex'),remote:null},size:Buffer.byteLength(bytes)});
    assert.equal((await push('new.txt')).status,'created');
    assert.equal(await readFile(join(root,'new.txt'),'utf8'),bytes);
    await assert.rejects(push('photo.jpg'),{status:409});
    assert.equal(await readFile(join(root,'photo.jpg'),'utf8'),'sample');
    canCreate=false;
    await assert.rejects(push('later.txt'),{status:403});
    assert.equal((await call(uploadPort,download,{headers:{Authorization:'Bearer '+writable.token}})).text,'sample');
    canCreate=true;
    const removed=await call(uploadPort,devices,{body:revoke,headers:auth});
    assert.deepEqual(JSON.parse(removed.text),{revoked:2});
    await assert.rejects(push('later.txt'),{status:403});
    await assert.rejects(readFile(join(root,'later.txt')),{code:'ENOENT'});
  });
  permitted=false;
  assert.equal((await call(port,inventory,{headers})).status,403);
  assert.equal((await call(port,download,{headers})).status,403);
});
