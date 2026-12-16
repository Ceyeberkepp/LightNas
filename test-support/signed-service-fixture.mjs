// Loopback-only qualification server. The key and package never leave CI.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { stageControlCenterReleaseSlot } from '../src/control-center-ready-slot.mjs';
import { withRecheckedControlCenterRelease } from '../src/control-center-activation-precheck.mjs';
const [mode, root, input] = process.argv.slice(2);
const version = '0.12.1';
const fakeReceipt = 'disposable-qa-entitlement';
const endpoint = '/api/v1/updates/manifest';
const digestFile = join(root, 'package.sha256');
const keyPath = join(root, 'fixture-update.pub');

if (mode === 'serve') {
  const info = await stat(input);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(input)) hash.update(chunk);
  const sha256 = hash.digest('hex');
  const keys = generateKeyPairSync('ed25519');
  await writeFile(keyPath, keys.publicKey.export({format:'pem', type:'spki'}), {flag:'wx',mode:0o600});
  await writeFile(digestFile, sha256, {flag:'wx',mode:0o600});
  let origin;
  const server = createServer({
    key:await readFile(join(root,'key.pem')), cert:await readFile(join(root,'cert.pem')),
  }, (req, res) => {
    const url = new URL(req.url, origin);
    if (req.method !== 'GET') return res.writeHead(405).end();
    if (url.pathname === endpoint) {
      const tier = url.searchParams.get('tier');
      if (!['community','enterprise'].includes(tier) || url.searchParams.get('channel') !== 'stable' ||
          url.searchParams.get('arch') !== process.arch || url.searchParams.get('platform') !== process.platform ||
          req.headers.authorization !== undefined) return res.writeHead(400).end();
      const payload = {
        product:'lightnas-nas', tier, channel:'stable', version, arch:process.arch, platform:process.platform,
        expiresAt:new Date(Date.now()+600_000).toISOString(), sha256, size:info.size,
        url:origin+'/api/v1/updates/packages/'+tier+'/'+sha256,
      };
      const signature = sign(null,Buffer.from(JSON.stringify(payload)),keys.privateKey).toString('base64');
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({payload,signature}));
    }
    if (req.url === '/api/v1/updates/packages/enterprise/'+sha256) {
      if (req.headers.authorization !== 'Bearer '+fakeReceipt) return res.writeHead(403).end();
    } else if (req.url === '/api/v1/updates/packages/community/'+sha256) {
      if (req.headers.authorization !== undefined) return res.writeHead(400).end();
    } else return res.writeHead(404).end();
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':info.size});
    createReadStream(input).on('error',()=>res.destroy()).pipe(res);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  origin='https://127.0.0.1:'+server.address().port;
  await writeFile(join(root,'fixture-manifest-url'), origin+endpoint, {flag:'wx',mode:0o600});
} else if (mode === 'stage' || mode === 'handoff') {
  const tier = process.argv[5];
  assert.ok(['community','enterprise'].includes(tier));
  const url = new URL(await readFile(join(root,'fixture-manifest-url'),'utf8'));
  assert.equal(url.hostname,'127.0.0.1');
  process.env.LIGHTNAS_UPDATE_MANIFEST_URL=url.href;
  process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE=keyPath;
  const receipt=tier==='enterprise'?fakeReceipt:undefined;
  const releaseRoot=join(root,'retained');
  const digest=await readFile(digestFile,'utf8');
  const options={currentVersion:'0.12.0',version,tier};
  if (mode==='stage') {
    const entry=await stageControlCenterReleaseSlot({...options,receipt},releaseRoot);
    assert.equal(entry.sha256,digest);
    console.log('PASS retained verified '+tier+' update without activating it');
  } else {
    const output=await lstat(input);
    assert.ok(output.isDirectory() && !output.isSymbolicLink());
    assert.deepEqual(await readdir(input),[],'Fixture slot must be empty');
    await withRecheckedControlCenterRelease({
      ...options,root:releaseRoot,digest,
      getAuthorization:async()=>({tier,receipt}),
    },async fresh=>{
      for (const name of await readdir(fresh.directory)) {
        await cp(join(fresh.directory,name),join(input,name),{recursive:true,force:false,errorOnExist:true});
      }
    });
    console.log('PASS fresh '+tier+' bytes revalidated and handed to the disposable service slot');
  }
} else {
  throw new Error('Expected serve, stage or handoff mode');
}
