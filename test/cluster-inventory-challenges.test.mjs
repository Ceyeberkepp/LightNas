import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdtemp,rm,symlink,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {generateKeyPairSync,sign} from 'node:crypto';
import {inventorySigningBytes,verifyNodeInventory} from '../src/cluster-signed-inventory.mjs';
import {openInventoryChallenges,openExistingInventoryChallenges} from '../src/cluster-inventory-challenges.mjs';
const exec=promisify(execFile);
const moduleUrl=new URL('../src/cluster-inventory-challenges.mjs',import.meta.url).href;

async function fixture(t) {
  const base=await mkdtemp(join(tmpdir(),'lightnas-challenge-'));
  t.after(()=>rm(base,{recursive:true,force:true}));
  return {base,directory:join(base,'store')};
}
test('an enrolled signature consumes the persisted record across reopens',async t=>{
  const {directory}=await fixture(t);
  const now=1000, clock=()=>now;
  const issuer=await openInventoryChallenges(directory,{clock});
  const record=await issuer.issue({nodeId:'node-1',audience:'controller'});
  const receiver=await openExistingInventoryChallenges(directory,{clock});
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const payload=Buffer.from(JSON.stringify({nodeId:record.nodeId,audience:record.audience,
    challenge:record.value,observedAt:now,vms:[{id:'vm-1'}],containers:[],apps:[]}));
  const signature=sign(null,inventorySigningBytes(payload),privateKey);
  const args={payload,signature,challenge:await receiver.lookup(record.value),now,
    enrollment:{nodeId:record.nodeId,publicKey:publicKey.export({format:'pem',type:'spki'})},
    consumeChallenge:receiver.consume};
  assert.equal(await receiver.consume({...record,audience:'other'}),false);
  assert.deepEqual((await verifyNodeInventory(args)).vms,[{id:'vm-1'}]);
  const reopened=await openExistingInventoryChallenges(directory,{clock});
  assert.equal(await reopened.lookup(record.value),null);
  assert.equal(await verifyNodeInventory({...args,consumeChallenge:reopened.consume}),null);
});
test('only one independent process can consume the same record',async t=>{
  const {directory}=await fixture(t);
  const issuer=await openInventoryChallenges(directory);
  const record=await issuer.issue({nodeId:'node-1',audience:'controller'});
  const script=`import {openExistingInventoryChallenges} from ${JSON.stringify(moduleUrl)};
    const store=await openExistingInventoryChallenges(process.argv[1]);
    console.log(await store.consume(JSON.parse(process.argv[2])));`;
  const out=await Promise.all(Array.from({length:8},()=>exec(process.execPath,
    ['--input-type=module','--eval',script,directory,JSON.stringify(record)])));
  assert.equal(out.filter(({stdout})=>stdout.trim()==='true').length,1);
  assert.equal(out.filter(({stdout})=>stdout.trim()==='false').length,7);
});
test('expiry, an unsafe directory, and invalid paths fail closed',async t=>{
  const {base,directory}=await fixture(t);
  let now=1000;
  const issuer=await openInventoryChallenges(directory,{clock:()=>now});
  const record=await issuer.issue({nodeId:'node-1',audience:'controller',ttlMs:1});
  now++;
  assert.equal(await issuer.lookup(record.value),null);
  assert.equal(await issuer.consume(record),false);
  assert.equal(await issuer.lookup('../other'),null);
  await symlink(directory,join(base,'alias'));
  await assert.rejects(openExistingInventoryChallenges(join(base,'alias')),/private/);
  await chmod(directory,0o755);
  await assert.rejects(openExistingInventoryChallenges(directory),/private/);
});

test('bounded expiry maintenance retains valid records and ignores other files',async t=>{
  const {directory}=await fixture(t);
  let now=1000;
  const issuer=await openInventoryChallenges(directory,{clock:()=>now});
  const expired=await issuer.issue({nodeId:'node-1',audience:'controller',ttlMs:1});
  const fresh=await issuer.issue({nodeId:'node-2',audience:'controller',ttlMs:200});
  await writeFile(join(directory,'.new-unrelated'),'unchanged');
  await symlink(join(directory,`challenge-${fresh.value}.json`),join(directory,`challenge-${'X'.repeat(43)}.json`));
  now=1001;
  assert.equal((await issuer.pruneExpired({scanLimit:1})).scanned,1);
  await Promise.all([issuer.pruneExpired(),issuer.pruneExpired()]);
  const names=await readdir(directory);
  assert.ok(!names.includes(`challenge-${expired.value}.json`));
  assert.ok(names.includes('.new-unrelated'));
  assert.ok(names.includes(`challenge-${'X'.repeat(43)}.json`));
  assert.deepEqual(await issuer.lookup(fresh.value),fresh);
  await assert.rejects(issuer.pruneExpired({scanLimit:4097}),/Invalid expiry sweep/);
});
