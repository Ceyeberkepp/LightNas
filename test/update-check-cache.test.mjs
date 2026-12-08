import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpdateCheckCache, UPDATE_CHECK_INTERVAL_MS } from '../src/update-check-cache.mjs';

const community = {currentVersion:'1.0.0', edition:'community'};
const enterprise = {...community, edition:'enterprise'};
const verified = (now, tier='community') => ({checkStatus:'verified',tier,updateAvailable:true,updateEnabled:false,metadataExpiresAt:new Date(now+3600000).toISOString()});

test('unconfigured appliances make no remote request', async () => {
  const cache=createUpdateCheckCache({configured:()=>false,check:()=>assert.fail('must not fetch')});
  assert.equal((await cache.refresh(community)).checkStatus,'not_configured');
});
test('concurrent manual and scheduled checks share one request; status expires in 15 minutes', async () => {
  let now=1700000000000,calls=0;
  const cache=createUpdateCheckCache({now:()=>now,configured:()=>true,check:async()=>{calls++;return verified(now);}});
  assert.equal(cache.status(community).checkStatus,'pending');
  await Promise.all([cache.refresh(community),cache.refresh(community)]);
  assert.equal(calls,1);
  assert.equal(cache.status(community).updateAvailable,true);
  assert.equal(cache.status(enterprise).checkStatus,'pending');
  now+=UPDATE_CHECK_INTERVAL_MS;
  assert.equal(cache.status(community).updateAvailable,false);
  await cache.refresh(community);
  assert.equal(calls,2);
});
test('expired signed metadata is not displayed as an available update', async () => {
  let now=1700000000000;
  const cache=createUpdateCheckCache({now:()=>now,configured:()=>true,check:async()=>({...verified(now),metadataExpiresAt:new Date(now+1000).toISOString()})});
  await cache.refresh(community);
  now+=1001;
  assert.equal(cache.status(community).checkStatus,'pending');
  assert.equal(cache.status(community).updateAvailable,false);
});
test('older in-flight tier does not replace newer tier; failures clear availability', async () => {
  let resolveOld;
  let fail=false;
  const now=1700000000000;
  const cache=createUpdateCheckCache({now:()=>now,configured:()=>true,check:async context=>{
    if(context.edition==='community')return new Promise(resolve=>{resolveOld=resolve;});
    if(fail)throw Error('offline');
    return verified(now,'enterprise');
  }});
  const old=cache.refresh(community);
  await cache.refresh(enterprise);
  resolveOld(verified(now));
  await old;
  assert.equal(cache.status(enterprise).tier,'enterprise');
  assert.equal(cache.status(community).checkStatus,'pending');
  fail=true;
  await cache.refresh(enterprise);
  assert.equal(cache.status(enterprise).checkStatus,'error');
  assert.equal(cache.status(enterprise).updateAvailable,false);
});
