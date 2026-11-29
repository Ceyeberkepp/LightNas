import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {X509Certificate} from 'node:crypto';
import {createVoteServer,createVoteClient} from '../src/lds-vote-transport.mjs';
import {createElectionState} from '../src/lds-election-state.mjs';

test('vote transport authenticates candidate and pins responding peer',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'lds-vote-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const ssl=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
 ssl('req','-x509','-newkey','rsa:2048','-nodes','-keyout','ca.key','-out','ca.crt','-subj','/CN=vote CA','-days','1');
 for(const n of ['a','b','c']){
  ssl('req','-newkey','rsa:2048','-nodes','-keyout',n+'.key','-out',n+'.csr','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost');
  ssl('x509','-req','-in',n+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-out',n+'.crt','-days','1','-copy_extensions','copy');
 }
 const read=n=>readFile(join(dir,n));
 const certs=async n=>({ca:await read('ca.crt'),cert:await read(n+'.crt'),key:await read(n+'.key')});
 const [a,b,c]=await Promise.all(['a','b','c'].map(certs));
 const fp=x=>new X509Certificate(x.cert).fingerprint256;
 const records=[];
 const state=createElectionState({replay:()=>records,append:async value=>records.push({value})},['a','b','c']);
 const server=createVoteServer({tls:b,peers:{a:fp(a)},state,getLog:()=>({lastLogTerm:0,lastLogIndex:0}),timeoutMs:2000});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,resolve)});
 t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
 const url='https://localhost:'+server.address().port;
 const client=createVoteClient({tls:a,peers:{b:{url,fingerprint:fp(b)}}});
 const vote={term:1,candidate:'a',lastLogTerm:0,lastLogIndex:0};
 await assert.rejects(client('b',{...vote,candidate:'c'}),/403/);
 assert.equal(state.snapshot().term,0);
 const outsider=createVoteClient({tls:c,peers:{b:{url,fingerprint:fp(b)}}});
 await assert.rejects(outsider('b',{...vote,candidate:'c'}),/403/);
 const wrongPin=createVoteClient({tls:a,peers:{b:{url,fingerprint:fp(c)}}});
 await assert.rejects(wrongPin('b',vote),/certificate mismatch/);
 assert.deepEqual(await client('b',vote),{term:1,granted:true});
 assert.deepEqual(state.snapshot(),{term:1,votedFor:'a'});
 const aborted=new AbortController();aborted.abort();
 await assert.rejects(client('b',vote,aborted.signal),/abort/i);
});
