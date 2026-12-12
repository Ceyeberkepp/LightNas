import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {sealRelease,verifyRelease,inventoryRelease} from '../scripts/release-protection.mjs';
const pair=generateKeyPairSync('ed25519');
const priv=pair.privateKey.export({type:'pkcs8',format:'pem'});
const pub=pair.publicKey.export({type:'spki',format:'pem'});
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'lightnas-release-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'app.js'),'console.log("LightNAS");');
  return root;
}
test('signs and verifies exactly the shipped bytes; modified or extra files fail',async t=>{
  const root=await fixture(t);
  const seal=await sealRelease(root,priv);
  assert.equal(await verifyRelease(root,seal,pub),true);
  await writeFile(join(root,'app.js'),'modified');
  await assert.rejects(verifyRelease(root,seal,pub),/do not match/);
  await writeFile(join(root,'app.js'),'console.log("LightNAS");');
  await writeFile(join(root,'extra.js'),'extra');
  await assert.rejects(verifyRelease(root,seal,pub),/do not match/);
});
test('rejects forged manifests, source maps, private keys and symlinks',async t=>{
  const root=await fixture(t);
  const seal=await sealRelease(root,priv);
  await assert.rejects(verifyRelease(root,{...seal,payload:seal.payload+' '},pub),/signature invalid/);
  await writeFile(join(root,'app.js.map'),'{}');
  await assert.rejects(inventoryRelease(root),/Forbidden/);
  await rm(join(root,'app.js.map'));
  await writeFile(join(root,'accidental.txt'),priv);
  await assert.rejects(inventoryRelease(root),/Private key marker/);
  await rm(join(root,'accidental.txt'));
  await symlink('/etc/passwd',join(root,'link'));
  await assert.rejects(inventoryRelease(root),/Symbolic links/);
});
