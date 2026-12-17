import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createVersionedReplacementFixture} from '../test-support/desktop-versioned-replacement-fixture.mjs';
const hash = input => createHash('sha256').update(input).digest('hex');

test('two candidates based on an identical observation publish exactly once',async()=>{
 const destination=createVersionedReplacementFixture('baseline');
 const expected=destination.observe();
 const competing=['laptop edit','workstation edit'];
 const results=await Promise.all(competing.map(bytes=>Promise.resolve().then(
   ()=>destination.compareAndPublish(expected,bytes,hash(bytes)))));
 assert.deepEqual(results,['replaced','destination-changed']);
 assert.equal(destination.read().toString(),competing[0]);
});

test('restoring the old bytes does not resurrect an older observation; wrong source never commits',()=>{
 const destination=createVersionedReplacementFixture('baseline');
 const old=destination.observe();
 assert.equal(destination.compareAndPublish(old,'first edit',hash('first edit')),'replaced');
 assert.equal(destination.compareAndPublish(destination.observe(),'baseline',hash('baseline')),'replaced');
 assert.equal(destination.observe().sha256,old.sha256);
 assert.equal(destination.compareAndPublish(old,'stale edit',hash('stale edit')),'destination-changed');
 assert.equal(destination.compareAndPublish(destination.observe(),'wrong bytes',hash('other bytes')),'source-changed');
 assert.equal(destination.read().toString(),'baseline');
 assert.equal(destination.observe().version,3);
});
