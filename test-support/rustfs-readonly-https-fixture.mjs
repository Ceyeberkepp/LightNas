import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer as tls} from 'node:https';
import {request} from 'node:http';
import {readFile,mkdtemp,mkdir,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createS3FileBackupJob} from '../src/s3-backup-file-job.mjs';
import {createS3BackupCatalog} from '../src/s3-backup-catalog.mjs';

const dir=await mkdtemp(join(tmpdir(),'ln-s3-rustfs-'));
const {FIXTURE_TLS_KEY:keyFile,FIXTURE_TLS_CERT:certFile}=process.env;
const cert=await readFile(certFile),key=await readFile(keyFile);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const fixtureOnly=Buffer.from('synthetic LightNAS isolated S3 recovery evidence');
const secureToken='fixture-secure-recovery-2026';
const credentials={accessKeyId:'recoveryread',secretAccessKey:secureToken};
const admin={accessKeyId:'fixtures3root',secretAccessKey:'fixture-s3-root-2026'};
const destination={region:'us-east-1',bucket:'recovery-fixture',prefix:'test-recovery',ownerAccountId:'123456789012'};
const seen=[];
const proxy=tls({key,cert},(req,res)=>{
  seen.push([req.method,req.url]);
  const upstream=request({host:'127.0.0.1',port:19000,path:req.url,method:req.method,headers:req.headers},incoming=>{
    res.writeHead(incoming.statusCode,incoming.headers);
    incoming.pipe(res);
  });
  upstream.on('error',()=>res.writeHead(502).end());
  req.pipe(upstream);
});
let appliance;
const mc=(...args)=>execFileSync(process.env.FIXTURE_MC,['--config-dir',join(dir,'mc'),...args],{stdio:'inherit'});
try {
  await once(proxy.listen(0,'127.0.0.1'),'listening');
  const endpoint='https://127.0.0.1:'+proxy.address().port;
  // Synchronous CLI calls use the RustFS loopback directly, outside the proxy.
  mc('alias','set','seed','http://127.0.0.1:19000',admin.accessKeyId,admin.secretAccessKey);
  mc('mb','seed/'+destination.bucket);
  mc('admin','user','add','seed',credentials.accessKeyId,credentials.secretAccessKey);
  mc('admin','policy','attach','seed','readonly','--user',credentials.accessKeyId);
  mc('alias','set','ro','http://127.0.0.1:19000',credentials.accessKeyId,credentials.secretAccessKey);
  const sample=join(dir,'sample');
  await writeFile(sample,fixtureOnly);
  assert.throws(()=>mc('cp',sample,'ro/'+destination.bucket+'/must-not-write'));
  const catalogRoot=join(dir,'catalog');
  await mkdir(catalogRoot,{mode:0o700});
  const catalog=createS3BackupCatalog(catalogRoot);
  const seed=createS3FileBackupJob({catalog,destination,credentials:admin,configuredEndpoint:endpoint});
  const file='synthetic.txt';
  const published=await seed.backup({path:file,bytes:fixtureOnly});
  const payloadKey=destination.prefix+'/objects/sha256/'+digest(fixtureOnly).slice(0,2)+'/'+digest(fixtureOnly);
  const env={
    LIGHTNAS_S3_BACKUP_ENABLE_RECOVERY:'1',
    LIGHTNAS_S3_BACKUP_CATALOG_ROOT:catalogRoot,
    LIGHTNAS_S3_BACKUP_ENDPOINT:endpoint,
    LIGHTNAS_S3_BACKUP_REGION:destination.region,
    LIGHTNAS_S3_BACKUP_BUCKET:destination.bucket,
    LIGHTNAS_S3_BACKUP_PREFIX:destination.prefix,
    LIGHTNAS_S3_BACKUP_OWNER:destination.ownerAccountId,
    LIGHTNAS_S3_BACKUP_ACCESS_KEY_ID:credentials.accessKeyId,
    LIGHTNAS_S3_BACKUP_SECRET_ACCESS_KEY:credentials.secretAccessKey,
  };
  process.env.NAS_DATA_FILE=join(dir,'nas-state.json');
  const {createServer}=await import('../src/server.mjs');
  appliance=createServer({tls:{key,cert},s3Backup:{env}});
  await once(appliance.listen(0,'127.0.0.1'),'listening');
  const origin='https://127.0.0.1:'+appliance.address().port;
  const setup=await fetch(origin+'/api/setup',{method:'POST',headers:{'X-LightNAS-Request':'1','content-type':'application/json'},
    body:JSON.stringify({deviceName:'RustFS recovery QA',username:'owner',password:'RustFS-fixture-24!',timezone:'UTC'})});
  assert.equal(setup.status,201);
  const cookie=setup.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const api=(path,data,authorized=true)=>fetch(origin+'/api/backups/s3/'+path,{method:'POST',
    headers:{'X-LightNAS-Request':'1','content-type':'application/json',...(authorized?{cookie}:{})},body:JSON.stringify(data)});
  seen.length=0;
  assert.ok([401,403].includes((await api('recovery/list',{},false)).status));
  assert.equal((await api('preview',{path:file})).status,409);
  const listed=await api('recovery/list',{});
  assert.equal(listed.status,200);
  const {recoveryPoints}=await listed.json();
  const [{id}]=recoveryPoints;
  assert.equal(id,published.id);
  const selection={id,path:file};
  assert.equal((await api('recovery/details',{id})).status,200);
  assert.equal((await api('recovery/verify',selection)).status,200);
  const download=await api('recovery/download',selection);
  assert.equal(download.status,200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),fixtureOnly);
  const catalogBefore=await readdir(catalogRoot);
  await writeFile(sample,Buffer.alloc(fixtureOnly.length,65));
  mc('cp',sample,'seed/'+destination.bucket+'/'+payloadKey);
  for(const action of ['verify','download']){
    const declined=await api('recovery/'+action,selection);
    assert.equal(declined.status,422);
    assert.equal(declined.headers.get('content-disposition'),null);
  }
  assert.deepEqual(await readdir(catalogRoot),catalogBefore);
  assert.ok(seen.length>3);
  assert.ok(seen.every(([method])=>method==='GET'),JSON.stringify(seen));
  console.log('PASS: authenticated HTTPS list/details/verify/download from isolated RustFS, exact bytes, read-only key denies PUT, corrupt same-size object refused, no application writes or download attachment.');
} finally {
  for(const server of [appliance,proxy]) if(server?.listening) await new Promise(resolve=>server.close(resolve));
  await rm(dir,{recursive:true,force:true,maxRetries:5});
}
