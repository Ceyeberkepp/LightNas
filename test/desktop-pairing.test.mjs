import test from 'node:test';
import assert from 'node:assert/strict';
import { createDesktopPairingProof } from '../desktop/pairing-proof.mjs';
import { createDesktopPairing } from '../src/desktop-pairing.mjs';
import { authorizeDesktopRead } from '../src/desktop-read-grant.mjs';
import { authorizeDesktopCreate } from '../src/desktop-create-grant.mjs';

function fixture(persist=true) {
  const records=new Map();
  let enabled=true,time=1000;
  const scope={identity:'nas/photos',root:'/fixture/photos',canRead:true,canCreate:true};
  const lookupScope=async (a,s,d)=>enabled && a==='gus' && s==='photos' && d==='desktop' ? scope : null;
  const now=()=>time;
  const pairing=createDesktopPairing({lookupScope,now,persistGrants:async grants=>{
    if(!persist) return false;
    for (const record of grants) records.set(record.id,JSON.parse(JSON.stringify(record)));
    return true;
  }});
  const lookupRecord=async id=>records.get(id);
  const approve=(proof,extra)=>pairing.approve('gus',{shareId:'photos',deviceId:'desktop',challenge:proof.challenge,...extra});
  return {pairing,approve,records,scope,lookupScope,lookupRecord,now,disable:()=>{enabled=false;},expire:()=>{time+=300_000;}};
}

test('paired desktop is read-only by default and responds to device revocation',async()=>{
  const f=fixture(), proof=createDesktopPairingProof();
  const {id}=await f.approve(proof);
  const credentials=await f.pairing.redeem(id,proof.verifier);
  assert.equal(credentials.createToken,undefined);
  assert.equal(f.records.size,1);
  const args={secret:credentials.token,operation:'inventory',
    lookupScope:f.lookupScope,lookupRecord:f.lookupRecord,now:f.now};
  assert.equal((await authorizeDesktopRead(args)).identity,'nas/photos');
  f.scope.root='/fixture/other';
  assert.equal(await authorizeDesktopRead(args),null);
  f.scope.root='/fixture/photos';
  f.disable();
  assert.equal(await authorizeDesktopRead(args),null);
});

test('explicit upload approval issues both scoped credentials only once',async()=>{
  const f=fixture(), proof=createDesktopPairingProof();
  const {id}=await f.approve(proof,{allowUploads:true});
  await assert.rejects(f.pairing.redeem(id,createDesktopPairingProof().verifier),{status:401});
  const outcomes=await Promise.allSettled([f.pairing.redeem(id,proof.verifier),f.pairing.redeem(id,proof.verifier)]);
  assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1);
  const credentials=outcomes.find(result=>result.status==='fulfilled').value;
  assert.equal(f.records.size,2);
  assert.ok(!JSON.stringify([...f.records]).includes(credentials.createToken));
  assert.equal((await authorizeDesktopCreate({secret:credentials.createToken,operation:'create-file',
    lookupScope:f.lookupScope,lookupRecord:f.lookupRecord,now:f.now})).identity,'nas/photos');
});

test('expired, cancelled, remapped or unsaved approvals release no credentials',async()=>{
  const f=fixture(), proof=createDesktopPairingProof();
  const old=await f.approve(proof);f.expire();
  await assert.rejects(f.pairing.redeem(old.id,proof.verifier),{status:401});
  const cancelled=await f.approve(proof);
  assert.equal(f.pairing.cancel('other',cancelled.id),false);
  assert.equal(f.pairing.cancel('gus',cancelled.id),true);
  await assert.rejects(f.pairing.redeem(cancelled.id,proof.verifier),{status:401});
  const remap=await f.approve(proof);f.scope.root='/fixture/replacement';
  await assert.rejects(f.pairing.redeem(remap.id,proof.verifier),{status:403});
  const offline=fixture(false), approved=await offline.approve(proof);
  await assert.rejects(offline.pairing.redeem(approved.id,proof.verifier),{status:503});
  await assert.rejects(offline.pairing.redeem(approved.id,proof.verifier),{status:401});
  assert.equal(f.records.size,0);
  assert.equal(offline.records.size,0);
});
