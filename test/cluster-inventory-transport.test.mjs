import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,createHash,X509Certificate} from 'node:crypto';
import {mkdtemp, readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:https';
import {createLocalInventorySigner} from '../src/cluster-inventory-exchange.mjs';
import {openInventoryChallenges} from '../src/cluster-inventory-challenges.mjs';
import {createClusterInventoryRegistry} from '../src/cluster-inventory-registry.mjs';
import {openClusterNodeEnrollments} from '../src/cluster-node-enrollments.mjs';
import {createClusterInventoryTransport} from '../src/cluster-inventory-transport.mjs';

test('private mTLS inventory flow scopes signed reports to enrolled certificates',async t=>{
  const root=await mkdtemp(join(tmpdir(),'lightnas-mtls-inventory-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const ssl=(...args)=>execFileSync('openssl',args,{cwd:root,stdio:'ignore',timeout:10000});
  ssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1',
    '-subj','/CN=Disposable Inventory CA','-addext','basicConstraints=critical,CA:TRUE',
    '-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout','ca.key','-out','ca.pem');
  const ca=await readFile(join(root,'ca.pem'));
  async function identity(name){
    ssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-subj','/CN='+name,
      ...(name==='server'?['-addext','subjectAltName=IP:127.0.0.1']:['-addext','extendedKeyUsage=clientAuth']),
      '-keyout',name+'.key','-out',name+'.csr');
    ssl('x509','-req','-in',name+'.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial',
      '-copy_extensions','copy','-days','1','-out',name+'.pem');
    const cert=await readFile(join(root,name+'.pem'));
    return {cert,key:await readFile(join(root,name+'.key')),fp:createHash('sha256').update(new X509Certificate(cert).raw).digest('hex')};
  }
  const tls=await identity('server'), lab=await identity('lab'), alt=await identity('alt'), unknown=await identity('unknown');
  const directory=join(root,'enrollments');await mkdir(directory,{mode:0o700});
  const owner=Symbol('verified-owner-fixture');
  const authority=openClusterNodeEnrollments(directory,{authorizeChange:ctx=>ctx===owner});
  t.after(()=>authority.close());
  const signers=new Map();
  const audience='controller';
  for(const [nodeId,who] of [['lab',lab],['alt',alt]]){
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const row={nodeId,generation:1,active:true,publicKey:publicKey.export({format:'pem',type:'spki'}),fingerprint:who.fp};
    assert.deepEqual(await authority.enroll(owner,{...row,expectedGeneration:0}),{changed:true,generation:1});
    signers.set(nodeId,createLocalInventorySigner({nodeId,audience,privateKey:privateKey.export({format:'pem',type:'pkcs8'}),
       collect:()=>({vms:[{id:'101',name:nodeId+' VM'}],containers:[],apps:[]})}));
  }
  const challenges=await openInventoryChallenges(join(root,'challenges'));
  const registry=createClusterInventoryRegistry({audience,challenges,getEnrollment:authority.getEnrollment});
  let licensed=true;
  const server=createClusterInventoryTransport({tls:{cert:tls.cert,key:tls.key,ca},registry,
    allowed:()=>licensed,lookupPeer:authority.lookupPeer});
  await new Promise((done,fail)=>server.once('error',fail).listen(0,'127.0.0.1',done));
  try{
    const call=(who,path,payload=Buffer.alloc(0),extra={})=>new Promise((done,fail)=>{
      const req=request({host:'127.0.0.1',port:server.address().port,method:'POST',path,agent:false,ca,
         ...(who?{key:who.key,cert:who.cert}:{}),
         headers:{'content-length':payload.length,...extra}},res=>{
        const chunks=[];res.on('data',c=>chunks.push(c));res.once('error',fail);
        res.once('end',()=>{const b=Buffer.concat(chunks);done({status:res.statusCode,body:b.length?JSON.parse(b):null});});
      });
      req.setTimeout(3000,()=>req.destroy(Error('fixture timed out')));
      req.once('error',fail);req.end(payload);
    });
    const challenge='/internal/v1/inventory/challenge';
    await assert.rejects(call(null,challenge));
    assert.equal((await call(unknown,challenge)).status,403);
    const issued=await call(lab,challenge);
    assert.equal(issued.status,201);assert.equal(issued.body.nodeId,'lab');
    const report=await signers.get('lab')(issued.body);
    const path='/internal/v1/inventory/reports/'+issued.body.value;
    const headers={'content-type':'application/octet-stream','x-lightnas-inventory-signature':report.signature.toString('base64url')};
    assert.equal((await call(alt,path,report.payload,headers)).status,409);
    assert.equal((await call(lab,path,report.payload,{'content-type':'application/octet-stream'})).status,400);
    assert.equal((await call(lab,path,Buffer.alloc(1024*1024+1),headers)).status,413);
    assert.equal((await call(lab,path,report.payload,headers)).status,204);
    assert.equal((await call(lab,path,report.payload,headers)).status,409);
    const issuedAlt=await call(alt,challenge);
    assert.equal(issuedAlt.status,201);
    const reportAlt=await signers.get('alt')(issuedAlt.body);
    assert.equal((await call(alt,'/internal/v1/inventory/reports/'+issuedAlt.body.value,reportAlt.payload,
      {...headers,'x-lightnas-inventory-signature':reportAlt.signature.toString('base64url')})).status,204);
    const options={enterprise:true,enabled:true,localNodeId:'local',
      nodes:[{id:'local',name:'Home'},{id:'lab',name:'Lab'},{id:'alt',name:'Alt'}]};
    const names=async()=> (await registry.workspace(options)).global.workloads.vms.map(w=>w.name).sort();
    assert.deepEqual(await names(),['alt VM','lab VM']);
    licensed=false;
    assert.equal((await call(lab,challenge)).status,403);
    licensed=true;
    assert.deepEqual(await authority.revoke(owner,{nodeId:'lab',expectedGeneration:1}),{changed:true,generation:2});
    assert.equal((await call(lab,challenge)).status,403);
    assert.deepEqual(await names(),['alt VM']);
  }finally{await new Promise(done=>server.close(done));}
});
