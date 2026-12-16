// Loopback-only qualification server. The key and package never leave CI.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { withStagedControlCenterPackage } from '../src/control-center-package-stage.mjs';

const exec = promisify(execFile);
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
} else if (mode === 'stage') {
  const tier = process.argv[5];
  assert.ok(['community','enterprise'].includes(tier));
  const url = new URL(await readFile(join(root,'fixture-manifest-url'),'utf8'));
  assert.equal(url.hostname,'127.0.0.1');
  const output = await lstat(input);
  assert.ok(output.isDirectory() && !output.isSymbolicLink());
  assert.deepEqual(await readdir(input),[],'Fixture slot must be empty');
  process.env.LIGHTNAS_UPDATE_MANIFEST_URL=url.href;
  process.env.LIGHTNAS_UPDATE_PUBLIC_KEY_FILE=keyPath;
  await withStagedControlCenterPackage({
    currentVersion:'0.12.0',version,tier,receipt:tier==='enterprise'?fakeReceipt:undefined,
  }, async ({path,sha256}) => {
    assert.equal(sha256,await readFile(digestFile,'utf8'));
    await exec('python3', ['-c', `
from pathlib import Path
import shutil, sys, tarfile
src, out = sys.argv[1:]
root = Path(out)
seen = set()
total = 0
with tarfile.open(src, 'r|gz') as archive:
    for count, member in enumerate(archive, 1):
        parts = member.name.rstrip('/').split('/')
        if count > 20000 or parts[0] != 'candidate' or not all(p and p not in ('.','..') for p in parts):
            raise ValueError('Invalid fixture archive layout')
        if not (member.isfile() or member.isdir()) or (len(parts)==1 and not member.isdir()):
            raise ValueError('Expected only ordinary fixture files and directories')
        target = root.joinpath(*parts[1:])
        if target in seen:
            raise ValueError('Repeated fixture path')
        seen.add(target)
        if member.isdir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            total += member.size
            if total > 128 * 1024 * 1024:
                raise ValueError('Fixture archive expansion exceeds the limit')
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as stream, target.open('xb') as output:
                shutil.copyfileobj(stream, output, 128*1024)
`,path,input],{timeout:15000});
  });
  console.log('PASS staged the verified '+tier+' package from a disposable HTTPS fixture');
} else {
  throw new Error('Expected serve or stage mode');
}
