// Hosted-only caller provides a real, mounted disposable LDS filesystem.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtemp, readFile, writeFile, open, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const [target, mode] = process.argv.slice(2);
assert.equal(process.getuid?.() === 0, false);
const scratch = await mkdtemp(join(tmpdir(), 'ln-lds-license-'));
const mountIdentity = async () => {
  const row = (await readFile('/proc/self/mountinfo','utf8')).split('\n')
    .filter(line => line.split(' ')[4] === target);
  assert.equal(row.length, 1, 'require exactly one kernel mount');
  assert.match(row[0].split(' - ')[1], /^fuse(?:\.[^ ]+)? /);
  return row[0].split(' ').slice(0,5);
};
const preflight = mode === '--local-receipt-only';
assert.ok(preflight || target === '/mnt/lightnas-lds-live/mount', 'expected dedicated managed mount target');
const file = join(preflight ? scratch : target, 'license-revocation-proof.txt');
const instanceId = randomUUID(), licenseId = randomUUID();
const opts = {instanceId, version:'mounted-revocation-fixture'};
const expiresAt = new Date(Date.now()+120000).toISOString();
const {publicKey,privateKey} = generateKeyPairSync('ed25519');
const envelope = data => {
  const bytes = Buffer.from(JSON.stringify(data));
  return {payload:bytes.toString('base64url'), signature:sign(null,bytes,privateKey).toString('base64url')};
};
const initial = envelope({instanceId,licenseId,edition:'enterprise',expiresAt,features:{distributed_lds:true,support:true}});
const source = 'https://fixture.invalid/api/v1/license/verify';
const receipt = join(scratch,'receipt.json');
Object.assign(process.env,{LIGHTNAS_LICENSE_RECEIPT:receipt, LIGHTNAS_LICENSE_SERVER_URL:source,
  LIGHTNAS_LICENSE_PUBLIC_KEY_PEM:publicKey.export({format:'pem',type:'spki'}), LIGHTNAS_LICENSE_DEVICE_KEY_FILE:''});
let polled = 0;
globalThis.fetch = async (url, init) => {
  polled++;
  assert.equal(url,source.replace('/verify','/status'));
  const bearer = initial.payload+'.'+initial.signature;
  assert.equal(init.headers.Authorization,'Bearer '+bearer);
  const {nonce} = JSON.parse(init.body);
  assert.match(nonce,/^[a-f\d]{64}$/);
  return Response.json({status:'revoked',proof:envelope({instanceId,licenseId,edition:'community',expiresAt,features:{},
    reason:'revoked',nonce,replaces:createHash('sha256').update(bearer).digest('hex')})});
};
try {
  const originalMount = preflight ? null : await mountIdentity();
  await writeFile(receipt,JSON.stringify(initial),{mode:0o600,flag:'wx'});
  const {licenseStatus,pollLicenseRevocation} = await import('../src/license.mjs');
  assert.equal((await licenseStatus(opts)).edition,'enterprise');
  await writeFile(file,'before revoke\n',{flag:'wx'});
  const held = await open(file,'r');
  const old = await held.stat();
  try {
    assert.equal(await pollLicenseRevocation(opts),true);
    assert.equal(polled,1);
    const status = await licenseStatus(opts);
    assert.deepEqual([status.edition,status.verified,status.supportAvailable,status.features],['community',true,false,{}]);
    if (!preflight) assert.deepEqual(await mountIdentity(),originalMount,'same kernel mount after downgrade');
    assert.equal((await held.stat()).ino,old.ino,'preserve open inode');
    const read = Buffer.alloc(14);
    assert.equal((await held.read(read,0,read.length,0)).bytesRead,read.length);
    assert.equal(read.toString(),'before revoke\n');
    await writeFile(file,'after revoke\n',{flag:'a'});
    assert.equal(await readFile(file,'utf8'),'before revoke\nafter revoke\n');
    assert.equal((await stat(file)).ino,old.ino);
  } finally { await held.close(); }
  console.log(preflight?'PASS: local receipt-only preflight; not a FUSE test':
    'PASS: real LDS FUSE mount identity and open inode unchanged; file reads and append passed through signed downgrade');
} finally { await rm(scratch,{recursive:true,force:true}); }
