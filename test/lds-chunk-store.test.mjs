import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
async function fixture(fn){const root=await mkdtemp(join(tmpdir(),'lds-'));try{await fn(root,await new LdsChunkStore(root).init())}finally{await rm(root,{recursive:true,force:true})}}
test('immutable data survives reopen',()=>fixture(async(root,s)=>{const b=Buffer.from('LDS');const id=await s.put(b);assert.deepEqual(await (await new LdsChunkStore(root).init()).get(id),b);assert.equal(await s.put(b),id)}));
test('cleans interrupted staging',()=>fixture(async(root,s)=>{await writeFile(join(root,'staging','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),'partial');await new LdsChunkStore(root).init();assert.deepEqual(await readdir(join(root,'staging')),[])}));
test('detects corruption',()=>fixture(async(root,s)=>{const b=Buffer.from('original'),id=await s.put(b);await writeFile(join(root,'chunks',id),'corrupt');await assert.rejects(s.get(id),/checksum/);await assert.rejects(s.put(b),/corrupted/)}));
test('rejects unsafe input',()=>fixture(async(root,s)=>{await assert.rejects(s.get('../etc/passwd'),/invalid/);await assert.rejects(s.put(Buffer.alloc(0)),/invalid/);await assert.rejects(s.put(Buffer.alloc(8388609)),/invalid/)}));
test('concurrent identical writes',()=>fixture(async(root,s)=>{const b=Buffer.from('same');const ids=await Promise.all(Array.from({length:8},()=>s.put(b)));assert.equal(new Set(ids).size,1);assert.deepEqual(await s.get(ids[0]),b)}));

test('initializes nested storage roots and reopens persisted chunks',()=>fixture(async(root)=>{const nested=join(root,'new','pool','store');const s=await new LdsChunkStore(nested).init();const b=Buffer.from('nested durable chunk');const id=await s.put(b);assert.deepEqual(await (await new LdsChunkStore(nested).init()).get(id),b)}));

test('recovery refuses malformed staging names without deleting them',()=>fixture(async(root)=>{const name='a'.repeat(36);await writeFile(join(root,'staging',name),'unexpected');await assert.rejects(new LdsChunkStore(root).init(),/Unexpected staging entry/);assert.ok((await readdir(join(root,'staging'))).includes(name))}));

test('recovery validates all staging entries before deleting any',()=>fixture(async(root)=>{const valid='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',unsafe='zz-invalid';await writeFile(join(root,'staging',valid),'partial');await writeFile(join(root,'staging',unsafe),'unexpected');await assert.rejects(new LdsChunkStore(root).init(),/Unexpected staging entry/);assert.deepEqual((await readdir(join(root,'staging'))).sort(),[valid,unsafe].sort())}));
test('recovery refuses UUID-shaped symbolic links',()=>fixture(async(root)=>{const name='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';await symlink(join(root,'chunks'),join(root,'staging',name));await assert.rejects(new LdsChunkStore(root).init(),/Unexpected staging entry/);assert.ok((await readdir(join(root,'staging'))).includes(name))}));

test('rejects oversized stored chunks without unbounded reads',()=>fixture(async(root,s)=>{const b=Buffer.from('bounded'),id=await s.put(b);await writeFile(join(root,'chunks',id),Buffer.alloc(8388609));await assert.rejects(s.get(id),/Invalid stored chunk/);await assert.rejects(s.put(b),/Invalid stored chunk/)}));
test('rejects symlink chunk targets even when content matches',()=>fixture(async(root,s)=>{const b=Buffer.from('target'),id=await s.put(b),p=join(root,'chunks',id),target=join(root,'outside');await writeFile(target,b);await rm(p);await symlink(target,p);await assert.rejects(s.get(id),{code:'ELOOP'});await assert.rejects(s.put(b),{code:'ELOOP'})}));

test('recovery refuses a redirected staging directory without deleting external files',()=>fixture(async(root)=>{const {mkdir}=await import('node:fs/promises');const outside=join(root,'outside');await mkdir(outside);const name='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';await writeFile(join(outside,name),'keep');await rm(join(root,'staging'),{recursive:true});await symlink(outside,join(root,'staging'));await assert.rejects(new LdsChunkStore(root).init());assert.deepEqual(await readdir(outside),[name])}));

test('initialization refuses a symbolic-link immediate parent',()=>fixture(async(root)=>{const {mkdir}=await import('node:fs/promises');const outside=join(root,'outside');await mkdir(outside);const alias=join(root,'alias');await symlink(outside,alias);await assert.rejects(new LdsChunkStore(join(alias,'store')).init(),e=>['ENOTDIR','ELOOP'].includes(e.code));}));

test('initialization refuses a redirected ancestor before creating any directories',()=>fixture(async(root)=>{const {mkdir}=await import('node:fs/promises');const outside=join(root,'outside');await mkdir(outside);const alias=join(root,'alias');await symlink(outside,alias);await assert.rejects(new LdsChunkStore(join(alias,'new','pool','store')).init(),e=>['ENOTDIR','ELOOP'].includes(e.code));assert.deepEqual(await readdir(outside),[])}));
