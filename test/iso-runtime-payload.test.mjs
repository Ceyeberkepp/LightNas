import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, cp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createTcpServer } from 'node:net';
import { get } from 'node:https';
import { once } from 'node:events';

const root = fileURLToPath(new URL('..', import.meta.url));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function filesUnder(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(join(directory, prefix), {withFileTypes: true})) {
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await filesUnder(directory, name));
    else { assert.ok(entry.isFile(), 'unexpected non-regular vendored payload: '+name); files.push(name); }
  }
  return files.sort();
}

test('actual ISO payload stages exact pinned queue runtime and its production HTTPS entry point starts', {timeout: 20000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'lightnas-iso-runtime-'));
  t.after(() => rm(directory, {recursive:true,force:true}));
  const payload = join(directory, 'config/includes.chroot/opt/lightnas');
  await mkdir(payload,{recursive:true});

  // Execute the real builder's staging commands, not a duplicate of the copy
  // recipe or the complete source checkout. The remaining ISO build needs root.
  const builder = await readFile(join(root,'iso/build.sh'),'utf8');
  const recipe = builder.split('# Include LightNAS application code.\n')[1]?.split('# Stage only public trust anchors')[0];
  assert.ok(recipe, 'ISO application staging section missing');
  const staged = spawnSync('bash',['-ec',recipe],{cwd:directory,env:{...process.env,REPO_ROOT:root},encoding:'utf8'});
  assert.equal(staged.status,0,staged.stderr);
  const expectedVendor = join(root,'vendor/nova-engine');
  const actualVendor = join(payload,'vendor/nova-engine');
  const expectedFiles = await filesUnder(expectedVendor);
  assert.deepEqual(await filesUnder(actualVendor),expectedFiles);
  for (const name of expectedFiles) assert.deepEqual(await readFile(join(actualVendor,name)),await readFile(join(expectedVendor,name)),name);
  const packageInfo = JSON.parse(await readFile(join(actualVendor,'package.json'),'utf8'));
  assert.equal(packageInfo.version,'0.2.2');
  // Run the exact chroot import guard from this isolated staging root.
  const guard=builder.split('# Verify actual transitive ESM linkage')[1]?.match(/^\(cd \/opt\/lightnas && node .*\)$/m)?.[0];
  assert.ok(guard, 'ISO chroot closure guard missing');
  const linked=spawnSync('bash',['-ec',guard.replace('cd /opt/lightnas','cd "$PAYLOAD"')],{cwd:directory,env:{...process.env,PAYLOAD:payload},encoding:'utf8'});
  assert.equal(linked.status,0,linked.stderr);

  // The ISO chroot installs these same application dependencies after staging.
  // Copy the npm-installed fixture only; no vendored source from the outer tree
  // remains reachable by module resolution in the isolated payload.
  await cp(join(root,'node_modules'),join(payload,'node_modules'),{recursive:true});
  const openssl = spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',join(directory,'key.pem'),'-out',join(directory,'cert.pem'),'-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],{encoding:'utf8'});
  assert.equal(openssl.status,0,openssl.stderr);
  const ca = await readFile(join(directory,'cert.pem'));
  const probe = createTcpServer();
  probe.listen(0,'127.0.0.1'); await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  // Production defaults point at appliance state under /var/lib and /etc.
  // Explicitly redirect every configured service data path and deny out-of-
  // fixture file reads/writes and host subprocesses with Node permissions.
  const fixtureEnv = {
    PATH:process.env.PATH,HOME:directory,NODE_ENV:'production',
    NAS_HOST:'127.0.0.1',NAS_PORT:String(port),NAS_DATA_FILE:join(directory,'state.json'),
    LIGHTNAS_HOST_SOCKET:join(directory,'missing-host-agent.sock'),
    LIGHTNAS_TLS_CERT_FILE:join(directory,'cert.pem'),LIGHTNAS_TLS_KEY_FILE:join(directory,'key.pem'),
    LIGHTNAS_MIGRATION_RESUME_DIR:join(directory,'imports','resumable'),
    LIGHTNAS_MIGRATION_IMPORT_DIR:join(directory,'imports','incoming'),
    LIGHTNAS_MIGRATION_STAGING_DIR:join(directory,'imports','verified'),
    LIGHTNAS_VM_VERIFY_ROOTS:join(directory,'storage'),
    LIGHTNAS_VM_ISO_DIR:join(directory,'vm-images'),
    LIGHTNAS_LOCAL_STORAGE_ROOT:join(directory,'storage','local'),
    LIGHTNAS_CATALOG_CACHE_DIR:join(directory,'catalogs'),
    LIGHTNAS_COMMUNITY_APP_DIR:join(directory,'apps','community'),
    LIGHTNAS_LICENSE_RECEIPT:join(directory,'license-receipt.json'),
    LIGHTNAS_LICENSE_PUBLIC_KEY_FILE:join(directory,'missing-license-key.pem'),
    LIGHTNAS_FEATURE_GATES_FILE:join(directory,'missing-feature-gates.json'),
    LIGHTNAS_STORAGE_AGENT_TOKEN_FILE:join(directory,'missing-storage-agent.token'),
    LIGHTNAS_NOVNC_ROOT:join(directory,'novnc')
  };
  const child = spawn(process.execPath,['--permission',`--allow-fs-read=${directory}`,`--allow-fs-write=${directory}`,join(payload,'src/server.mjs')],{
    cwd:payload, env:fixtureEnv, stdio:['ignore','pipe','pipe']
  });
  let logs='';
  child.stdout.on('data',chunk=>{logs+=chunk;}); child.stderr.on('data',chunk=>{logs+=chunk;});
  const stopped = once(child,'exit');
  try {
    let result;
    for(let attempt=0;attempt<100;attempt++){
      if(child.exitCode!==null) assert.fail('packaged production process stopped: '+logs);
      try {
        result=await new Promise((resolve,reject)=>{
          const request=get({host:'127.0.0.1',port,path:'/api/status',ca,timeout:500},response=>{
            let body=''; response.on('data',chunk=>{body+=chunk;}); response.on('end',()=>{try{resolve({status:response.statusCode,body:JSON.parse(body)});}catch(error){reject(error);}}); response.on('error',reject);
          });
          request.on('timeout',()=>request.destroy(new Error('timeout')));request.on('error',reject);
        });
        break;
      } catch(error) { if(!['ECONNREFUSED','ECONNRESET'].includes(error.code)&&error.message!=='timeout') throw error; await pause(30); }
    }
    assert.equal(result?.status,200,logs);
    assert.equal(result?.body?.setupRequired,true);
    assert.equal((await stat(fixtureEnv.LIGHTNAS_MIGRATION_RESUME_DIR)).isDirectory(),true);
    assert.equal(result?.body?.version,JSON.parse(await readFile(join(payload,'package.json'),'utf8')).version);
  } finally {
    child.kill('SIGTERM');
    await stopped;
  }
});
