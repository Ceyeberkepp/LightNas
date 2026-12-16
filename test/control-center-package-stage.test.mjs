import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const version = '0.12.1';
const receipt = 'fixture-receipt';
let data = Buffer.from('inert disposable package, never extracted');
let hash = createHash('sha256').update(data).digest('hex');
const entry = new URL('../src/control-center-package-stage.mjs', import.meta.url).href;
const preparation = new URL('../src/control-center-release-preparation.mjs', import.meta.url).href;
const durable = new URL('../src/control-center-ready-slot.mjs', import.meta.url).href;
const precheck = new URL('../src/control-center-activation-precheck.mjs', import.meta.url).href;
const child = `
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { withStagedControlCenterPackage } from ${JSON.stringify(entry)};
import { createHash } from 'node:crypto';
import { withPreparedControlCenterRelease } from ${JSON.stringify(preparation)};
import {stageControlCenterReleaseSlot,readControlCenterReleaseSlot} from ${JSON.stringify(durable)};
import {withRecheckedControlCenterRelease} from ${JSON.stringify(precheck)};
const opts = JSON.parse(process.env.PACKAGE_TEST_OPTIONS);
if (process.env.ACTIVATION_PRECHECK) {
  const root = process.env.RELEASE_SLOT_ROOT;
  const digest = process.env.RELEASE_SLOT_DIGEST;
  let calls=0;
  const source = await withRecheckedControlCenterRelease({
    root, digest, version:opts.version, currentVersion:opts.currentVersion, tier:opts.tier,
    getAuthorization: async () => (++calls>1 && process.env.ACTIVATION_PRECHECK==='changed')
      ? {tier:'community'} : {tier:opts.tier,receipt:opts.receipt},
  }, async fresh => {
    assert.equal(await readFile(fresh.directory+'/src/server.mjs','utf8'),'// inert package source');
    assert.ok(!fresh.directory.startsWith(root+'/'));
    return fresh.directory;
  });
  assert.equal(calls,2);
  await assert.rejects(stat(source),{code:'ENOENT'});
  console.log('preflight passed');
  process.exit(0);
}
if (process.env.RELEASE_SLOT_ROOT) {
  const directory = process.env.RELEASE_SLOT_ROOT;
  const digest = process.env.RELEASE_SLOT_DIGEST;
  if (!process.env.READ_RELEASE_SLOT) await stageControlCenterReleaseSlot(opts,directory);
  const slot = await readControlCenterReleaseSlot(directory,opts.tier,digest);
  if (process.env.READ_RELEASE_SLOT === 'missing') assert.equal(slot,null);
  else {
    assert.equal(slot.version,opts.version);
    assert.equal(slot.sha256,digest);
    assert.equal(slot.tier,opts.tier);
    assert.equal(await readFile(directory+'/'+opts.tier+'-'+digest+'/source/src/server.mjs','utf8'),'// inert package source');
  }
  console.log('release slot verified');
  process.exit(0);
}
const stagePackage = process.env.PREPARE_PREFLIGHT ? withPreparedControlCenterRelease : withStagedControlCenterPackage;
const result = await stagePackage(opts, async (stage) => {
  if (process.env.PREPARE_PREFLIGHT) {
    assert.equal((await stat(stage.directory)).mode & 0o777,0o700);
    assert.equal(await readFile(stage.directory+'/src/server.mjs','utf8'),'// inert package source');
    return stage.directory;
  }
  assert.equal((await stat(dirname(stage.path))).mode & 0o777, 0o700);
  assert.equal((await stat(stage.path)).mode & 0o777, 0o600);
  const content = await readFile(stage.path);
  assert.equal(createHash('sha256').update(content).digest('hex'), stage.sha256);
  assert.equal(content.length, stage.size);
  if (process.env.CONSUMER_FAIL) throw new Error('Fixture consumer failed');
  return stage.path;
});
await assert.rejects(stat(result), {code:'ENOENT'});
console.log('verified and cleaned');
`;

