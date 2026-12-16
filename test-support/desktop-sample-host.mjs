import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync,spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile,realpath} from 'node:fs/promises';
import {request} from 'node:https';
import {createServer as reservePort} from 'node:net';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

export async function setupDesktopSampleHost(after) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'ln-desktop-sample-host-')));
  let child;
  async function stop() {
    if (child?.exitCode===null && child.signalCode===null) {
      const then=once(child,'exit');child.kill('SIGTERM');await then;
    }
  }
  after(async()=>{try {await stop();} finally {await rm(dir,{recursive:true,force:true});}});
  const listener=reservePort();
  listener.listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  const base=join(dir,'desktop-sample-preview'),root=join(base,'sample-share');
  for (const path of [base,root,join(base,'private-grants'),join(base,'private-upload-staging')]) await mkdir(path,{mode:0o700});
  const sample='disposable desktop trial';
  await writeFile(join(root,'sample.txt'),sample);
  await writeFile(join(dir,'outside.txt'),'not a desktop file');
  const certFile=join(dir,'cert'),keyFile=join(dir,'key');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
    '-addext','subjectAltName=IP:127.0.0.1','-out',certFile,'-keyout',keyFile],{stdio:'ignore'});
  const cert=await readFile(certFile),origin='https://127.0.0.1:'+port;
  const env={PATH:process.env.PATH,HOME:dir,...(process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{}),NAS_DATA_FILE:join(dir,'state.json'),NAS_PORT:String(port),NAS_HOST:'127.0.0.1',
    LIGHTNAS_TLS_CERT_FILE:certFile,LIGHTNAS_TLS_KEY_FILE:keyFile,LIGHTNAS_MIGRATION_RESUME_DIR:join(dir,'migration-resume'),
    LIGHTNAS_DESKTOP_SAMPLE_ORIGIN:origin};
  function call(path,{body,headers={}}={}) {
    const data=body?JSON.stringify(body):undefined;
    return new Promise((done,fail)=>{
      const req=request({hostname:'127.0.0.1',port,path,method:data?'POST':'GET',ca:cert,
        headers:{...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),...headers}},async res=>{
        try {let text='';for await(const bytes of res)text+=bytes;done({status:res.statusCode,headers:res.headers,text});}
        catch(error){fail(error);}
      });
      req.on('error',fail);req.setTimeout(2500,()=>req.destroy());req.end(data);
    });
  }
  async function start(enabled,{uploads=false}={}) {
    child=spawn(process.execPath,[fileURLToPath(new URL('../src/server.mjs',import.meta.url))],
      {env:{...env,LIGHTNAS_DESKTOP_SAMPLE_PREVIEW:enabled,LIGHTNAS_DESKTOP_SAMPLE_NEW_FILE_UPLOADS:uploads?'1':'0'},stdio:['ignore','ignore','pipe']});
    let diagnostic='';
    child.stderr.on('data',chunk=>{if (diagnostic.length<5000) diagnostic+=chunk;});
    for (let tries=0;tries<60;tries++) {
      if (child.exitCode!==null) break;
      try {if ((await call('/')).status===200) return;} catch {}
      await delay(100);
    }
    assert.fail('Disposable HTTPS appliance failed to start. '+diagnostic);
  }
  async function ownerSession() {
    const setup=await call('/api/setup',{headers:{'X-LightNAS-Request':'1'},
      body:{deviceName:'desktop-fixture',username:'owner',password:'Disposable-trial-789!',timezone:'UTC'}});
    assert.equal(setup.status,201,setup.text);
    return {'X-LightNAS-Request':'1',Origin:origin,Cookie:setup.headers['set-cookie'][0].split(';')[0]};
  }
  return {dir,root,origin,cert,certFile,sample,call,start,stop,ownerSession};
}
