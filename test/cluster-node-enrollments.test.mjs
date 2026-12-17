import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdtemp,rm,mkdir,symlink,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openClusterNodeEnrollments} from '../src/cluster-node-enrollments.mjs';
const credentials=()=>({fingerprint:randomBytes(32).toString('hex'),
  publicKey:generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'})});

test('durable enrollment fencing prevents accidental reactivation and stale writes',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ln-enrollments-'));
  const admin=Symbol('trusted admin');
  const open=()=>openClusterNodeEnrollments(root,{authorizeChange:principal=>principal===admin});
  let a,b;
  try{
    a=open();b=open();
    const c=credentials(),nodeId='lab',enroll={...c,nodeId,expectedGeneration:0};
    assert.deepEqual(await a.enroll({isAdmin:true},enroll),{changed:false,reason:'forbidden'});
    assert.equal(a.getEnrollment(nodeId),null);
    assert.deepEqual(await a.enroll(admin,enroll),{changed:true,generation:1});
    assert.equal(b.lookupPeer(c.fingerprint).nodeId,nodeId);
    assert.deepEqual(await b.enroll(admin,{...credentials(),nodeId,expectedGeneration:0}),{changed:false,reason:'stale'});
    assert.deepEqual(await b.enroll(admin,{...c,nodeId:'other',expectedGeneration:0}),{changed:false,reason:'credentials-already-used'});
    assert.deepEqual(await b.revoke(admin,{nodeId,expectedGeneration:1}),{changed:true,generation:2});
    assert.equal(a.lookupPeer(c.fingerprint),null);
    assert.equal(a.getEnrollment(nodeId).active,false);
    b.close();b=open();
    assert.equal(b.getEnrollment(nodeId).generation,2);
    assert.deepEqual(await b.enroll(admin,{...c,nodeId,expectedGeneration:2}),{changed:false,reason:'credentials-already-used'});
    const replacement=credentials();
    assert.deepEqual(await b.enroll(admin,{...replacement,nodeId,expectedGeneration:2}),{changed:true,generation:3});
    assert.equal(a.lookupPeer(replacement.fingerprint).generation,3);
    assert.equal(a.lookupPeer(c.fingerprint),null);
    assert.deepEqual(await a.revoke(admin,{nodeId,expectedGeneration:2}),{changed:false,reason:'stale'});
  }finally{a?.close();b?.close();await rm(root,{recursive:true,force:true});}
});
test('refuses unsafe storage and does not follow a database symlink',async()=>{
  const root=await mkdtemp(join(tmpdir(),'ln-enrollments-unsafe-'));
  try{
    const unsafe=join(root,'unsafe');await mkdir(unsafe,{mode:0o755});
    const options={authorizeChange:()=>false};
    assert.throws(()=>openClusterNodeEnrollments(unsafe,options),/private/);
    const target=join(root,'sentinel');await writeFile(target,'do not open');
    await symlink(target,join(root,'node-enrollments.sqlite3'));
    assert.throws(()=>openClusterNodeEnrollments(root,options),{code:'ELOOP'});
    assert.equal(await readFile(target,'utf8'),'do not open');
  }finally{await rm(root,{recursive:true,force:true});}
});
