import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageUpdateRepositories } from '../scripts/stage-update-repositories.mjs';
import { checkSignedUpdates } from '../src/secure-updates.mjs';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'lightnas-stage-repository-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const input={output:join(dir,'stage'),version:'0.12.1',arch:'x64',
    expiresAt:new Date(Date.now()+600_000).toISOString(),
    community:join(dir,'community.tar.gz'),enterprise:join(dir,'enterprise.tar.gz'),key:join(dir,'sign.key')};
  const publicPath=join(dir,'sign.pub');
  await writeFile(input.community,'synthetic Community bytes');
  await writeFile(input.enterprise,'synthetic Enterprise bytes');
  await writeFile(input.key,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  await writeFile(publicPath,publicKey.export({type:'spki',format:'pem'}));
  return {dir,input,publicPath};
}

test('offline staging binds each stable tier to its exact artifact and refuses replacement',async t=>{
  const {input}=await fixture(t);
  const paths=await stageUpdateRepositories(input);
  assert.equal(paths.length,2);
  const manifests=await Promise.all(paths.map(async path=>JSON.parse(await readFile(path,'utf8'))));
  for(const [idx,tier] of ['community','enterprise'].entries()){
    const {payload}=manifests[idx];
    assert.equal(payload.tier,tier);
    assert.match(payload.artifact.path,new RegExp('^'+tier+'/stable/linux/x64/0\\.12\\.1/'));
    const bytes=await readFile(join(input.output,payload.artifact.path));
    assert.deepEqual(bytes,await readFile(input[tier]));
    assert.equal(payload.artifact.bytes,bytes.length);
    assert.equal(payload.artifact.sha256,createHash('sha256').update(bytes).digest('hex'));
  }
  assert.notEqual(manifests[0].payload.artifact.sha256,manifests[1].payload.artifact.sha256);
  assert.equal(await readFile(join(input.output,'STAGING_COMPLETE'),'utf8'),'0.12.1\n');
  await assert.rejects(stageUpdateRepositories({...input,version:'0.12.2'}),{code:'EEXIST'});
  assert.equal(await readFile(join(input.output,'STAGING_COMPLETE'),'utf8'),'0.12.1\n');
});

test('invalid version, clock window or symlink fails without a finished repository',async t=>{
  const {input,dir}=await fixture(t);
  await assert.rejects(stageUpdateRepositories({...input,version:'../bad'}),/version/i);
  await assert.rejects(stageUpdateRepositories({...input,expiresAt:'2020-01-01'}),/expiry/i);
  const linked=join(dir,'linked.tar.gz');
  await symlink(input.enterprise,linked);
  await assert.rejects(stageUpdateRepositories({...input,enterprise:linked}),{code:'ELOOP'});
  await assert.rejects(readFile(join(input.output,'STAGING_COMPLETE')),{code:'ENOENT'});
  assert.equal((await stageUpdateRepositories(input)).length,2);
});

test('NAS updater accepts the exact staged tier and refuses an Enterprise feed for Community', {skip:process.arch!=='x64'||process.platform!=='linux'},async t=>{
  const {input,publicPath}=await fixture(t);
  const [community,enterprise]=await stageUpdateRepositories(input);
  const urlKey='LIGHTNAS_UPDATE_MANIFEST_URL',trustKey='LIGHTNAS_UPDATE_PUBLIC_KEY_FILE';
  const old=[process.env[urlKey],process.env[trustKey],globalThis.fetch];
  t.after(()=>{
    for(const [i,k] of [urlKey,trustKey].entries()){
      if(old[i]===undefined) delete process.env[k]; else process.env[k]=old[i];
    }
    globalThis.fetch=old[2];
  });
  process.env[urlKey]='https://updates.example.invalid/api/v1/updates/manifest';
  process.env[trustKey]=publicPath;
  let swapped=false;
  globalThis.fetch=async (url,options)=>{
    const tier=url.searchParams.get('tier');
    assert.equal(url.hostname,'updates.example.invalid');
    assert.equal(url.searchParams.get('channel'),'stable');
    assert.equal(options.redirect,'error');
    return new Response(await readFile(swapped||tier==='enterprise'?enterprise:community));
  };
  for(const edition of ['community','enterprise']){
    const result=await checkSignedUpdates({currentVersion:'0.12.0',edition});
    assert.equal(result.checkStatus,'verified',result.message);
    assert.equal(result.tier,edition);
    assert.equal(result.updateEnabled,false);
  }
  swapped=true;
  const result=await checkSignedUpdates({currentVersion:'0.12.0',edition:'community'});
  assert.equal(result.checkStatus,'error',result.message);
  assert.match(result.message,/does not match device or edition/);
});

