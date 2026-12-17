import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {createServer as httpsServer,request} from 'node:https';
import {createServer as tcpServer} from 'node:net';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
assert.equal(execFileSync('ps',['-p','1','-o','comm='],{encoding:'utf8'}).trim(),'systemd');
for(const path of ['/opt/lightnas','/etc/lightnas','/var/lib/lightnas'])await assert.rejects(access(path),{code:'ENOENT'});
const app=resolve(process.argv[2]);
const root=await mkdtemp(join(process.env.RUNNER_TEMP,'agent-systemd-'));
const unitStem='lightnas-qa-agent-'+randomBytes(8).toString('hex');
let unit=unitStem, phase=0;
const run=(cmd,...args)=>execFileSync(cmd,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000});
const stop=()=>{try{run('sudo','systemctl','stop',unit);}catch{}};
const bind=server=>new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',()=>ok(server.address().port)));
const keyFile=join(root,'tls.key'),certFile=join(root,'tls.pem');
let manager,credential,reports=0,wrong=0;
try{
  await mkdir(join(root,'bin'));
  await writeFile(join(root,'bin','systemd-detect-virt'),'#!/bin/sh\nprintf "fixture-virtualized\\n"\n',{mode:0o700});
  run('openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-keyout',keyFile,'-out',certFile);
  const ca=await readFile(certFile);
  manager=httpsServer({cert:ca,key:await readFile(keyFile)},(req,res)=>{
    if(req.method==='POST'&&req.url==='/api/v1/agent/report'){
      if(credential&&req.headers.authorization==='Bearer '+credential)reports++;
      else wrong++;
    }else wrong++;
    req.resume();res.writeHead(204);res.end();
  });
  const managerPort=await bind(manager);
  const tcp=tcpServer(); const port=await bind(tcp);await new Promise(ok=>tcp.close(ok));
  const call=(path,data)=>new Promise((ok,fail)=>{
    const body=data===undefined?null:JSON.stringify(data);
    const req=request({hostname:'127.0.0.1',port,ca,path,method:body?'POST':'GET',
      headers:{origin:'https://127.0.0.1:'+port,'x-lightnas-request':'1',
        ...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})}},res=>{
      const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>ok({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks))}));
    });req.on('error',fail);req.setTimeout(1500,()=>req.destroy());req.end(body);
  });
  const receiptFile=join(root,'receipt.json');
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const publicPath=join(root,'receipt.pub');
  await writeFile(publicPath,publicKey.export({type:'spki',format:'pem'}));
  const installEnv={HOME:root,PATH:join(root,'bin')+':/usr/bin:/bin',NODE_EXTRA_CA_CERTS:certFile,
    NAS_HOST:'127.0.0.1',NAS_PORT:port,NAS_DATA_FILE:join(root,'state.json'),NAS_SHARE_ROOT:join(root,'shares'),
    LIGHTNAS_TLS_CERT_FILE:certFile,LIGHTNAS_TLS_KEY_FILE:keyFile,LIGHTNAS_HOST_SOCKET:join(root,'absent.sock'),
    LIGHTNAS_LICENSE_SERVER_URL:'https://127.0.0.1:'+managerPort+'/api/v1/license/verify',
    LIGHTNAS_LICENSE_PUBLIC_KEY_FILE:publicPath,LIGHTNAS_LICENSE_RECEIPT:receiptFile,
    LIGHTNAS_MIGRATION_RESUME_DIR:join(root,'resumable'),LIGHTNAS_CATALOG_CACHE_DIR:join(root,'catalogs'),
    LIGHTNAS_UPDATE_MANIFEST_URL:'',LIGHTNAS_CONTROL_CENTER_SUPPORT_URL:''};
  async function start(optIn){
    stop();
    unit=unitStem+'-'+(++phase);
    const env={...installEnv,...(optIn?{LIGHTNAS_ENTERPRISE_REPORTING:'1'}:{})};
    const who=run('id','-un').trim();
    run('sudo','systemd-run','--collect','--unit='+unit,'--uid='+who,'--working-directory='+app,
      '--property=NoNewPrivileges=yes','--property=PrivateTmp=yes','--property=ProtectSystem=strict','--property=ReadWritePaths='+root,'--property=IPAddressDeny=any','--property=IPAddressAllow=localhost',
      ...Object.entries(env).map(([k,v])=>'--setenv='+k+'='+v),process.execPath,'src/server.mjs');
    for(let i=0;i<45;i++){if((await call('/api/status').catch(()=>null))?.status===200)return;await sleep(250);}
    throw Error('Disposable systemd NAS did not become ready');
  }
  async function assertQuiet(label, expected=0){
    await sleep(1600);assert.equal(reports,expected,label);assert.equal(wrong,0,label);console.log('PASS '+label);
  }
  await start(true);
  const setup=await call('/api/setup',{deviceName:'Agent-fixture',username:'owner',password:randomBytes(24).toString('hex'),timezone:'UTC'});
  assert.equal(setup.status,201,'Synthetic setup rejected (HTTP '+setup.status+')');
  await assertQuiet('opted-in Community did not report');
  const state=JSON.parse(await readFile(installEnv.NAS_DATA_FILE,'utf8'));
  const payload=Buffer.from(JSON.stringify({instanceId:state.config.instanceId,edition:'enterprise',
    issuedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+120000).toISOString(),features:{}}));
  const signed={payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')};
  credential=signed.payload+'.'+signed.signature;
  await writeFile(receiptFile,JSON.stringify(signed),{mode:0o600});
  await start(false);await assertQuiet('valid Enterprise default-off did not report');
  await start(true);
  for(let i=0;i<45&&!reports;i++)await sleep(250);
  assert.equal(reports,1);assert.equal(wrong,0);console.log('PASS explicit opt-in and signed Enterprise report reached loopback fixture only');
  await rm(receiptFile);
  await start(true);await assertQuiet('applied receipt removal stayed dormant after systemd restart',1);
}catch(error){
  try{console.error(run('sudo','journalctl','--no-pager','-n','45','-u',unit));}catch{}
  throw error;
}finally{
  stop();if(manager){manager.closeAllConnections();await new Promise(ok=>manager.close(ok));}
  await rm(root,{force:true,recursive:true});
}
