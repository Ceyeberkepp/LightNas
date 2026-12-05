import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {createSlotServer,createSlotClient} from '../src/lds-slot-transport.mjs';
import {createSlotAcceptor} from '../src/lds-slot-acceptor.mjs';
import {createReplicaServer} from '../src/lds-transport.mjs';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {createDurableNetworkPublisher} from '../src/lds-network-publisher.mjs';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
test('network publisher binds identity and recovers immutable manifest over TLS',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-slot-net-'));
 const members=['a','b','c'],certs={},pins={},targets={},replicaPeers={},localStores={},replicaServers={},servers=[],wals=[];
 const ssl=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
 try{
 ssl('req','-x509','-newkey','rsa:2048','-nodes','-keyout','ca.key','-out','ca.crt','-subj','/CN=slot CA','-days','1');
 for(const n of members){
  ssl('req','-newkey','rsa:2048','-nodes','-keyout',n+'.key','-out',n+'.csr','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost');
  ssl('x509','-req','-in',n+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-out',n+'.crt','-days','1','-copy_extensions','copy');
  certs[n]={ca:await readFile(join(dir,'ca.crt')),cert:await readFile(join(dir,n+'.crt')),key:await readFile(join(dir,n+'.key'))};
  pins[n]=new X509Certificate(certs[n].cert).fingerprint256;
 }
 for(const n of members){
  const wal=await openMetadataWal(join(dir,n+'.wal'));wals.push(wal);
  const acceptor=createSlotAcceptor(wal,members);
  const server=createSlotServer({tls:certs[n],peers:pins,getSlot:s=>s==='metadata-1'?acceptor:null,timeoutMs:2000});
  servers.push(server);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,resolve);});
  targets[n]={url:'https://localhost:'+server.address().port,fingerprint:pins[n]};
 }
 for(const n of members){
  localStores[n]=await new LdsChunkStore(join(dir,n+'-chunks')).init();
  const server=createReplicaServer({store:localStores[n],tls:certs[n],allowedFingerprints:Object.values(pins),timeoutMs:2000});
  servers.push(server);replicaServers[n]=server;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,resolve);});
  replicaPeers[n]={url:'https://localhost:'+server.address().port,fingerprint:pins[n],domain:n};
 }
 const wal=await openMetadataWal(join(dir,'publisher.wal'));wals.push(wal);
 const config={id:'a',peers:targets,tls:certs.a,ballotWal:wal,replicaPeers,timeoutMs:5000};
 assert.throws(()=>createDurableNetworkPublisher({...config,id:'b'}),/identity/);
 assert.throws(()=>createDurableNetworkPublisher({...config,replicaPeers:{...replicaPeers,b:{...replicaPeers.b,fingerprint:pins.c}}}),/identity/);
 const publisher=createDurableNetworkPublisher(config);
 const first=await publisher.publish('metadata-1',Buffer.from('first'));
 assert.equal(first.committed,true);
 const second=await publisher.publish('metadata-1',Buffer.from('other'));
 assert.equal(second.committed,false);
 assert.equal(second.recovered,true);
 assert.equal(second.chosen,first.chosen);
 const close=s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections();});
 await close(replicaServers.c);
 const third=await publisher.publish('metadata-1',Buffer.from('majority'));
 assert.equal(third.chosen,first.chosen);
 await close(replicaServers.b);
 await assert.rejects(publisher.publish('metadata-1',Buffer.from('minority')),/quorum/);
 }finally{
 await Promise.all(servers.map(s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections();})));
 await Promise.all(wals.map(w=>w.close()));await rm(dir,{recursive:true,force:true});
 }
});
