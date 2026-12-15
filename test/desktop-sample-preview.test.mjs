import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {execFileSync,spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile,realpath,rename,chmod} from 'node:fs/promises';
import {request} from 'node:https';
import {createServer as reservePort} from 'node:net';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createDesktopPairingProof} from '../desktop/pairing-proof.mjs';
import {redeemDesktopPairing} from '../desktop/pairing-client.mjs';
import {configureDesktopSamplePreview} from '../src/desktop-preview-config.mjs';

test('sample policy never enables without explicit HTTPS opt-in and rejects non-private folders',async t=>{
 const d=await realpath(await mkdtemp(join(tmpdir(),'ln-preview-policy-')));
 t.after(()=>rm(d,{recursive:true,force:true}));
 const env={NAS_DATA_FILE:join(d,'state.json'),LIGHTNAS_DESKTOP_SAMPLE_ORIGIN:'https://127.0.0.1:3080'};
 assert.equal(await configureDesktopSamplePreview({env,tls:true,isOwner:()=>true}),undefined);
 env.LIGHTNAS_DESKTOP_SAMPLE_PREVIEW='1';
 assert.equal(await configureDesktopSamplePreview({env,tls:false,isOwner:()=>true}),undefined);
 const base=join(d,'desktop-sample-preview');
 const root=join(base,'sample-share'),grants=join(base,'private-grants');
 for (const p of [base,root,grants]) await mkdir(p,{mode:0o700});
 await chmod(root,0o755);
 await assert.rejects(configureDesktopSamplePreview({env,tls:true,isOwner:()=>true}),/private/);
 await chmod(root,0o700);
 const policy=await configureDesktopSamplePreview({env,tls:true,isOwner:owner=>owner==='owner'});
 assert.equal((await policy.listScopes('owner')).length,1);
 assert.deepEqual(await policy.listScopes('reader'),[]);
 assert.equal(await policy.lookupScope('owner','other-share'),null);
 await rename(root,join(base,'previous'));
 await mkdir(root,{mode:0o700});
 assert.equal(await policy.lookupScope('owner','desktop-sample'),null);
});

test('appliance entry point boots a read-only trial and syncs only the disposable sample', {timeout:20000}, async t=>{
 const d=await realpath(await mkdtemp(join(tmpdir(),'ln-preview-boot-')));
 const listener=reservePort();
 listener.listen(0,'127.0.0.1');await once(listener,'listening');
 const port=listener.address().port;
 await new Promise(resolve=>listener.close(resolve));
 const baseDir=join(d,'desktop-sample-preview');
 const root=join(baseDir,'sample-share');
 for (const p of [baseDir,root,join(baseDir,'private-grants')]) await mkdir(p,{mode:0o700});
 await writeFile(join(root,'sample.txt'),'disposable desktop trial');
 await writeFile(join(d,'outside.txt'),'not a desktop file');
 const certFile=join(d,'cert'), keyFile=join(d,'key');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
   '-addext','subjectAltName=IP:127.0.0.1','-out',certFile,'-keyout',keyFile],{stdio:'ignore'});
 const cert=await readFile(certFile);
 const origin='https://127.0.0.1:'+port;
 const env={...process.env,NAS_DATA_FILE:join(d,'state.json'),NAS_PORT:String(port),NAS_HOST:'127.0.0.1',
   LIGHTNAS_TLS_CERT_FILE:certFile,LIGHTNAS_TLS_KEY_FILE:keyFile,LIGHTNAS_MIGRATION_RESUME_DIR:join(d,'migration-resume'),
   LIGHTNAS_DESKTOP_SAMPLE_PREVIEW:'1',LIGHTNAS_DESKTOP_SAMPLE_ORIGIN:origin};
 let child;
 async function stop() {
   if (child?.exitCode===null && child.signalCode===null) {
     const then=once(child,'exit');child.kill('SIGTERM');await then;
   }
 }
 t.after(async()=>{await stop();await rm(d,{recursive:true,force:true});});
 function call(path,{body,headers={}}={}) {
   const data=body?JSON.stringify(body):undefined;
   return new Promise((done,fail)=>{
     const req=request({hostname:'127.0.0.1',port,path,method:data?'POST':'GET',ca:cert,
       headers:{...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),...headers}},async res=>{
       try { let text='';for await(const bytes of res)text+=bytes;done({status:res.statusCode,headers:res.headers,text}); }catch(error){fail(error);}
     });
     req.on('error',fail);req.end(data);
   });
 }
 async function start(enabled) {
   child=spawn(process.execPath,['src/server.mjs'],{env:{...env,LIGHTNAS_DESKTOP_SAMPLE_PREVIEW:enabled},stdio:['ignore','ignore','inherit']});
   for(let tries=0;tries<60;tries++){
     if (child.exitCode!==null) break;
     try {if ((await call('/')).status===200) return;} catch {}
     await delay(100);
   }
   assert.fail('Disposable specified HTTPS appliance failed to start.');
 }
 await start('1');
 const basic={'X-LightNAS-Request':'1'};
 const setup=await call('/api/setup',{headers:basic,body:{deviceName:'desktop-fixture',username:'owner',password:'Disposable-trial-789!',timezone:'UTC'}});
 assert.equal(setup.status,201,setup.text);
 const browser={...basic,Origin:origin,Cookie:setup.headers['set-cookie'][0].split(';')[0]};
 const catalog=await call('/api/desktop-sync/approved-shares',{headers:browser});
 assert.equal(catalog.status,200,catalog.text);
 const shares=JSON.parse(catalog.text).shares;
 assert.equal(shares.length,1);
 assert.equal(shares[0].id,'desktop-sample');
 const {challenge,verifier}=createDesktopPairingProof();
 const approve=await call('/api/desktop-sync/pair/approve',{headers:browser,
   body:{shareId:shares[0].id,deviceId:'desktop-fixture',challenge,allowUploads:false}});
 assert.equal(approve.status,201,approve.text);
 const client=await redeemDesktopPairing({origin,ca:cert,expectedIdentity:shares[0].identity,expectedDeviceId:'desktop-fixture',
    allowUploads:false,approvalId:JSON.parse(approve.text).id,verifier});
 assert.equal(client.createToken,undefined);
 const headers={Authorization:'Bearer '+client.token};
 const inventory=await call('/api/desktop-sync/inventory',{headers});
 assert.match(inventory.text,/sample\.txt/);
 assert.doesNotMatch(inventory.text,/outside\.txt|private-grants|state\.json/);
 const download='/api/desktop-sync/download?path=sample.txt';
 assert.equal((await call(download,{headers})).text,'disposable desktop trial');
 await stop();
 await start('0');
 assert.equal((await call(download,{headers})).status,404);
});
