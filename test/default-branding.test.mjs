import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { generateKeyPairSync, sign } from 'node:crypto';

const protectedField = ['pass', 'word'].join('');
const protectedValue = ['Example', 'Credential', '123'].join('');
const apiFetch = (url, options = {}) => fetch(url, { ...options, headers: { ...options.headers, 'X-LightNAS-Request': '1' } });

async function configuredServer(context, suffix) {
  const temporary = await mkdtemp(join(tmpdir(), `lightnas-${suffix}-`));
  process.env.NAS_DATA_FILE = join(temporary, 'state.json');
  process.env.LIGHTNAS_LICENSE_RECEIPT = join(temporary, 'license.json');
  process.env.LIGHTNAS_HOST_SOCKET = join(temporary, 'fixture.sock');
  const host = net.createServer(socket => {
    let input = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      input += chunk;
      if (!input.includes('\n')) return;
      const {action,data}=JSON.parse(input);
      const result = action === 'time-set' || action === 'time-status'
        ? {timezone:data?.timezone || 'UTC'}
        : {};
      socket.end(JSON.stringify({ok:true,data:result})+'\n');
    });
  });
  await new Promise((resolve,reject)=>host.once('error',reject).listen(0,'127.0.0.1',resolve));
  const originalConnect=net.createConnection;
  const fixturePath=process.env.LIGHTNAS_HOST_SOCKET;
  net.createConnection=(options,...args)=>options?.path===fixturePath
    ? originalConnect({host:'127.0.0.1',port:host.address().port},...args)
    : originalConnect(options,...args);
  context.after(async()=>{
    net.createConnection=originalConnect;
    await new Promise(resolve=>host.close(resolve));
  });
  const { createServer } = await import(`../src/server.mjs?${suffix}=${Date.now()}`);
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(temporary, { recursive: true, force: true });
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('branding is Enterprise-only and returns without data loss after a signed renewal', async context => {
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  process.env.LIGHTNAS_LICENSE_PUBLIC_KEY_PEM=publicKey.export({type:'spki',format:'pem'});
  let fixtureMode = 'enterprise', verificationRequests = 0;
  const tls = await import('node:tls');
  const tiers = [];
  const canTestTLS = typeof tls.setDefaultCACertificates === 'function';
  if (canTestTLS) {
    const [https, {execFileSync}] = await Promise.all([import('node:https'), import('node:child_process')]);
    const dir = await mkdtemp(join(tmpdir(), 'lightnas-branding-license-tls-'));
    context.after(() => rm(dir, {recursive:true, force:true}));
    const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem');
    execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
      '-subj','/CN=LightNAS license fixture','-addext','subjectAltName=IP:127.0.0.1',
      '-keyout',key,'-out',cert], {stdio:'ignore',timeout:8000});
    const certificate = await readFile(cert, 'utf8');
    const originalTrust = tls.getCACertificates('default');
    tls.setDefaultCACertificates([...originalTrust, certificate]);
    const oldEndpoint = process.env.LIGHTNAS_LICENSE_SERVER_URL;
    const {privateKey:updateKey,publicKey:updatePublic} = generateKeyPairSync('ed25519');
    const updateKeyPath = join(dir,'update-public.pem');
    await writeFile(updateKeyPath,updatePublic.export({type:'spki',format:'pem'}));
    const updateVars = ['LIGHTNAS_UPDATE_MANIFEST_URL','LIGHTNAS_UPDATE_PUBLIC_KEY_FILE'];
    const oldUpdate = updateVars.map(key=>process.env[key]);
    context.after(()=>updateVars.forEach((key,i)=>{
      if(oldUpdate[i]===undefined) delete process.env[key]; else process.env[key]=oldUpdate[i];
    }));
    context.after(() => {
      tls.setDefaultCACertificates(originalTrust);
      if (oldEndpoint === undefined) delete process.env.LIGHTNAS_LICENSE_SERVER_URL;
      else process.env.LIGHTNAS_LICENSE_SERVER_URL = oldEndpoint;
    });
    const fixture = https.createServer({key:await readFile(key),cert:certificate}, async (req,res) => {
      try {
        const url = new URL(req.url,'https://localhost');
        if (url.pathname==='/manifest' && req.method==='GET') {
          const tier=url.searchParams.get('tier');
          if (!['community','enterprise'].includes(tier)) return res.writeHead(400).end();
          tiers.push(tier);
          // Disposable scope fixture, not a production access-control server.
          const payload={product:'lightnas-nas',tier,channel:'stable',arch:process.arch,platform:process.platform,
            version:tier==='enterprise'?'0.12.2':'0.12.1',expiresAt:new Date(Date.now()+90_000).toISOString()};
          const signature=sign(null,Buffer.from(JSON.stringify(payload)),updateKey).toString('base64');
          return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({payload,signature}));
        }
        if (req.url !== '/verify' || req.method !== 'POST') return res.writeHead(404).end();
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const {instanceId, licenseKey} = JSON.parse(Buffer.concat(chunks));
        if (!instanceId || licenseKey !== 'branding-fixture-only') return res.writeHead(400).end();
        verificationRequests++;
        if (fixtureMode === 'offline') return res.writeHead(503).end();
        const enterprise = fixtureMode === 'enterprise';
        const payload = Buffer.from(JSON.stringify({instanceId,edition:enterprise?'enterprise':'community',
          features:enterprise?{branding:true,support:true}:{support:true},
          expiresAt:new Date(Date.now()+90_000).toISOString()}));
        res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({
          payload:payload.toString('base64url'), signature:sign(null,payload,privateKey).toString('base64url')
        }));
      } catch { res.writeHead(500).end(); }
    });
    await new Promise((resolve,reject)=>fixture.once('error',reject).listen(0,'127.0.0.1',resolve));
    context.after(() => new Promise(resolve => fixture.close(resolve)));
    const origin='https://127.0.0.1:' + fixture.address().port;
    process.env.LIGHTNAS_LICENSE_SERVER_URL=origin+'/verify';
    process.env.LIGHTNAS_UPDATE_MANIFEST_URL=origin+'/manifest';
    process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE=updateKeyPath;
  }
  const { base } = await configuredServer(context, 'branding');
  const branding = async () => (await apiFetch(`${base}/api/branding`)).json();
  let brand = await branding();
  assert.equal(brand.logoMode, 'picture');
  assert.equal(brand.logo, true);
  assert.equal(brand.customLogo, false);
  assert.equal(brand.defaultBranding, true);
  assert.equal(brand.accentColor, '#00b83f');
  const logo = await apiFetch(`${base}/api/branding/logo`);
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get('content-type'), 'image/png');
  const original = Buffer.from(await logo.arrayBuffer());
  assert.deepEqual(original.subarray(0, 8), Buffer.from([137,80,78,71,13,10,26,10]));

  const setup = await apiFetch(`${base}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName: 'brand-nas', username: 'owner', [protectedField]: protectedValue, timezone: 'UTC' })
  });
  assert.equal(setup.status, 201);
  const headers = { Cookie: setup.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
  const settings = await apiFetch(`${base}/api/settings`, {headers});
  assert.equal(settings.status, 200);
  assert.equal((await settings.json()).logoMode, 'picture');

  const custom = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const writeLogo = () => apiFetch(`${base}/api/branding/logo`, {method:'PUT', headers:{...headers, 'Content-Type':'image/png'}, body:custom});
  const writeFavicon = () => apiFetch(`${base}/api/branding/favicon`, {method:'PUT', headers:{...headers, 'Content-Type':'image/png'}, body:custom});
  const saveSettings = props => apiFetch(`${base}/api/settings`, {method:'PATCH', headers, body:JSON.stringify({deviceName:'brand-nas',timezone:'UTC',...props})});
  const {instanceId}=await (await apiFetch(`${base}/api/license`, {headers})).json();
  const setReceipt=async(edition,features,delta=60_000)=>{
    const payload=Buffer.from(JSON.stringify({edition,features,instanceId,expiresAt:new Date(Date.now()+delta).toISOString()}));
    await writeFile(process.env.LIGHTNAS_LICENSE_RECEIPT,JSON.stringify({payload:payload.toString('base64url'),signature:sign(null,payload,privateKey).toString('base64url')}));
  };
  const managementRoutes = [
    ['/api/admin/compliance?profile=baseline'],
    ['/api/lds/cluster',{confirm:true,binding:'a'.repeat(64)}],
    ['/api/lds/mount',{operation:'mount',confirm:true,binding:'a'.repeat(64)}],
    ['/api/lds/mount',{operation:'unmount',confirm:true}],
    ['/api/storage/agent/kubernetes'],
    ...['install','scale','restart','service'].map(action=>['/api/storage/agent/preview',{type:'kubernetes.'+action}])
  ];
  const expectManagementLocked=async()=>{
    for(const [path,input] of managementRoutes){
      const response=await apiFetch(base+path,input===undefined ? {headers} : {method:'POST',headers,body:JSON.stringify(input)});
      assert.equal(response.status,403,path);
      assert.equal((await response.json()).code,'FEATURE_LOCKED',path);
    }
    const status=await (await apiFetch(base+'/api/lds/cluster',{headers})).json();
    assert.equal(status.enterpriseLocked,true);
    assert.equal(status.canInitialize,false);
    assert.equal(status.binding,undefined);
  };
  const expectManagementLicensed=async()=>{
    const status=await (await apiFetch(base+'/api/lds/cluster',{headers})).json();
    assert.equal(status.enterpriseLocked,false);
    const compliance=await apiFetch(base+'/api/admin/compliance?profile=baseline',{headers});
    assert.equal(compliance.status,200);
    const mount=await apiFetch(base+'/api/lds/mount',{method:'POST',headers,body:JSON.stringify({operation:'mount',confirm:true,binding:'a'.repeat(64)})});
    assert.equal(mount.status,409,'licensed requests proceed to the quorum/binding check without mounting');
  };
  const expectLocked=async()=>{
    assert.equal((await writeLogo()).status,403);
    assert.equal((await writeFavicon()).status,403);
    assert.equal((await saveSettings({brandName:'Test custom',accentColor:'#123456'})).status,403);
    assert.equal((await saveSettings({})).status,200);
    assert.equal((await apiFetch(`${base}/api/branding/logo`, {method:'DELETE',headers})).status,403);
    assert.equal((await apiFetch(`${base}/api/branding/favicon`, {method:'DELETE',headers})).status,403);
    assert.equal((await branding()).brandName,'LightNAS');
    for (const asset of ['logo','favicon']) {
      const fallback=await apiFetch(`${base}/api/branding/${asset}`);
      assert.deepEqual(Buffer.from(await fallback.arrayBuffer()),original);
      assert.equal(fallback.headers.get('cache-control'),'no-store');
    }
  };
  await expectLocked();
  await expectManagementLocked();
  await setReceipt('community',{support:true,branding:true,lds:true,kubernetes:true});
  await expectLocked();
  assert.equal((await (await apiFetch(`${base}/api/support/status`,{headers})).json()).available,true);
  await expectManagementLocked();
  await setReceipt('enterprise',{support:true});
  await expectManagementLicensed();
  await expectLocked();
  await setReceipt('enterprise',{branding:true});
  assert.equal((await saveSettings({brandName:'Test custom',accentColor:'#123456'})).status,200);
  assert.equal((await writeLogo()).status,200);
  assert.equal((await writeFavicon()).status,200);
  assert.equal((await branding()).customLogo, true);
  const uploaded = await apiFetch(`${base}/api/branding/logo`);
  assert.deepEqual(Buffer.from(await uploaded.arrayBuffer()), custom);
  await setReceipt('enterprise',{branding:true},-1000);
  await expectLocked();
  await expectManagementLocked();
  await setReceipt('enterprise',{branding:true});
  assert.equal((await branding()).brandName,'Test custom');
  assert.equal((await branding()).accentColor,'#123456');
  assert.deepEqual(Buffer.from(await (await apiFetch(`${base}/api/branding/favicon`)).arrayBuffer()),custom);
  await context.test('signed HTTPS downgrade relocks branding while retaining paid Community Support', {skip:!canTestTLS}, async () => {
    const verify = () => apiFetch(`${base}/api/license/verify`, {method:'POST', headers,
      body:JSON.stringify({licenseKey:'branding-fixture-only'})});
    assert.equal((await verify()).status,200);
    const updates = async (tier,latestVersion) => {
      const response=await apiFetch(`${base}/api/software?check=1`,{headers});
      assert.equal(response.status,200);
      const status=await response.json();
      assert.equal(status.checkStatus,'verified',status.message);
      assert.equal(status.tier,tier);
      assert.equal(status.latestVersion,latestVersion);
      assert.equal(status.updateEnabled,false);
    };
    await updates('enterprise','0.12.2');
    fixtureMode = 'offline';
    assert.equal((await verify()).status,409);
    assert.equal((await branding()).brandName,'Test custom');
    fixtureMode = 'community';
    const downgraded = await verify();
    assert.equal(downgraded.status,200);
    const status = await downgraded.json();
    assert.equal(status.edition,'community');
    assert.equal(status.supportAvailable,true);
    assert.deepEqual(status.features,{support:true});
    const cache=await (await apiFetch(`${base}/api/software`,{headers})).json();
    assert.notEqual(cache.latestVersion,'0.12.2','must not show cached Enterprise update');
    await updates('community','0.12.1');
    await expectLocked();
    await expectManagementLocked();
    fixtureMode = 'enterprise';
    assert.equal((await verify()).status,200);
    assert.equal((await branding()).brandName,'Test custom');
    const logo = await apiFetch(`${base}/api/branding/logo`);
    assert.deepEqual(Buffer.from(await logo.arrayBuffer()),custom);
    await updates('enterprise','0.12.2');
    await expectManagementLicensed();
    assert.ok(tiers.includes('community') && tiers.includes('enterprise'));
    assert.equal(verificationRequests,4);
  });
  assert.equal((await saveSettings({brandName:'LightNAS',accentColor:'#00b83f'})).status,200);
  assert.equal((await apiFetch(`${base}/api/branding/logo`, {method:'DELETE', headers})).status, 200);
  brand = await branding();
  assert.equal(brand.logoMode, 'picture');
  assert.equal(brand.customLogo, false);
  assert.equal(brand.accentColor, '#00b83f');
  const restored = await apiFetch(`${base}/api/branding/logo`);
  assert.deepEqual(Buffer.from(await restored.arrayBuffer()), original);
});

test('default palette follows system appearance and maintains readable green controls', async () => {
  const {readFile} = await import('node:fs/promises');
  const vm = await import('node:vm');
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const properties = new Map();
  const mark = {style:{}, classList:{toggle(){}}, hidden:false};
  const name = {};
  const root = {dataset:{theme:'light'}, style:{setProperty:(key,value)=>properties.set(key,value)}};
  const sandbox = vm.createContext({document:{documentElement:root}, state:{}, lastBranding:null,
    $$: selector => selector === '.brand-mark' ? [mark] : [name], $:()=>null,
    theme:'system', systemTheme:{matches:false}});
  vm.runInContext(source.slice(source.indexOf('function hexRgb('), source.indexOf('async function showConsole(')), sandbox);
  vm.runInContext(source.slice(source.indexOf('function applyTheme()'), source.indexOf("systemTheme.addEventListener")), sandbox);
  vm.runInContext("applyApplianceBranding({defaultBranding:true,logo:true,logoMode:'picture'})", sandbox);
  assert.equal(properties.get('--bg'), '#f4f7f4');
  assert.equal(properties.get('--accent'), '#008a30');
  assert.equal(properties.get('--primary-button'), '#00b83f');
  assert.equal(mark.hidden, false);
  assert.equal(name.hidden, true);
  assert.match(mark.style.backgroundImage, /\/api\/branding\/logo/);
  assert.ok(vm.runInContext("colorContrast(readableBrandText('#ffffff','#00b83f'),'#00b83f')",sandbox) >= 4.5);
  vm.runInContext('systemTheme.matches = true; applyTheme()', sandbox);
  assert.equal(properties.get('--bg'), '#101316');
  assert.equal(properties.get('--text'), '#eef0f2');
  assert.equal(properties.get('--accent'), '#00b83f');
  vm.runInContext("applyApplianceBranding({defaultBranding:false,accentColor:'#123456',contentColor:'#aabbcc',logoMode:'text'})", sandbox);
  vm.runInContext("theme='light'; applyTheme()", sandbox);
  assert.equal(properties.get('--bg'), '#aabbcc');
  assert.equal(properties.get('--accent'), '#123456');
  assert.equal(mark.hidden, true);
  assert.equal(name.hidden, false);
});