test('stages signed Control Center downloads over real TLS without activating them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'control-center-package-test-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const keyPath = join(dir,'update.pub');
  const tlsKey = join(dir,'tls.key');
  const tlsCert = join(dir,'tls.crt');
  // Test-owned local endpoint and trust anchor only.
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',tlsKey,'-out',tlsCert],
    {stdio:'ignore'});
  const signer = generateKeyPairSync('ed25519');
  await writeFile(keyPath, signer.publicKey.export({type:'spki',format:'pem'}));
  let scenario = 'normal';
  let requests = [];
  let origin;
  const server = createServer({key:await readFile(tlsKey),cert:await readFile(tlsCert)}, (req,res) => {
    const url = new URL(req.url,origin);
    requests.push({path:url.pathname,auth:req.headers.authorization});
    if (url.pathname === '/api/v1/updates/manifest') {
      const tier = url.searchParams.get('tier');
      const payload = {
        product:'lightnas-nas', tier, channel:'stable', version,
        platform:process.platform, arch:process.arch,
        expiresAt:new Date(Date.now()+(scenario==='expired'?-60000:60000)).toISOString(),
        sha256:hash, size:data.length, url:origin+'/api/v1/updates/packages/'+tier+'/'+hash,
      };
      if (scenario==='wrong-tier') payload.tier = 'community';
      if (scenario==='bad-package-url') payload.url = origin+'/another-package';
      if (scenario==='oversized-metadata') payload.size = 513 * 1024 * 1024;
      const signature = sign(null, Buffer.from(JSON.stringify(payload)), signer.privateKey).toString('base64');
      if (scenario==='tampered-manifest') payload.size += 1;
      return res.end(JSON.stringify({payload,signature}));
    }
    if (scenario==='redirect') return res.writeHead(302,{Location:origin+'/unexpected'}).end();
    if (scenario==='oversized-download') return res.end(Buffer.concat([data,Buffer.from('extra')]));
    if (scenario==='corrupted-download') { const changed=Buffer.from(data); changed[0]^=1; return res.end(changed); }
    if (url.pathname.includes('/enterprise/') && req.headers.authorization!=='Bearer '+receipt) {
      return res.writeHead(403).end();
    }
    res.end(data);
  });
  await new Promise((resolve,reject)=>{ server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  t.after(() => new Promise(resolve=>server.close(resolve)));
  origin = 'https://127.0.0.1:'+server.address().port;
  const common = { currentVersion:'0.12.0', version };
  const run = async (tier, { trust=true, fail=false, overrides={}, auth, prepare=false, releaseSlot='', readSlot='', preflight='' }={}) => {
    requests = [];
    const env = { ...process.env, TMPDIR:dir, TMP:dir, TEMP:dir,
      LIGHTNAS_UPDATE_MANIFEST_URL:origin+'/api/v1/updates/manifest',
      LIGHTNAS_UPDATE_PUBLIC_KEY_FILE:keyPath,
      PACKAGE_TEST_OPTIONS:JSON.stringify({...common,tier,receipt:auth,...overrides}),
      CONSUMER_FAIL:fail?'1':'',
      PREPARE_PREFLIGHT:prepare?'1':'',
      RELEASE_SLOT_ROOT:releaseSlot, RELEASE_SLOT_DIGEST:hash, READ_RELEASE_SLOT:readSlot,
      ACTIVATION_PRECHECK:preflight,
    };
    if (trust) env.NODE_EXTRA_CA_CERTS=tlsCert;
    else delete env.NODE_EXTRA_CA_CERTS;
    try {
      return await exec(process.execPath, ['--input-type=module','-e',child],{env,timeout:8000});
    } catch (error) {
      throw new Error(error.stderr||error.message);
    } finally {
      assert.deepEqual((await readdir(dir)).filter(name=>name.startsWith('lightnas-signed-package-') || name.startsWith('lightnas-prepared-source-')), []);
    }
  };

  await t.test('verified Community bytes, no credential sent',async()=>{
    assert.match((await run('community')).stdout,/verified and cleaned/);
    assert.equal(requests.length,2);
    assert.ok(requests.every(req=>req.auth===undefined));
  });
  await t.test('Enterprise receipt goes only to the pinned package URL',async()=>{
    assert.match((await run('enterprise',{auth:receipt})).stdout,/verified and cleaned/);
    assert.deepEqual(requests.map(req=>req.auth),[undefined,'Bearer '+receipt]);
    await assert.rejects(run('enterprise',{auth:'invalid-receipt'}),/package request failed/);
  });
  await t.test('normal TLS trust and newer version are required',async()=>{
    await assert.rejects(run('community',{trust:false}),/fetch failed/);
    assert.equal(requests.length,0);
    await assert.rejects(run('community',{overrides:{currentVersion:version}}),/Only a newer/);
    assert.equal(requests.length,0);
  });
  await t.test('invalid signed metadata never starts a package download',async()=>{
    for (const [name,error] of [
      ['wrong-tier',/does not match/],['expired',/expired/],['bad-package-url',/URL does not match/],
      ['oversized-metadata',/digest or size/],['tampered-manifest',/signature invalid/],
    ]) {
      scenario=name;
      await assert.rejects(run('enterprise',{auth:receipt}),error);
      assert.deepEqual(requests,[{path:'/api/v1/updates/manifest',auth:undefined}]);
    }
  });
  await t.test('redirected, oversized and corrupted downloads do not reach the consumer',async()=>{
    for (const [name,error] of [
      ['redirect',/fetch failed/],['oversized-download',/exceeded signed size/],
      ['corrupted-download',/did not match signed size and digest/],
    ]) {
      scenario=name;
      await assert.rejects(run('community'),error);
      assert.equal(requests.length,2);
    }
  });
  await t.test('temporary copy also disappears when the caller fails',async()=>{
    scenario='normal';
    await assert.rejects(run('community',{fail:true}),/Fixture consumer failed/);
  });
  await t.test('version inside the NAS source tree must agree with signed metadata',async()=>{
    const repo=join(dir,'source');
    await mkdir(join(repo,'src'), {recursive:true});
    await mkdir(join(repo,'public'));
    await writeFile(join(repo,'src','server.mjs'),'// inert package source');
    await writeFile(join(repo,'public','index.html'),'<title>LightNAS</title>');
    for (const innerVersion of [version,'0.12.0']) {
      await writeFile(join(repo,'package.json'),JSON.stringify({name:'lightweight-ai-nas-os',version:innerVersion}));
      const archive=join(dir,'fixture-source.tar.gz');
      execFileSync('tar',['-czf',archive,'-C',dir,'source']);
      data=await readFile(archive);
      hash=createHash('sha256').update(data).digest('hex');
      if (innerVersion===version) {
        assert.match((await run('community',{prepare:true})).stdout,/verified and cleaned/);
        const releaseSlot=join(dir,'retained-releases');
        await mkdir(releaseSlot,{mode:0o700});
        await writeFile(join(releaseSlot,'active'),'old-source pointer');
        // Run staging and status inspection from different Node processes.
        assert.match((await run('community',{releaseSlot})).stdout,/release slot verified/);
        assert.match((await run('community',{releaseSlot,readSlot:'ready'})).stdout,/release slot verified/);
        assert.equal(requests.length,0);
        assert.match((await run('enterprise',{releaseSlot,readSlot:'missing'})).stdout,/release slot verified/);
        assert.match((await run('enterprise',{releaseSlot,auth:receipt})).stdout,/release slot verified/);
        assert.match((await run('community',{releaseSlot,preflight:'normal'})).stdout,/preflight passed/);
        assert.match((await run('enterprise',{releaseSlot,auth:receipt,preflight:'normal'})).stdout,/preflight passed/);
        await assert.rejects(run('enterprise',{releaseSlot,auth:'invalid-receipt',preflight:'normal'}),/package request failed/);
        await assert.rejects(run('enterprise',{releaseSlot,auth:receipt,preflight:'changed'}),/no longer has access/);
        await writeFile(join(releaseSlot,'community-'+hash,'source','src','server.mjs'),'// changed retained source');
        await assert.rejects(run('community',{releaseSlot,preflight:'normal'}),/retained update differs/);
        assert.equal(await readFile(join(releaseSlot,'active'),'utf8'),'old-source pointer');
        await assert.rejects(run('community',{releaseSlot}),/already has a staged or incomplete slot/);
        const incomplete=join(dir,'incomplete');
        await mkdir(join(incomplete,'community-'+hash),{recursive:true,mode:0o700});
        assert.match((await run('community',{releaseSlot:incomplete,readSlot:'missing'})).stdout,/release slot verified/);
      } else {
        await assert.rejects(run('community',{prepare:true}),/did not pass source package validation/);
        const releaseSlot=join(dir,'failed-releases');
        await mkdir(releaseSlot,{mode:0o700});
        await assert.rejects(run('community',{releaseSlot}),/did not pass source package validation/);
        assert.deepEqual(await readdir(releaseSlot),[]);
      }
    }
  });
});
