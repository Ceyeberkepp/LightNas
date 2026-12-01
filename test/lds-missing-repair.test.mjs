import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {repairMissingChunk} from '../src/lds-missing-repair.mjs';
const bytes=Buffer.from('verified'),id=createHash('sha256').update(bytes).digest('hex');
function node(name,initial){
 let data=initial,writes=0;
 return {id:name,domain:name,get writes(){return writes},store:{
  async get(){if(!data)throw Object.assign(Error('missing'),{code:'ENOENT'});return data},
  async put(b){writes++;data=b;return createHash('sha256').update(b).digest('hex')}
 }};
}
test('repairs only missing replicas and verifies the result',async()=>{
 const a=node('a',bytes),b=node('b'),c=node('c',Buffer.from('corrupt'));
 const r=await repairMissingChunk(id,[a,b,c]);
 assert.deepEqual(r.results.map(x=>x.status),['healthy','repaired','corrupt']);
 assert.equal(r.healthy,2);assert.equal(b.writes,1);assert.equal(c.writes,0);
});
test('no verified source means no writes',async()=>{
 const nodes=[node('a'),node('b'),node('c',Buffer.from('bad'))];
 await assert.rejects(repairMissingChunk(id,nodes),/no verified/);
 assert.equal(nodes.reduce((n,x)=>n+x.writes,0),0);
});
test('rejects duplicate failure domains before writing',async()=>{
 const a=node('a',bytes),b=node('b'),c=node('c');c.domain=b.domain;
 await assert.rejects(repairMissingChunk(id,[a,b,c]),/placement/);
 assert.equal(b.writes,0);
});
