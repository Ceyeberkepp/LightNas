import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {createSlotServer,createSlotClient} from '../src/lds-slot-transport.mjs';
import {createSlotAcceptor} from '../src/lds-slot-acceptor.mjs';
import {proposeSlot} from '../src/lds-slot-proposer.mjs';
import {openMetadataWal} from '../src/lds-metadata-wal.mjs';
test('three TLS nodes choose one value across a minority partition',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-slot-net-'));
 const members=['a','b','c'],certs={},pins={},targets={},servers=[],wals=[];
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
 const client=n=>createSlotClient({tls:certs[n],peers:targets,slot:'metadata-1',timeoutMs:2000});
 const a=client('a'),c=client('c');
 await assert.rejects(a('b','prepare',{ballot:[1,'c']}),/400/);
 const bad=createSlotClient({tls:certs.a,peers:{b:{...targets.b,fingerprint:pins.c}},slot:'metadata-1'});
 await assert.rejects(bad('b','prepare',{ballot:[1,'a']}),/pin mismatch/);
 const run=(ballot,value,rpc)=>proposeSlot({members,ballot,value,rpc,timeoutMs:3000});
 const restricted=(rpc,allowed)=>(id,...args)=>allowed.includes(id)?rpc(id,...args):Promise.reject(Error('partition'));
 assert.equal((await run([1,'a'],'first',restricted(a,['a','b']))).chosen,true);
 assert.equal((await run([2,'c'],'other',restricted(c,['c']))).chosen,false);
 const recovered=await run([3,'c'],'other',restricted(c,['b','c']));
 assert.equal(recovered.chosen,true);assert.equal(recovered.value,'first');
 }finally{
 await Promise.all(servers.map(s=>new Promise(resolve=>{s.close(resolve);s.closeAllConnections();})));
 await Promise.all(wals.map(w=>w.close()));await rm(dir,{recursive:true,force:true});
 }
});
