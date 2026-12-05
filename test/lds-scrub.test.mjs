import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {scrubChunks} from '../src/lds-scrub.mjs';
const b=Buffer.from('chunk'),id=createHash('sha256').update(b).digest('hex');
test('scrub distinguishes valid, corrupt, missing and unavailable replicas',async()=>{const nodes=[{id:'a',store:{get:async()=>b}},{id:'b',store:{get:async()=>Buffer.from('bad')}},{id:'c',store:{get:async()=>{throw Object.assign(Error('missing'),{code:'ENOENT'})}}},{id:'d',store:{get:async()=>{throw Error('offline')}}}];const [r]=await scrubChunks({ids:[id,id],nodes});assert.equal(r.healthy,1);assert.deepEqual(r.replicas.map(x=>x.status),['healthy','corrupt','missing','unreadable'])});
test('rejects unsafe scope before reading',async()=>{let reads=0;const nodes=[{id:'a',store:{get:async()=>{reads++;return b}}}];await assert.rejects(scrubChunks({ids:[id,'../bad'],nodes}),/invalid chunk/);await assert.rejects(scrubChunks({ids:[id,id],nodes,limit:1}),/scope/);assert.equal(reads,0)});
