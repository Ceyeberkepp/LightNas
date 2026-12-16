import {open,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {LdsChunkStore} from '../src/lds-chunk-store.mjs';
import {openReplicatedNamespace} from '../src/lds-replicated-namespace.mjs';
import {serveLdsMount} from '../src/lds-mount-transport.mjs';
import {createReplicaServer} from '../src/lds-transport.mjs';
import {loadClusterConfig,makeClusterNodes,privateFile} from '../src/lds-cluster-config.mjs';

const [state,command,...args]=process.argv.slice(2);
const print=result=>console.log(JSON.stringify(result));
const count=n=>{if(args.length!==n)throw Error('incorrect command arguments');};
let ns;
async function syncDirectory(path){const f=await open(path,'r');try{await f.sync();}finally{await f.close();}}
async function initBinding(path,binding){
 const f=await open(path,'wx',0o600);
 try{await f.writeFile(binding+'\n');await f.sync();}finally{await f.close();}
 await syncDirectory(state);
}
async function verifyBinding(path,binding){
 if((await privateFile(path,128)).toString()!==binding+'\n')
   throw Error('LDS cluster binding changed; migration required');
}
async function readInput(){
 const parts=[];let size=0;
 for await(const chunk of process.stdin){size+=chunk.length;if(size>64*1024*1024)throw Error('file exceeds namespace limit');parts.push(chunk);}
 return Buffer.concat(parts,size);
}
try{
 const {config,tls,binding}=await loadClusterConfig(state);
 const marker=join(state,'cluster.binding');
 if(config.mode==='replica'){
   count(0);
   if(command!=='serve')throw Error('replica command must be serve');
   try{await verifyBinding(marker,binding);}
   catch(e){if(e.code!=='ENOENT')throw e;await initBinding(marker,binding);}
   const store=await new LdsChunkStore(join(state,'store')).init();
   const server=createReplicaServer({store,tls,allowedFingerprints:config.allowedFingerprints});
   await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.bind,resolve);});
   for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{server.close();server.closeAllConnections();});
   print({ready:true,cluster:config.cluster,port:config.port});
 }else{
   const nodes=makeClusterNodes(config,tls);
   const path=join(state,'metadata.wal');
   if(command==='init'){
     if(args.length && (args.length !== 1 || args[0] !== binding)) throw Error('LDS setup changed before initialization');
     try{await lstat(path);throw Error('namespace already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
     try{await verifyBinding(marker,binding);}
     catch(e){if(e.code!=='ENOENT')throw e;await initBinding(marker,binding);}
   }else{
     await verifyBinding(marker,binding);
     // Validate the existing WAL without reading it into memory here.
     const st=await lstat(path);
     if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('invalid namespace WAL');
   }
   ns=await openReplicatedNamespace(path,nodes,{replicas:nodes.length});
   switch(command){
     case 'init': print({ready:true,cluster:config.cluster,replicas:nodes.length,metadata:'single-owner'});break;
     case 'mkdir': count(1);await ns.mkdir(args[0]);break;
     case 'put': count(1);await ns.write(args[0],await readInput());break;
     case 'get': count(1);process.stdout.write(await ns.read(args[0]));break;
     case 'ls': count(1);print(await ns.readdir(args[0]));break;
     case 'snapshot': count(1);await ns.createSnapshot(args[0]);break;
     case 'snapshots': count(0);print(await ns.listSnapshots());break;
     case 'snapshot-serve': case 'live-serve': {
       const writable=command==='live-serve';
       if (writable && args.length === 2) {
         if (args[1] !== binding) throw Error('LDS namespace changed before mounting');
       } else count(writable?1:2);
       const [snapshot,socketPath]=writable?[null,args[0]]:args;
       if(!writable){
         if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(snapshot))throw Error('invalid snapshot name');
         await ns.snapshotStat(snapshot,'/');
       }
       else await ns.stat('/');
       let stop;
       const stopped=new Promise(resolve=>{stop=resolve;});
       for(const signal of ['SIGINT','SIGTERM'])process.once(signal,stop);
       let bridge;
       try{
         bridge=await serveLdsMount(ns,{socketPath,snapshot,writable});
         print({ready:true,cluster:config.cluster,snapshot,readOnly:!writable});
         await stopped;
       }finally{
         for(const signal of ['SIGINT','SIGTERM'])process.removeListener(signal,stop);
         await bridge?.close();
       }
       break;
     }
     case 'snapshot-get':count(2);process.stdout.write(await ns.snapshotRead(args[0],args[1]));break;
     case 'scrub': case 'repair':
       if(args.length>1)throw Error('optional pagination cursor only');
       print(await ns[command==='scrub'?'scrubReferences':'repairMissingReferences']({after:args[0]??null}));break;
     default: throw Error('commands: init, mkdir, put, get, ls, snapshot, snapshots, snapshot-get, snapshot-serve, live-serve, scrub, repair');
   }
 }
}catch(e){console.error(e.message);process.exitCode=1;}
finally{await ns?.close();}
