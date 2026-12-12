import {lstat,realpath} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {openNamespace} from '../src/lds-namespace.mjs';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {serveLdsMount} from '../src/lds-mount-transport.mjs';

// Run only through lds-snapshot-service.sh, which holds the directory lock.
// The state directory must be exclusively owned by this service, never shared
// with a live namespace writer. WAL recovery may truncate an incomplete tail.
const [state,snapshot,socket,...extra]=process.argv.slice(2);
let ns,server,closing=false;
async function close(){
 if(closing)return;
 closing=true;
 try{await server?.close();}finally{await ns?.close();}
}
try{
 if(extra.length||!state||!socket||!isAbsolute(state)||!isAbsolute(socket)||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(snapshot??''))
   throw Error('usage: lds-snapshot-service.sh STATE_DIR SNAPSHOT PRIVATE_SOCKET');
 if(await realpath(state)!==state)throw Error('canonical state directory required');
 const st=await lstat(state);
 if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077))
   throw Error('state directory must be private and owned by this user');
 for(const name of ['store','store/chunks','store/staging','metadata.wal']){
   const p=join(state,name),s=await lstat(p);
   const expected=name==='metadata.wal'?s.isFile():s.isDirectory();
   if(!expected||s.uid!==process.getuid()||(s.mode&0o077)||await realpath(p)!==p)
     throw Error('invalid LDS state entry: '+name);
 }
 const chunks=new LdsChunkStore(join(state,'store'));
 // No init: this service only reads existing immutable chunks.
 ns=await openNamespace(join(state,'metadata.wal'),chunks);
 await ns.snapshotStat(snapshot,'/');
 server=await serveLdsMount(ns,{socketPath:socket,snapshot});
 for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>void close().catch(e=>{
   console.error(e.message);process.exitCode=1;
 }));
 console.log('LDS snapshot ready');
}catch(e){
 console.error(e.message);process.exitCode=1;
 await close();
}
