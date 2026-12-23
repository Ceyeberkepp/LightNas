import test from 'node:test';
import assert from 'node:assert/strict';
import { issueDesktopReadGrant, authorizeDesktopRead } from '../src/desktop-read-grant.mjs';

async function setup() {
  const grants = new Map(), scope = {identity:'nas-a/share-a',root:'/fixture/photos',canRead:true};
  const lookupScope = async(account,share) => account==='user-a' && share==='share-a' ? scope : null;
  const options = {lookupScope,now:()=>1000};
  const {record,secret} = await issueDesktopReadGrant({...options,approvedAccountId:'user-a',approvedShareId:'share-a'});
  grants.set(record.id,JSON.parse(JSON.stringify(record)));
  const check = (overrides={}) => authorizeDesktopRead({ ...options, secret, operation:'inventory',
    lookupRecord:async id=>grants.get(id), ...overrides });
  return {scope,grants,record,secret,check,options};
}

test('read grant exposes only its approved share and stores no bearer secret',async()=>{
  const f=await setup();
  assert.ok(!JSON.stringify(f.record).includes(f.secret));
  assert.deepEqual(await f.check(),{identity:'nas-a/share-a',root:'/fixture/photos'});
  assert.deepEqual(await f.check({operation:'download'}),{identity:'nas-a/share-a',root:'/fixture/photos'});
  assert.equal(await f.check({operation:'upload'}),null);
  assert.equal(await f.check({operation:'delete'}),null);
  await assert.rejects(issueDesktopReadGrant({...f.options,approvedAccountId:'user-b',approvedShareId:'share-a'}),/cannot read/);
});

test('loss of current access, share remap, expiry or revocation all fail closed',async()=>{
  const f=await setup();
  assert.equal(await f.check({now:()=>f.record.expiresAt}),null);
  f.scope.canRead=false;
  assert.equal(await f.check(),null);
  f.scope.canRead=true;f.scope.identity='nas-a/new-scope';
  assert.equal(await f.check(),null);
  f.scope.identity=f.record.shareIdentity;
  f.grants.get(f.record.id).revoked=true;
  assert.equal(await f.check(),null);
});

test('invalid and unrelated credentials do not produce any scope',async()=>{
  const f=await setup();
  const altered = f.secret.slice(0,-1) + (f.secret.endsWith('A')?'B':'A');
  assert.equal(await f.check({secret:altered}),null);
  assert.equal(await f.check({secret:'general-api-token'}),null);
  f.grants.get(f.record.id).purpose='general-api';
  assert.equal(await f.check(),null);
});
