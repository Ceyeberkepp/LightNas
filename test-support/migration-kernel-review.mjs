import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {readlinkSync} from 'node:fs';
import {request} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.notEqual(process.getuid(),0,'the appliance must not have permission to change links');
assert.match(process.env.LIGHTNAS_OUTSIDE_TEST_NETNS||'',/^net:\[\d+\]$/);
assert.notEqual(readlinkSync('/proc/self/ns/net'),process.env.LIGHTNAS_OUTSIDE_TEST_NETNS);
const ip=(...args)=>JSON.parse(execFileSync('ip',['-j',...args],{encoding:'utf8',timeout:3000}));
const snapshot=()=>({
  links:ip('-d','link','show').map(({ifname,flags,mtu,linkinfo,master})=>({ifname,flags,mtu,linkinfo,master})),
  routes:ip('route','show','table','all'),
});
const before=snapshot();
assert.deepEqual(before.links.map(l=>l.ifname).sort(),['lnlab0','lnlab0.120','lnlab1','lnspare0','lnspare1','lo']);
const root=await mkdtemp(join(tmpdir(),'ln-migration-kernel-review-'));
let appliance;
try{
  execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',join(root,'tls.key'),'-out',join(root,'tls.pem')],{stdio:'ignore'});
  const tls={cert:await readFile(join(root,'tls.pem')),key:await readFile(join(root,'tls.key'))};
  Object.assign(process.env,{NAS_DATA_FILE:join(root,'state.json'),LIGHTNAS_UPDATE_MANIFEST_URL:'',LIGHTNAS_LICENSE_SERVER_URL:''});
  const {createServer}=await import('../src/server.mjs');
  appliance=createServer({tls});
  await new Promise((done,fail)=>appliance.once('error',fail).listen(0,'127.0.0.1',done));
  const port=appliance.address().port, origin='https://127.0.0.1:'+port;
  let cookie;
  const api=(path,input)=>new Promise((done,fail)=>{
    const body=JSON.stringify(input);
    const req=request({hostname:'127.0.0.1',port,ca:tls.cert,path,method:'POST',agent:false,
      headers:{origin,'x-lightnas-request':'1','content-type':'application/json',
        'content-length':Buffer.byteLength(body),...(cookie?{cookie}:{})}},res=>{
      const chunks=[];res.on('data',ch=>chunks.push(ch));res.once('error',fail);
      res.once('end',()=>done({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString()),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]}));
    });
    req.setTimeout(8000,()=>req.destroy(Error('fixture timed out')));
    req.once('error',fail);req.end(body);
  });
  const input={source:'vmware',items:[{id:'vlan',name:'VLAN destination',type:'network'},
    {id:'absent',name:'Missing destination',type:'network'},{id:'down',name:'Down destination',type:'network'}],
    mappings:{vlan:{target:'lnlab0.120'},absent:{target:'lnmissing'},down:{target:'lnspare0'}}};
  const path='/api/migration/plan';
  assert.equal((await api(path,input)).status,401);
  const setup=await api('/api/setup',{deviceName:'link-fixture',username:'owner',password:randomBytes(24).toString('hex'),timezone:'UTC'});
  assert.equal(setup.status,201,JSON.stringify(setup.body));cookie=setup.cookie;
  assert.ok(cookie);
  const response=await api(path,input);
  assert.equal(response.status,200,JSON.stringify(response.body));
  const steps=Object.fromEntries(response.body.steps.map(x=>[x.target,x]));
  assert.deepEqual(steps['lnlab0.120'].localLinkEvidence,{scope:'local-appliance',connectivityVerified:false,
    state:'interface-observed',kind:'vlan',mtu:9000,vlan:120});
  assert.equal(steps.lnmissing.localLinkEvidence.state,'interface-not-found');
  assert.equal(steps.lnspare0.localLinkEvidence.state,'interface-down');
  assert.ok(Object.values(steps).every(step=>step.status==='needs-live-network-check'&&step.localLinkEvidence.connectivityVerified===false));
  assert.equal(response.body.migrationStarted,false);
  assert.deepEqual(response.body.blockers.slice().sort(),['absent','down','vlan']);
  assert.deepEqual(snapshot(),before,'review must not change links, MTUs, VLANs or routes in the fixture');
  console.log('PASS: authenticated LightNAS Migration Review read actual kernel VLAN 120/MTU 9000, missing and down links; no network changes or cutover approval.');
}finally{
  if(appliance){appliance.closeAllConnections();await new Promise(done=>appliance.close(done));}
  await rm(root,{recursive:true,force:true});
}
