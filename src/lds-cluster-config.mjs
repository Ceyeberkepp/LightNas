import {lstat,readFile,realpath} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {isIP} from 'node:net';
import {createHash,X509Certificate} from 'node:crypto';
import {LdsRemoteStore} from './lds-transport.mjs';
import {LdsReplicaSet,validLdsReplicaCount} from './lds-replica-set.mjs';

const pin=value=>typeof value==='string'&&/^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/.test(value);
const name=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);
export function validateClusterConfig(config){
 if(!config||typeof config!=='object'||config.version!==1||!name(config.cluster))
   throw Error('invalid LDS cluster identity');
 if(config.mode==='replica'){
   if(!isIP(config.bind)||!Number.isSafeInteger(config.port)||config.port<1024||config.port>65535||
      !Array.isArray(config.allowedFingerprints)||!config.allowedFingerprints.length||
      !config.allowedFingerprints.every(pin)||new Set(config.allowedFingerprints).size!==config.allowedFingerprints.length)
     throw Error('invalid LDS replica listener configuration');
   return {version:1,cluster:config.cluster,mode:'replica',bind:config.bind,port:config.port,
     allowedFingerprints:[...config.allowedFingerprints]};
 }
 if(config.mode!=='namespace'||!Array.isArray(config.peers)||config.peers.length>9||
    !validLdsReplicaCount(config.peers.length))
   throw Error('fixed replica membership required (2, 3, 5, 7 or 9 nodes)');
 const peers=config.peers.map(p=>{
   if(!name(p?.id)||!name(p.domain)||!pin(p.fingerprint))throw Error('invalid LDS replica identity');
   const url=new URL(p.url);
   if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)
     throw Error('HTTPS replica origin required');
   return {id:p.id,domain:p.domain,url:url.origin,fingerprint:p.fingerprint};
 }).sort((a,b)=>a.id.localeCompare(b.id,'en'));
 for(const key of ['id','domain','url','fingerprint'])
   if(new Set(peers.map(p=>p[key])).size!==peers.length)throw Error('duplicate LDS replica '+key);
 return {version:1,cluster:config.cluster,mode:'namespace',peers};
}
export async function privateState(path){
 if(!isAbsolute(path)||await realpath(path)!==path)throw Error('canonical absolute LDS state directory required');
 const st=await lstat(path);
 if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077))
   throw Error('private LDS state directory required');
}
export async function privateFile(path,limit=1024*1024){
 const st=await lstat(path);
 if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)||st.size>limit||await realpath(path)!==path)
   throw Error('invalid private LDS state file: '+path);
 const data=await readFile(path);
 if(data.length>limit)throw Error('oversized LDS state file');
 return data;
}
export async function loadClusterConfig(state){
 await privateState(state);
 const config=validateClusterConfig(JSON.parse(await privateFile(join(state,'cluster.json'))));
 const tls={ca:await privateFile(join(state,'ca.pem')),cert:await privateFile(join(state,'cert.pem')),
   key:await privateFile(join(state,'key.pem'))};
 const identity=new X509Certificate(tls.cert).fingerprint256;
 // Changes to the cluster membership require a deliberate migration. Never
 // silently reopen an existing namespace with a different replica placement.
 const binding=createHash('sha256').update(JSON.stringify(config)).update(identity).digest('hex');
 return {config,tls,binding};
}
export function makeClusterNodes(config,tls){
 const validated=validateClusterConfig(config);
 if(validated.mode!=='namespace')throw Error('namespace configuration required');
 const nodes=validated.peers.map(p=>({...p,store:new LdsRemoteStore({url:p.url,tls,fingerprint:p.fingerprint})}));
 // Also validate the engine's quorum requirements before opening any WAL.
 new LdsReplicaSet(nodes,{replicas:nodes.length});
 return nodes;
}
