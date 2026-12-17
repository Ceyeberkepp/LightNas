import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request} from 'node:https';

test('fresh Community and signed paid Support cannot operate Enterprise-only features',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ln-community-fixture-'));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const receipt=join(dir,'receipt.json');
 let server,cookie;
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
  const setup=await call('/api/setup','POST',{deviceName:'community-fixture',username:'owner',password:randomBytes(24).toString('hex'),timezone:'UTC'});
  assert.equal(setup.status,201);cookie=setup.cookie;
  const initial=(await call('/api/license')).body;assert.equal(initial.edition,'community');
  async function assertLocks(support){
    const license=(await call('/api/license')).body;
    assert.equal(license.edition,'community');assert.equal(license.supportAvailable,support);
    const {premium}= (await call('/api/features')).body;
    assert.equal(premium.support,support);
    for(const feature of ['distributed_lds','advanced_kubernetes','compliance_assessments','branding'])assert.equal(premium.features[feature],false);
    assert.equal((await call('/api/lds/cluster')).body.locked,true);
    assert.equal((await call('/api/lds/mount')).body.canMount,false);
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
  await assertLocks(false);
  const payload=Buffer.from(JSON.stringify({instanceId:initial.instanceId,edition:'community',expiresAt:new Date(Date.now()+60000).toISOString(),
    features:{support:true,distributed_lds:true,advanced_kubernetes:true,compliance_assessments:true,branding:true}}));
  await writeFile(receipt,JSON.stringify({payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')}),{mode:0o600});
  await assertLocks(true);
  console.log('PASS fresh Community locks LDS init/mount/unmount, Kubernetes, Compliance, branding; signed paid Community unlocks Support only');
 }finally{if(server){server.closeAllConnections();await new Promise(ok=>server.close(ok));}await rm(dir,{force:true,recursive:true});}
});
