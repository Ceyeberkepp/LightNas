import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtemp, mkdir, rm, readFile, writeFile, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request} from 'node:https';
test('appliance preview requires explicit startup, current owner credentials and licensed capability',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ln-admin-enrollment-'));
  const directory=join(root,'enroll');
  const db=join(directory,'node-enrollments.sqlite3');
  const receipt=join(root,'entitlement.json');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const servers=[];
  try{
    await mkdir(directory,{mode:0o700});
    await mkdir(join(root,'shares'),{mode:0o700});
    execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',join(root,'tls.key'),'-out',join(root,'tls.pem')],{stdio:'ignore'});
    const tls={cert:await readFile(join(root,'tls.pem')),key:await readFile(join(root,'tls.key'))};
    Object.assign(process.env,{NAS_DATA_FILE:join(root,'state.json'),NAS_SHARE_ROOT:join(root,'shares'),
      LIGHTNAS_LICENSE_RECEIPT:receipt,LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:publicKey.export({type:'spki',format:'pem'}),
      LIGHTNAS_UPDATE_MANIFEST_URL:'',LIGHTNAS_LICENSE_SERVER_URL:''});
    const {createServer}=await import('../src/server.mjs');
    async function start(enabled){
      const server=createServer({tls,...(enabled?{clusterEnrollmentPreviewDirectory:directory}:{})});
      servers.push(server);
      await new Promise((done,fail)=>server.once('error',fail).listen(0,'127.0.0.1',done));
      const port=server.address().port,origin='https://127.0.0.1:'+port;
      return (path,data,cookie,extra={})=>new Promise((done,fail)=>{
        const body=data===undefined?null:JSON.stringify(data);
        const req=request({hostname:'127.0.0.1',port,ca:tls.cert,agent:false,path,method:body?'POST':'GET',
          headers:{origin,'x-lightnas-request':'1',...(cookie?{cookie}:{}),
            ...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{}),...extra}},res=>{
          const chunks=[];res.on('data',ch=>chunks.push(ch));res.once('error',fail);
          res.once('end',()=>done({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString()),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]}));
        });
        req.setTimeout(10000,()=>req.destroy(Error('fixture timed out')));
        req.once('error',fail);req.end(body);
      });
    }
    const defaultCall=await start(false), call=await start(true);
    const endpoint='/api/admin/cluster-preview/enrollments';
    const currentPassword=randomBytes(24).toString('hex');
    const setup=await call('/api/setup',{deviceName:'enrollment-lab',username:'owner',password:currentPassword,timezone:'UTC'});
    assert.equal(setup.status,201,JSON.stringify(setup.body));
    const owner=setup.cookie;
    const record={operation:'enroll',confirm:true,currentPassword,nodeId:'lab',expectedGeneration:0,
      fingerprint:randomBytes(32).toString('hex'),publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})};
    assert.equal((await defaultCall(endpoint,record,owner)).status,404);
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
    assert.equal((await call(endpoint,record,owner,{authorization:'Bearer fixture'})).status,403);
    assert.equal((await call(endpoint,record,owner,{origin:'https://other.invalid'})).status,403);
    assert.equal((await call(endpoint,record,owner,{'x-lightnas-request':'0'})).status,403);
    assert.equal((await call(endpoint,{...record,currentPassword:'wrong'},owner)).status,403);
    assert.equal((await call(endpoint,{...record,confirm:false},owner)).status,400);
    await assert.rejects(stat(db),{code:'ENOENT'});
    const accepted=await call(endpoint,record,owner);
    assert.deepEqual([accepted.status,accepted.body],[200,{changed:true,generation:1}]);
    assert.equal((await call(endpoint,record,owner)).body.reason,'stale');
    assert.deepEqual((await call(endpoint,{operation:'revoke',confirm:true,currentPassword,nodeId:'lab',expectedGeneration:1},owner)).body,
       {changed:true,generation:2});
  }finally{
    await Promise.all(servers.map(server=>new Promise(done=>server.close(done))));
    await rm(root,{recursive:true,force:true});
  }
});
