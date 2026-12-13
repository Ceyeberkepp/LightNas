import {createServer} from 'node:net';
import {lstat,chmod,unlink} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';
import {createLdsMountContract,LDS_MAX_WRITE} from './lds-mount-contract.mjs';

const MAX_REQUEST=8192;
const MAX_WRITABLE_REQUEST=MAX_REQUEST+Math.ceil(LDS_MAX_WRITE/3)*4;
const MAX_RESPONSE=2*1024*1024;
const errors=new Set(['EINVAL','ENOENT','EISDIR','ENOTDIR','EROFS','EBUSY','EIO','ESTALE','EEXIST','ENOTEMPTY','ENOSPC','EFBIG']);

// Local Unix socket bridge for the filesystem contract. The owner of the
// private socket directory must also own the namespace exclusively. No TCP
// listener, automatic storage provisioning, or implicit disk provisioning.
export async function serveLdsMount(namespace,{socketPath,snapshot=null,writable=false}={}) {
 if(typeof socketPath!=='string'||!isAbsolute(socketPath)||Buffer.byteLength(socketPath)>100)
   throw Error('absolute Unix socket path required');
 const parent=await lstat(dirname(socketPath));
 if(!parent.isDirectory()||parent.uid!==process.getuid()||(parent.mode&0o077)!==0)
   throw Error('socket parent must be a private directory owned by this user');
 try{await lstat(socketPath);throw Error('socket path already exists');}
 catch(e){if(e.code!=='ENOENT')throw e;}
 const dispatch=createLdsMountContract(namespace,{snapshot,writable});
 const sockets=new Set(),pending=new Set();
 let closing=false;
 const server=createServer(socket=>{
   if(closing||sockets.size>=4||pending.size>=4){socket.destroy();return;}
   sockets.add(socket);
   let buffer=Buffer.alloc(0),received=false;
   const timer=setTimeout(()=>socket.destroy(),10000);
   timer.unref();
   socket.on('error',()=>socket.destroy());
   socket.on('close',()=>{clearTimeout(timer);sockets.delete(socket);});
   socket.on('data',chunk=>{
     if(closing||received||buffer.length+chunk.length>(writable?MAX_WRITABLE_REQUEST:MAX_REQUEST)){socket.destroy();return;}
     buffer=Buffer.concat([buffer,chunk]);
     const end=buffer.indexOf(10);
     if(end<0)return;
     if(end!==buffer.length-1){socket.destroy();return;}
     received=true;
     if(pending.size>=4){socket.end('{"ok":false,"error":"EBUSY"}\n');return;}
     const work=(async()=>{
       let response;
       try{
         let request;
         try{request=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,end)));}
         catch{throw Object.assign(Error('invalid request'),{code:'EINVAL'});}
         response={ok:true,result:request?.op==='info'
           ? {version:1,readOnly:!writable,snapshot,...(writable && typeof namespace.appendRange==='function' ? {append:true} : {})}
           : await dispatch(request)};
       }catch(e){response={ok:false,error:errors.has(e.code)?e.code:'EIO'};}
       const line=JSON.stringify(response)+'\n';
       if(Buffer.byteLength(line)>MAX_RESPONSE){socket.destroy();return;}
       if(!socket.destroyed)socket.end(line);
     })().catch(()=>socket.destroy());
     pending.add(work);
     work.then(()=>pending.delete(work),()=>pending.delete(work));
   });
 });
 server.maxConnections=4;
 await new Promise((resolve,reject)=>{
   server.once('error',reject);
   server.listen(socketPath,()=>{server.removeListener('error',reject);resolve();});
 });
 // The parent directory was private before bind, including before chmod.
 let identity;
 try{identity=await lstat(socketPath);await chmod(socketPath,0o600);}
 catch(e){for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));throw e;}
 let closed;
 return {close(){
   if(closed)return closed;
   closing=true;
   closed=(async()=>{
     for(const s of sockets)s.destroy();
     await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
     await Promise.allSettled([...pending]);
     // Node normally unlinks the socket itself. Never remove a replacement.
     try{const current=await lstat(socketPath);if(current.isSocket()&&current.ino===identity.ino&&current.dev===identity.dev)await unlink(socketPath);}
     catch(e){if(e.code!=='ENOENT')throw e;}
   })();return closed;
 }};
}
