import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir,chmod,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateClusterConfig,privateState,privateFile} from '../src/lds-cluster-config.mjs';

const fingerprint=i=>Array(32).fill(i.toString(16).padStart(2,'0').toUpperCase()).join(':');
const peer=i=>({id:'n'+i,domain:'rack'+i,url:'https://host'+i+':9443',fingerprint:fingerprint(i)});
const config=()=>({version:1,cluster:'test',mode:'namespace',peers:[peer(2),peer(0),peer(1)]});
test('cluster configuration requires distinct pinned identities, endpoints and failure domains',()=>{
 const valid=validateClusterConfig(config());
 assert.deepEqual(valid.peers.map(p=>p.id),['n0','n1','n2']);
 for(const key of ['id','domain','url','fingerprint']){
  const bad=config();bad.peers[1][key]=bad.peers[0][key];
  assert.throws(()=>validateClusterConfig(bad),/duplicate/);
 }
 const bad=config();bad.peers[0].url='http://host2';
 assert.throws(()=>validateClusterConfig(bad),/HTTPS/);
 assert.deepEqual(validateClusterConfig({...config(),peers:[peer(1),peer(0)]}).peers.map(p=>p.id),['n0','n1']);
 for(const count of [0,1,4,6,8,10])
  assert.throws(()=>validateClusterConfig({...config(),peers:Array.from({length:count},(_,i)=>peer(i))}),/fixed replica/);
 assert.throws(()=>validateClusterConfig({...config(),peers:[peer(1),{...peer(0),domain:peer(1).domain}]}),/duplicate/);
 assert.throws(()=>validateClusterConfig({version:1,cluster:'test',mode:'replica',bind:'localhost',port:9443,allowedFingerprints:[fingerprint(1)]}),/listener/);
});
test('private state rejects shared directories, links and exposed key files',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lds-cluster-config-'));
 try{
  await privateState(root);
  const path=join(root,'key.pem');await writeFile(path,'secret',{mode:0o600});
  assert.equal((await privateFile(path)).toString(),'secret');
  await chmod(path,0o644);await assert.rejects(privateFile(path),/invalid private/);
  const link=join(root,'link');await symlink(path,link);await assert.rejects(privateFile(link),/invalid private/);
  const shared=join(root,'shared');await mkdir(shared,{mode:0o755});await assert.rejects(privateState(shared),/private/);
 }finally{await rm(root,{recursive:true,force:true});}
});