test('independent staged verifier requires both packages, valid bytes, and the pinned public key', async t=>{
  const {verifyStagedUpdateRepositories}=await import('../scripts/verify-staged-update-repositories.mjs');
  const {input,publicPath,dir}=await fixture(t);
  const args={root:input.output,version:input.version,publicKey:publicPath};
  const [one,two]=await stageUpdateRepositories(input);
  const checked=await verifyStagedUpdateRepositories(args);
  assert.deepEqual(checked.map(item=>item.tier),['community','enterprise']);
  await assert.rejects(verifyStagedUpdateRepositories({...args,version:'0.12.2'}),/marker/);
  await assert.rejects(verifyStagedUpdateRepositories({...args,now:Date.now()+700_000}),/expiry/);
  const {publicKey}=generateKeyPairSync('ed25519');
  const wrongKey=join(dir,'wrong.pub');
  await writeFile(wrongKey,publicKey.export({type:'spki',format:'pem'}));
  await assert.rejects(verifyStagedUpdateRepositories({...args,publicKey:wrongKey}),/signature/);
  await assert.rejects(verifyStagedUpdateRepositories({...args,publicKey:input.key}),/never a private key/);
  const manifestOne=await readFile(one);
  await writeFile(one,await readFile(two));
  await assert.rejects(verifyStagedUpdateRepositories(args),/expected release scope/);
  await writeFile(one,manifestOne);
  const pkg=join(input.output,JSON.parse(manifestOne).payload.artifact.path);
  const original=await readFile(pkg);
  const tampered=Buffer.from(original);
  tampered[0]^=1;
  await writeFile(pkg,tampered);
  await assert.rejects(verifyStagedUpdateRepositories(args),/package bytes do not match/);
  await writeFile(pkg,Buffer.concat([original,Buffer.from([1])]));
  await assert.rejects(verifyStagedUpdateRepositories(args),/staged file type or size/);
  await rm(pkg);
  await symlink(input.community,pkg);
  await assert.rejects(verifyStagedUpdateRepositories(args),/Symlink/);
  await rm(pkg);
  await assert.rejects(verifyStagedUpdateRepositories(args),{code:'ENOENT'});
  await writeFile(pkg,original);
  assert.deepEqual(await verifyStagedUpdateRepositories(args),checked);
});

test('actual HTTPS NAS client verifies stable feeds, refuses unknown trust and never requests package bytes',
 {skip:process.arch!=='x64'||process.platform!=='linux',timeout:15000},async t=>{
  const {createServer}=await import('node:https');
  const {execFile,execFileSync}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {input,publicPath,dir}=await fixture(t);
  const manifests=await stageUpdateRepositories(input);
  const envelope=await Promise.all(manifests.map(file=>readFile(file)));
  const signedFixtureKey=await readFile(input.key);
  function incorrectArtifact(change){
    const {payload}=JSON.parse(envelope[0]);
    Object.assign(payload.artifact,change);
    return Buffer.from(JSON.stringify({payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),
      signedFixtureKey).toString('base64')}));
  }
  const originalPath=JSON.parse(envelope[0]).payload.artifact.path;
  const malformed=new Map([
    ['other-tier',incorrectArtifact({path:originalPath.replace(/^community\//,'enterprise/')})],
    ['external-path',incorrectArtifact({path:'https://elsewhere.invalid/'+originalPath})],
    ['invalid-bytes',incorrectArtifact({bytes:0})],
    ['invalid-hash',incorrectArtifact({sha256:'not-a-digest'})],
  ]);
  const key=join(dir,'https.key'),cert=join(dir,'https.crt');
  execFileSync('openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=LightNAS repository QA','-addext','subjectAltName=IP:127.0.0.1',
    '-keyout',key,'-out',cert],{stdio:'ignore',timeout:8000});
  const requests=[];
  let mode='normal';
  const server=createServer({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{
    const url=new URL(req.url,'https://127.0.0.1');
    requests.push([url.pathname,Object.fromEntries(url.searchParams),req.headers.authorization??null]);
    // Fixture transport only, not an authorization mechanism for serving Enterprise.
    if(url.pathname!=='/api/v1/updates/manifest'){res.writeHead(404);return res.end();}
    if(mode==='redirect'){
      res.writeHead(302,{location:'/must-not-follow'});return res.end();
    }
    const tier=url.searchParams.get('tier');
    if(!['community','enterprise'].includes(tier)){res.writeHead(400);return res.end();}
    res.writeHead(200,{'content-type':'application/json'});
    res.end(malformed.get(mode)??envelope[mode==='swapped'||tier==='enterprise'?1:0]);
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const moduleUrl=new URL('../src/secure-updates.mjs',import.meta.url).href;
  async function check(edition,trust=true){
    const env={...process.env};
    for(const field of ['NODE_OPTIONS','NODE_EXTRA_CA_CERTS','NODE_TLS_REJECT_UNAUTHORIZED',
        'SSL_CERT_FILE','SSL_CERT_DIR','NODE_USE_SYSTEM_CA','NODE_USE_ENV_PROXY']) delete env[field];
    env.LIGHTNAS_UPDATE_MANIFEST_URL='https://127.0.0.1:'+server.address().port+'/api/v1/updates/manifest';
    env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE=publicPath;
    if(trust)env.NODE_EXTRA_CA_CERTS=cert;
    const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',
      'import { checkSignedUpdates } from '+JSON.stringify(moduleUrl)+'; console.log(JSON.stringify(await checkSignedUpdates({currentVersion:"0.12.0",edition:process.argv[1]})));',
      edition],{env,timeout:8000});
    return JSON.parse(stdout);
  }
  const untrusted=await check('community',false);
  assert.equal(untrusted.checkStatus,'error');
  assert.equal(requests.length,0,'untrusted TLS must not reach HTTP');
  for(const edition of ['community','enterprise']){
    const valid=await check(edition);
    assert.equal(valid.checkStatus,'verified',valid.message);
    assert.equal(valid.tier,edition);
    assert.equal(valid.updateEnabled,false);
  }
  mode='swapped';
  assert.match((await check('community')).message,/does not match device or edition/);
  for (const invalid of malformed.keys()) {
    mode=invalid;
    const result=await check('community');
    assert.equal(result.checkStatus,'error',invalid);
    assert.equal(result.updateAvailable,false,invalid);
    assert.match(result.message,/signed package/i);
  }
  mode='redirect';
  assert.equal((await check('community')).checkStatus,'error');
  assert.deepEqual(requests,['community','enterprise',...Array(6).fill('community')].map(tier=>
    ['/api/v1/updates/manifest',{tier,channel:'stable',arch:'x64',platform:'linux'},null]));
});
