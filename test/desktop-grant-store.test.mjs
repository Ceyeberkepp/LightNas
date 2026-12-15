import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod,mkdtemp,readFile,realpath,rm,stat,unlink,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopPairingProof } from '../desktop/pairing-proof.mjs';
import { createDesktopPairing } from '../src/desktop-pairing.mjs';
import { createDesktopGrantStore } from '../src/desktop-grant-store.mjs';
import { authorizeDesktopRead } from '../src/desktop-read-grant.mjs';
import { authorizeDesktopCreate } from '../src/desktop-create-grant.mjs';

async function setup(t) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'desktop-grants-test-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'desktop-grants.json');
  const load=()=>createDesktopGrantStore({stateDirectory:dir});
  const store=await load();
  const lookupScope=async (account,share,device)=>account==='gus' && share==='photos' && device
    ? {identity:'nas/photos',root:'/fixture/photos',canRead:true,canCreate:true} : null;
  const init=createDesktopPairing({lookupScope,persistGrants:store.persistGrants});
  async function pair(deviceId) {
    const proof=createDesktopPairingProof();
    const {id}=await init.approve('gus',{shareId:'photos',deviceId,challenge:proof.challenge,allowUploads:true});
    return init.redeem(id,proof.verifier);
  }
  return {dir,path,load,store,lookupScope,pair};
}

test('paired grants survive a new server store and revocation affects only the selected device',async t=>{
  const f=await setup(t), a=await f.pair('laptop'),b=await f.pair('workstation');
  const onDisk=await readFile(f.path,'utf8');
  assert.ok(!onDisk.includes(a.token) && !onDisk.includes(a.createToken));
  assert.equal(JSON.parse(onDisk).records.length,4);
  assert.equal((await stat(f.path)).mode&0o777,0o600);
  const restarted=await f.load();
  const options={lookupScope:f.lookupScope,lookupRecord:restarted.lookupRecord};
  const read=secret=>authorizeDesktopRead({...options,secret,operation:'inventory'});
  const create=secret=>authorizeDesktopCreate({...options,secret,operation:'create-file'});
  assert.equal((await read(a.token)).identity,'nas/photos');
  assert.equal((await create(a.createToken)).identity,'nas/photos');
  assert.equal(await f.store.revokeDeviceGrants('other','laptop'),0);
  assert.equal(await f.store.revokeDeviceGrants('gus','laptop'),2);
  assert.equal(await read(a.token),null);
  assert.equal(await create(a.createToken),null);
  assert.equal((await read(b.token)).identity,'nas/photos');
});

test('invalid batch, private mode loss or corruption cannot silently reset a grant store',async t=>{
  const f=await setup(t), a=await f.pair('laptop'), id=a.token.split('.')[1];
  const saved=await readFile(f.path,'utf8');
  const records=JSON.parse(saved).records;
  await assert.rejects(f.store.persistGrants([records[0],{...records[1],token:'should never persist'}]),/invalid/i);
  assert.equal(await readFile(f.path,'utf8'),saved);
  await chmod(f.path,0o644);
  await assert.rejects(f.store.lookupRecord(id),/private/i);
  await chmod(f.path,0o600);
  await writeFile(f.path,'corrupt');
  await assert.rejects(f.store.lookupRecord(id));
  await assert.rejects(f.store.persistGrants(records));
  assert.equal(await readFile(f.path,'utf8'),'corrupt');
});

test('a held disk lock rejects pending updates without removing it or poisoning later writes',async t=>{
  const f=await setup(t), existing=await f.pair('existing');
  const lock=join(f.dir,'desktop-grants.lock'), previous=await readFile(f.path);
  await writeFile(lock,'other writer',{mode:0o600,flag:'wx'});
  await assert.rejects(f.store.revokeDeviceGrants('gus','existing'),{code:'EEXIST'});
  await assert.rejects(f.pair('pending'));
  assert.deepEqual(await readFile(f.path),previous);
  assert.equal(await readFile(lock,'utf8'),'other writer');
  await unlink(lock);
  assert.equal(await f.store.revokeDeviceGrants('gus','existing'),2);
  assert.equal((await f.store.lookupRecord(existing.token.split('.')[1])).revoked,true);
  await f.pair('after-lock-release');
  assert.equal(JSON.parse(await readFile(f.path,'utf8')).records.length,4);
});
